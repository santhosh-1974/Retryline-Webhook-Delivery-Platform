import type { Pool } from '@retryline/db';
import {
  MAX_DELIVERY_ATTEMPTS,
  SsrfBlockedError,
  computeRetryDelayMs,
  createId,
  createLogger,
  decryptSecret,
  parseRetryAfterMs,
  sendSafeWebhookRequest,
  signWebhookPayload,
  type DeliveryQueue,
  type DeliveryQueueMessage,
  type DnsLookupFn,
  type Logger,
} from '@retryline/shared';

const MAX_RESPONSE_EXCERPT_CHARS = 4096;

export interface BreakerSnapshot {
  breakerState: 'closed' | 'open' | 'half_open';
  consecutiveFailures: number;
  cooldownSeconds: number;
  currentLimit: number;
}

export interface BreakerUpdate {
  breakerState: 'closed' | 'open' | 'half_open';
  consecutiveFailures: number;
  cooldownSeconds: number;
  openSeconds: number | null;
  currentLimit: number;
}

/** Pure circuit breaker transition helper used by worker after each delivery attempt. */
export function computeBreakerTransition(
  ep: BreakerSnapshot,
  statusCode: number | null,
): BreakerUpdate {
  const isSuccess = statusCode !== null && statusCode >= 200 && statusCode < 300;
  if (isSuccess) {
    return {
      breakerState: 'closed',
      consecutiveFailures: 0,
      cooldownSeconds: 30,
      openSeconds: null,
      currentLimit: ep.breakerState === 'half_open' ? 1 : Math.min(5, ep.currentLimit * 2),
    };
  }

  if (statusCode === 410) {
    return {
      breakerState: ep.breakerState,
      consecutiveFailures: ep.consecutiveFailures,
      cooldownSeconds: ep.cooldownSeconds,
      openSeconds: null,
      currentLimit: ep.currentLimit,
    };
  }

  if (statusCode === 429) {
    if (ep.breakerState === 'half_open') {
      return {
        breakerState: 'open',
        consecutiveFailures: ep.consecutiveFailures,
        cooldownSeconds: ep.cooldownSeconds,
        openSeconds: ep.cooldownSeconds,
        currentLimit: ep.currentLimit,
      };
    }
    return {
      breakerState: ep.breakerState,
      consecutiveFailures: ep.consecutiveFailures,
      cooldownSeconds: ep.cooldownSeconds,
      openSeconds: null,
      currentLimit: ep.currentLimit,
    };
  }

  if (ep.breakerState === 'half_open') {
    const nextCooldown = Math.min(600, ep.cooldownSeconds * 2);
    return {
      breakerState: 'open',
      consecutiveFailures: ep.consecutiveFailures + 1,
      cooldownSeconds: nextCooldown,
      openSeconds: nextCooldown,
      currentLimit: 1,
    };
  }

  if (ep.breakerState === 'closed') {
    const nextFailures = ep.consecutiveFailures + 1;
    if (nextFailures >= 5) {
      return {
        breakerState: 'open',
        consecutiveFailures: nextFailures,
        cooldownSeconds: 30,
        openSeconds: 30,
        currentLimit: 1,
      };
    }
    return {
      breakerState: 'closed',
      consecutiveFailures: nextFailures,
      cooldownSeconds: ep.cooldownSeconds,
      openSeconds: null,
      currentLimit: ep.currentLimit,
    };
  }

  return {
    breakerState: ep.breakerState,
    consecutiveFailures: ep.consecutiveFailures,
    cooldownSeconds: ep.cooldownSeconds,
    openSeconds: null,
    currentLimit: ep.currentLimit,
  };
}
export interface WorkerProcessOptions {
  encryptionKey: Buffer;
  allowInsecureTargets?: boolean;
  lookupFn?: DnsLookupFn;
  simulateCrashBeforeCommit?: boolean;
  randomFn?: () => number;
  logger?: Logger;
}

export interface WorkerProcessResult {
  deliveryId: string;
  leaseToken: string;
  outcome: 'succeeded' | 'retrying' | 'dead' | 'stale_ignored' | 'stale_result_rejected';
  deleteMessage: boolean;
  statusCode: number | null;
}

/**
 * Process a single `{ deliveryId, leaseToken }` SQS message:
 * 1. Atomically transition `queued` -> `delivering` when `lease_token` matches, and insert attempt row.
 * 2. Send outbound HTTP POST with a 10 s timeout.
 * 3. Atomically commit result only if `lease_token` still matches and status is `delivering`.
 */
export async function processDeliveryMessage(
  pool: Pool,
  message: DeliveryQueueMessage,
  options: WorkerProcessOptions,
): Promise<WorkerProcessResult> {
  const logger = options.logger ?? createLogger('worker');

  // Step 1: Claim queued -> delivering
  const claimClient = await pool.connect();
  let claimed: {
    deliveryId: string;
    eventId: string;
    endpointId: string;
    url: string;
    payloadText: string;
    secretEncrypted: Buffer;
    previousSecretEncrypted: Buffer | null;
    previousSecretExpiresAt: Date | null;
  };

  try {
    await claimClient.query('begin');

    const claimRes = await claimClient.query<{
      delivery_id: string;
      event_id: string;
      endpoint_id: string;
      attempt_count: number;
      url: string;
      payload_text: string;
      secret_encrypted: Buffer;
      previous_secret_encrypted: Buffer | null;
      previous_secret_expires_at: Date | null;
    }>(
      `update deliveries d
       set status = 'delivering',
           lease_expires_at = now() + interval '60 seconds'
       from endpoints ep, events ev
       where d.id = $1
         and d.lease_token = $2
         and d.status = 'queued'
         and ep.id = d.endpoint_id
         and ev.id = d.event_id
       returning
         d.id as delivery_id,
         d.event_id,
         d.endpoint_id,
         d.attempt_count,
         ep.url,
         ev.payload_text,
         ep.secret_encrypted,
         ep.previous_secret_encrypted,
         ep.previous_secret_expires_at`,
      [message.deliveryId, message.leaseToken],
    );

    const row = claimRes.rows[0];
    if (!row) {
      await claimClient.query('commit');
      return {
        deliveryId: message.deliveryId,
        leaseToken: message.leaseToken,
        outcome: 'stale_ignored',
        deleteMessage: true,
        statusCode: null,
      };
    }

    const attemptId = createId('att');
    const attemptNumber = row.attempt_count + 1;

    await claimClient.query(
      `insert into delivery_attempts (id, delivery_id, lease_token, attempt_number)
       values ($1, $2, $3, $4)`,
      [attemptId, row.delivery_id, message.leaseToken, attemptNumber],
    );

    await claimClient.query('commit');
    claimed = {
      deliveryId: row.delivery_id,
      eventId: row.event_id,
      endpointId: row.endpoint_id,
      url: row.url,
      payloadText: row.payload_text,
      secretEncrypted: row.secret_encrypted,
      previousSecretEncrypted: row.previous_secret_encrypted,
      previousSecretExpiresAt: row.previous_secret_expires_at,
    };
  } catch (error) {
    await claimClient.query('rollback');
    throw error;
  } finally {
    claimClient.release();
  }

  // Step 2: Decrypt signing secret(s), sign payload, and send safe HTTP request with 10s timeout
  const startedAt = Date.now();
  let statusCode: number | null = null;
  let errorCode: string | null = null;
  let responseExcerpt: string;
  let retryAfterHeader: string | null = null;

  try {
    const secrets = [decryptSecret(claimed.secretEncrypted, options.encryptionKey)];
    if (
      claimed.previousSecretEncrypted &&
      claimed.previousSecretExpiresAt &&
      claimed.previousSecretExpiresAt.getTime() > Date.now()
    ) {
      secrets.push(decryptSecret(claimed.previousSecretEncrypted, options.encryptionKey));
    }

    const timestampSeconds = Math.floor(Date.now() / 1000);
    const signatureHeader = signWebhookPayload(
      claimed.eventId,
      timestampSeconds,
      claimed.payloadText,
      secrets,
    );

    const response = await sendSafeWebhookRequest({
      url: claimed.url,
      headers: {
        'content-type': 'application/json',
        'webhook-id': claimed.eventId,
        'webhook-timestamp': String(timestampSeconds),
        'webhook-signature': signatureHeader,
      },
      body: claimed.payloadText,
      timeoutMs: 10_000,
      maxResponseChars: MAX_RESPONSE_EXCERPT_CHARS,
      allowInsecureTargets: options.allowInsecureTargets ?? false,
      lookupFn: options.lookupFn,
    });

    statusCode = response.statusCode;
    retryAfterHeader = response.retryAfterHeader;
    responseExcerpt = response.responseExcerpt;
  } catch (error) {
    if (error instanceof SsrfBlockedError) {
      errorCode = error.code;
      responseExcerpt = error.message.slice(0, MAX_RESPONSE_EXCERPT_CHARS);
    } else {
      const err = error as { code?: string; name?: string; message?: string };
      errorCode = err.code ?? err.name ?? 'NETWORK_ERROR';
      responseExcerpt = (err.message ?? 'Request failed').slice(0, MAX_RESPONSE_EXCERPT_CHARS);
    }
  }

  const durationMs = Date.now() - startedAt;

  if (options.simulateCrashBeforeCommit) {
    throw new Error('Simulated worker crash after HTTP send and before commit');
  }

  // Step 3: Commit result atomically guarded by lease_token and status='delivering'
  const finishClient = await pool.connect();
  let outcome: 'succeeded' | 'retrying' | 'dead' | 'stale_result_rejected';

  try {
    await finishClient.query('begin');

    const lockRes = await finishClient.query<{
      attempt_count: number;
      expires_at: Date;
    }>(
      `select attempt_count, expires_at
       from deliveries
       where id = $1
         and lease_token = $2
         and status = 'delivering'
       for update`,
      [claimed.deliveryId, message.leaseToken],
    );

    const locked = lockRes.rows[0];
    if (!locked) {
      await finishClient.query('rollback');
      logger.warn('rejected stale worker result due to lease mismatch', {
        eventId: claimed.eventId,
        deliveryId: claimed.deliveryId,
      });
      return {
        deliveryId: claimed.deliveryId,
        leaseToken: message.leaseToken,
        outcome: 'stale_result_rejected',
        deleteMessage: true,
        statusCode,
      };
    }

    const newAttemptCount = locked.attempt_count + 1;
    const isSuccess = statusCode !== null && statusCode >= 200 && statusCode < 300;

    const epRes = await finishClient.query<{
      breaker_state: 'closed' | 'open' | 'half_open';
      consecutive_failures: number;
      cooldown_seconds: number;
      current_limit: number;
    }>(
      `select breaker_state, consecutive_failures, cooldown_seconds, current_limit
       from endpoints
       where id = $1
       for update`,
      [claimed.endpointId],
    );
    const ep = epRes.rows[0]!;
    const nextBreaker = computeBreakerTransition(
      {
        breakerState: ep.breaker_state,
        consecutiveFailures: ep.consecutive_failures,
        cooldownSeconds: ep.cooldown_seconds,
        currentLimit: ep.current_limit,
      },
      statusCode,
    );

    if (isSuccess) {
      outcome = 'succeeded';
      await finishClient.query(
        `update deliveries
         set status = 'succeeded',
             attempt_count = $2,
             lease_expires_at = null,
             completed_at = now()
         where id = $1`,
        [claimed.deliveryId, newAttemptCount],
      );

      await finishClient.query(
        `update endpoints
         set breaker_state = $2,
             consecutive_failures = $3,
             open_until = null,
             cooldown_seconds = $4,
             current_limit = $5
         where id = $1`,
        [
          claimed.endpointId,
          nextBreaker.breakerState,
          nextBreaker.consecutiveFailures,
          nextBreaker.cooldownSeconds,
          nextBreaker.currentLimit,
        ],
      );
    } else if (statusCode === 410) {
      outcome = 'dead';
      await finishClient.query(
        `update endpoints
         set status = 'disabled',
             disabled_reason = '410 Gone'
         where id = $1`,
        [claimed.endpointId],
      );
      await finishClient.query(
        `update deliveries
         set status = 'dead',
             attempt_count = $2,
             lease_expires_at = null,
             completed_at = now()
         where id = $1`,
        [claimed.deliveryId, newAttemptCount],
      );
      await finishClient.query(
        `update deliveries
         set status = 'dead',
             completed_at = now()
         where endpoint_id = $1
           and status = 'pending'
           and id != $2`,
        [claimed.endpointId, claimed.deliveryId],
      );
    } else {
      const retryAfterMs =
        statusCode === 429 ? parseRetryAfterMs(retryAfterHeader, Date.now()) : null;
      const delayMs = retryAfterMs ?? computeRetryDelayMs(newAttemptCount, options.randomFn);
      const nowMs = Date.now();
      const shouldDie =
        newAttemptCount >= MAX_DELIVERY_ATTEMPTS || nowMs >= locked.expires_at.getTime();

      if (shouldDie) {
        outcome = 'dead';
        await finishClient.query(
          `update deliveries
           set status = 'dead',
               attempt_count = $2,
               lease_expires_at = null,
               completed_at = now()
           where id = $1`,
          [claimed.deliveryId, newAttemptCount],
        );
      } else {
        outcome = 'retrying';
        const nextAttemptAt = new Date(nowMs + delayMs);
        await finishClient.query(
          `update deliveries
           set status = 'pending',
               attempt_count = $2,
               next_attempt_at = $3,
               lease_expires_at = null
           where id = $1`,
          [claimed.deliveryId, newAttemptCount, nextAttemptAt],
        );
      }

      await finishClient.query(
        `update endpoints
         set breaker_state = $2,
             consecutive_failures = $3,
             cooldown_seconds = $4,
             open_until = case when $5::int is null then open_until else now() + ($5 * interval '1 second') end,
             current_limit = $6
         where id = $1`,
        [
          claimed.endpointId,
          nextBreaker.breakerState,
          nextBreaker.consecutiveFailures,
          nextBreaker.cooldownSeconds,
          nextBreaker.openSeconds,
          nextBreaker.currentLimit,
        ],
      );
    }

    await finishClient.query(
      `update delivery_attempts
       set finished_at = now(),
           result = $3,
           status_code = $4,
           error_code = $5,
           response_excerpt = $6,
           duration_ms = $7
       where delivery_id = $1
         and lease_token = $2`,
      [
        claimed.deliveryId,
        message.leaseToken,
        isSuccess ? 'success' : 'failure',
        statusCode,
        errorCode,
        responseExcerpt,
        durationMs,
      ],
    );

    await finishClient.query('commit');
  } catch (error) {
    await finishClient.query('rollback');
    throw error;
  } finally {
    finishClient.release();
  }

  logger.info('delivery attempt recorded', {
    eventId: claimed.eventId,
    deliveryId: claimed.deliveryId,
    outcome,
    statusCode,
    durationMs,
  });

  return {
    deliveryId: claimed.deliveryId,
    leaseToken: message.leaseToken,
    outcome,
    deleteMessage: true,
    statusCode,
  };
}

/** Receive one batch from SQS, process each message, and delete from SQS after DB commit. */
export async function pollWorkerOnce(
  pool: Pool,
  queue: DeliveryQueue,
  options: WorkerProcessOptions & { maxMessages?: number; waitTimeSeconds?: number },
): Promise<WorkerProcessResult[]> {
  const messages = await queue.receiveDeliveries(
    options.maxMessages ?? 10,
    options.waitTimeSeconds ?? 1,
  );

  const results: WorkerProcessResult[] = [];
  for (const msg of messages) {
    const res = await processDeliveryMessage(pool, msg.payload, options);
    if (res.deleteMessage) {
      await queue.deleteDelivery(msg.receiptHandle);
    }
    results.push(res);
  }
  return results;
}

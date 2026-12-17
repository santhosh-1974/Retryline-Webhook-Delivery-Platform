import type { Pool } from '@retryline/db';
import { createId, createLogger, type Logger } from '@retryline/shared';

export interface Phase1DeliveryOutcome {
  deliveryId: string;
  eventId: string;
  attemptId: string;
  status: 'succeeded' | 'pending';
  statusCode: number | null;
}

const MAX_RESPONSE_EXCERPT_CHARS = 4096;

/**
 * Temporary Phase 1 worker step: claim one due pending delivery directly from PostgreSQL,
 * send the HTTP request, and record the attempt outcome. Replaced by SQS + scheduler in Phase 2.
 */
export async function processOnePendingDelivery(
  pool: Pool,
  logger: Logger = createLogger('worker'),
): Promise<Phase1DeliveryOutcome | null> {
  const client = await pool.connect();
  let claimed: {
    deliveryId: string;
    eventId: string;
    url: string;
    payloadText: string;
    attemptNumber: number;
    leaseToken: string;
    attemptId: string;
  };

  try {
    await client.query('begin');
    const selectRes = await client.query<{
      delivery_id: string;
      event_id: string;
      url: string;
      payload_text: string;
      attempt_count: number;
      lease_token: string;
    }>(
      `select
         d.id as delivery_id,
         d.event_id,
         ep.url,
         ev.payload_text,
         d.attempt_count,
         d.lease_token::text
       from deliveries d
       join endpoints ep on ep.id = d.endpoint_id
       join events ev on ev.id = d.event_id
       where d.status = 'pending'
         and d.next_attempt_at <= now()
         and ep.status = 'active'
       order by d.next_attempt_at asc, d.created_at asc
       for update of d skip locked
       limit 1`,
    );

    const row = selectRes.rows[0];
    if (!row) {
      await client.query('commit');
      return null;
    }

    const nextLeaseToken = (BigInt(row.lease_token) + 1n).toString();
    const attemptNumber = row.attempt_count + 1;
    const attemptId = createId('att');

    await client.query(
      `update deliveries
       set status = 'delivering',
           lease_token = $2,
           lease_expires_at = now() + interval '60 seconds'
       where id = $1`,
      [row.delivery_id, nextLeaseToken],
    );

    await client.query(
      `insert into delivery_attempts (id, delivery_id, lease_token, attempt_number)
       values ($1, $2, $3, $4)`,
      [attemptId, row.delivery_id, nextLeaseToken, attemptNumber],
    );

    await client.query('commit');
    claimed = {
      deliveryId: row.delivery_id,
      eventId: row.event_id,
      url: row.url,
      payloadText: row.payload_text,
      attemptNumber,
      leaseToken: nextLeaseToken,
      attemptId,
    };
  } catch (error) {
    await client.query('rollback');
    throw error;
  } finally {
    client.release();
  }

  const startedAt = Date.now();
  let statusCode: number | null = null;
  let errorCode: string | null = null;
  let responseExcerpt: string;
  let succeeded = false;

  try {
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const response = await fetch(claimed.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'webhook-id': claimed.eventId,
        'webhook-timestamp': timestamp,
      },
      body: claimed.payloadText,
      redirect: 'manual',
      signal: AbortSignal.timeout(10_000),
    });

    statusCode = response.status;
    const text = await response.text();
    responseExcerpt = text.slice(0, MAX_RESPONSE_EXCERPT_CHARS);
    succeeded = statusCode >= 200 && statusCode < 300;
  } catch (error) {
    const err = error as { code?: string; name?: string; message?: string };
    errorCode = err.code ?? err.name ?? 'NETWORK_ERROR';
    responseExcerpt = (err.message ?? 'Request failed').slice(0, MAX_RESPONSE_EXCERPT_CHARS);
  }

  const durationMs = Date.now() - startedAt;
  const nextStatus: 'succeeded' | 'pending' = succeeded ? 'succeeded' : 'pending';

  const recordClient = await pool.connect();
  try {
    await recordClient.query('begin');

    await recordClient.query(
      `update delivery_attempts
       set finished_at = now(),
           result = $2,
           status_code = $3,
           error_code = $4,
           response_excerpt = $5,
           duration_ms = $6
       where id = $1`,
      [
        claimed.attemptId,
        succeeded ? 'success' : 'failure',
        statusCode,
        errorCode,
        responseExcerpt,
        durationMs,
      ],
    );

    await recordClient.query(
      `update deliveries
       set status = $2,
           attempt_count = attempt_count + 1,
           lease_expires_at = null,
           completed_at = case when $2 = 'succeeded' then now() else null end
       where id = $1 and lease_token = $3 and status = 'delivering'`,
      [claimed.deliveryId, nextStatus, claimed.leaseToken],
    );

    await recordClient.query('commit');
  } catch (error) {
    await recordClient.query('rollback');
    throw error;
  } finally {
    recordClient.release();
  }

  logger.info('phase 1 delivery attempt finished', {
    eventId: claimed.eventId,
    deliveryId: claimed.deliveryId,
    status: nextStatus,
    statusCode,
    durationMs,
  });

  return {
    deliveryId: claimed.deliveryId,
    eventId: claimed.eventId,
    attemptId: claimed.attemptId,
    status: nextStatus,
    statusCode,
  };
}

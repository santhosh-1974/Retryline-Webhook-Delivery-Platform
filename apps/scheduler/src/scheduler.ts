import type { Pool } from '@retryline/db';
import {
  createLogger,
  type DeliveryQueue,
  type DeliveryQueueMessage,
  type Logger,
} from '@retryline/shared';

export interface SchedulerTickResult {
  recovered: number;
  expired: number;
  claimed: number;
  enqueued: number;
}

export interface ClaimOptions {
  batchSize?: number;
  simulateCrashBeforeSqsSend?: boolean;
}

/**
 * Recover `queued` or `delivering` deliveries whose lease has expired,
 * marking any unfinished attempt row as `unknown` and returning the delivery to `pending`.
 */
export async function recoverExpiredLeases(
  pool: Pool,
  logger: Logger = createLogger('scheduler'),
): Promise<number> {
  const client = await pool.connect();
  try {
    await client.query('begin');

    const expiredRes = await client.query<{ id: string; event_id: string }>(
      `select id, event_id
       from deliveries
       where status in ('queued', 'delivering')
         and lease_expires_at is not null
         and lease_expires_at <= now()
       order by lease_expires_at asc
       for update skip locked
       limit 100`,
    );

    if (expiredRes.rows.length === 0) {
      await client.query('commit');
      return 0;
    }

    const ids = expiredRes.rows.map((r) => r.id);

    await client.query(
      `update delivery_attempts
       set finished_at = now(),
           result = 'unknown',
           error_code = 'LEASE_EXPIRED'
       where delivery_id = any($1)
         and finished_at is null`,
      [ids],
    );

    await client.query(
      `update deliveries
       set status = 'pending',
           lease_expires_at = null
       where id = any($1)`,
      [ids],
    );

    await client.query('commit');
    for (const row of expiredRes.rows) {
      logger.warn('recovered expired delivery lease', {
        eventId: row.event_id,
        deliveryId: row.id,
      });
    }
    return ids.length;
  } catch (error) {
    await client.query('rollback');
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Mark `pending` deliveries whose 7-day `expires_at` window has elapsed as `dead`.
 * Applies to deliveries on paused endpoints as well as active ones.
 */
export async function expireOldDeliveries(
  pool: Pool,
  logger: Logger = createLogger('scheduler'),
): Promise<number> {
  const res = await pool.query<{ id: string; event_id: string }>(
    `update deliveries
     set status = 'dead',
         completed_at = now(),
         lease_expires_at = null
     where status = 'pending'
       and expires_at <= now()
     returning id, event_id`,
  );

  for (const row of res.rows) {
    logger.info('expired pending delivery after 7 days', {
      eventId: row.event_id,
      deliveryId: row.id,
    });
  }
  return res.rows.length;
}

/**
 * Claim due `pending` deliveries with `FOR UPDATE SKIP LOCKED`, move them to `queued`
 * with a bumped `lease_token` and 5-minute lease, commit, and publish `{ deliveryId, leaseToken }` to SQS.
 */
export async function claimDueDeliveries(
  pool: Pool,
  queue: DeliveryQueue,
  options: ClaimOptions = {},
  logger: Logger = createLogger('scheduler'),
): Promise<{ claimed: number; enqueued: number; messages: DeliveryQueueMessage[] }> {
  const batchSize = options.batchSize ?? 50;
  const client = await pool.connect();
  const claimedMessages: Array<DeliveryQueueMessage & { eventId: string }> = [];

  try {
    await client.query('begin');

    const endpointsRes = await client.query<{
      id: string;
      breaker_state: 'closed' | 'open' | 'half_open';
      current_limit: number;
    }>(
      `select ep.id, ep.breaker_state, ep.current_limit
       from endpoints ep
       where ep.status = 'active'
         and (
           ep.breaker_state = 'closed'
           or ep.breaker_state = 'half_open'
           or (ep.breaker_state = 'open' and (ep.open_until is null or ep.open_until <= now()))
         )
         and exists (
           select 1
           from deliveries d
           where d.endpoint_id = ep.id
             and d.status = 'pending'
             and d.next_attempt_at <= now()
             and d.expires_at > now()
         )
       order by ep.id asc
       for update of ep skip locked
       limit 50`,
    );

    let remaining = batchSize;
    for (const ep of endpointsRes.rows) {
      if (remaining <= 0) break;

      const inFlightRes = await client.query<{ cnt: number }>(
        `select count(*)::int as cnt
         from deliveries
         where endpoint_id = $1
           and status in ('queued', 'delivering')`,
        [ep.id],
      );
      const inFlight = inFlightRes.rows[0]?.cnt ?? 0;

      const isProbe = ep.breaker_state === 'open' || ep.breaker_state === 'half_open';
      const maxAllowed = isProbe ? 1 : ep.current_limit;
      const allowance = Math.min(Math.max(0, maxAllowed - inFlight), remaining);
      if (allowance <= 0) continue;

      const res = await client.query<{
        delivery_id: string;
        lease_token: string;
        event_id: string;
      }>(
        `with due as (
           select d.id
           from deliveries d
           where d.endpoint_id = $1
             and d.status = 'pending'
             and d.next_attempt_at <= now()
             and d.expires_at > now()
           order by d.next_attempt_at asc, d.created_at asc
           for update of d skip locked
           limit $2
         )
         update deliveries d
         set status = 'queued',
             lease_token = d.lease_token + 1,
             lease_expires_at = now() + interval '5 minutes'
         from due
         where d.id = due.id
         returning d.id as delivery_id, d.lease_token::text as lease_token, d.event_id`,
        [ep.id, allowance],
      );

      if (res.rows.length > 0) {
        if (ep.breaker_state === 'open') {
          await client.query(`update endpoints set breaker_state = 'half_open' where id = $1`, [
            ep.id,
          ]);
        }
        for (const r of res.rows) {
          claimedMessages.push({
            deliveryId: r.delivery_id,
            leaseToken: r.lease_token,
            eventId: r.event_id,
          });
        }
        remaining -= res.rows.length;
      }
    }

    await client.query('commit');
  } catch (error) {
    await client.query('rollback');
    throw error;
  } finally {
    client.release();
  }

  if (options.simulateCrashBeforeSqsSend) {
    return {
      claimed: claimedMessages.length,
      enqueued: 0,
      messages: claimedMessages.map(({ deliveryId, leaseToken }) => ({ deliveryId, leaseToken })),
    };
  }

  let enqueued = 0;
  for (const msg of claimedMessages) {
    try {
      await queue.sendDelivery({
        deliveryId: msg.deliveryId,
        leaseToken: msg.leaseToken,
      });
      enqueued += 1;
    } catch (error) {
      logger.error('failed to publish claimed delivery to SQS; lease expiry will recover', {
        eventId: msg.eventId,
        deliveryId: msg.deliveryId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return {
    claimed: claimedMessages.length,
    enqueued,
    messages: claimedMessages.map(({ deliveryId, leaseToken }) => ({ deliveryId, leaseToken })),
  };
}

/** Delete events older than 30 days whose deliveries are all terminal, plus expired sessions. */
export async function runRetentionCleanup(
  pool: Pool,
  logger: Logger = createLogger('scheduler'),
): Promise<{ deletedEvents: number; deletedSessions: number }> {
  const eventsRes = await pool.query<{ id: string }>(
    `delete from events
     where created_at < now() - interval '30 days'
       and not exists (
         select 1
         from deliveries d
         where d.event_id = events.id
           and d.status in ('pending', 'queued', 'delivering')
       )
     returning id`,
  );

  const sessionsRes = await pool.query<{ token_hash: string }>(
    `delete from sessions
     where expires_at <= now()
     returning token_hash`,
  );

  if (eventsRes.rows.length > 0 || sessionsRes.rows.length > 0) {
    logger.info('retention cleanup finished', {
      deletedEvents: eventsRes.rows.length,
      deletedSessions: sessionsRes.rows.length,
    });
  }

  return {
    deletedEvents: eventsRes.rows.length,
    deletedSessions: sessionsRes.rows.length,
  };
}

/** Run one full scheduler cycle: recover expired leases, expire 7-day deliveries, and claim due work. */
export async function runSchedulerTick(
  pool: Pool,
  queue: DeliveryQueue,
  options: ClaimOptions = {},
  logger: Logger = createLogger('scheduler'),
): Promise<SchedulerTickResult> {
  const recovered = await recoverExpiredLeases(pool, logger);
  const expired = await expireOldDeliveries(pool, logger);
  const { claimed, enqueued } = await claimDueDeliveries(pool, queue, options, logger);
  return { recovered, expired, claimed, enqueued };
}

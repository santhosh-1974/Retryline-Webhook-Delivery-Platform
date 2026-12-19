import { useCallback, useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import {
  ApiClientError,
  apiRequest,
  type DeliveryDetailDto,
  type DeliverySummaryDto,
} from '../api.js';
import { AttemptTimeline, type TimelineAttemptItem } from '../components/AttemptTimeline.js';
import { AppLayout } from '../components/Layout.js';
import { TimeText } from '../components/TimeText.js';
import { useAppDetails } from '../hooks/useAppHeader.js';
import { NotFoundPage } from './PublicPages.js';

const DELIVERY_STATUSES = ['', 'pending', 'queued', 'delivering', 'succeeded', 'dead', 'skipped'];

export function DeliveriesPage() {
  const { id } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const statusFilter = searchParams.get('status') ?? '';
  const { app, notFound } = useAppDetails(id);

  const [deliveries, setDeliveries] = useState<DeliverySummaryDto[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);

  const loadMore = async (cursor: string) => {
    if (!id) return;
    const params = new URLSearchParams();
    if (statusFilter) params.set('status', statusFilter);
    params.set('cursor', cursor);
    const res = await apiRequest<{ items: DeliverySummaryDto[]; nextCursor: string | null }>(
      `/apps/${id}/deliveries?${params.toString()}`,
    );
    setDeliveries((prev) => [...prev, ...res.items]);
    setNextCursor(res.nextCursor);
  };

  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    const params = new URLSearchParams();
    if (statusFilter) params.set('status', statusFilter);
    const query = params.toString() ? `?${params.toString()}` : '';
    void apiRequest<{ items: DeliverySummaryDto[]; nextCursor: string | null }>(
      `/apps/${id}/deliveries${query}`,
    )
      .then((res) => {
        if (!cancelled) {
          setDeliveries(res.items);
          setNextCursor(res.nextCursor);
          setError(null);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Failed to load deliveries');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [id, statusFilter, refreshTick]);

  if (notFound) return <NotFoundPage />;

  return (
    <AppLayout appId={id} appName={app?.name}>
      <h1>Deliveries</h1>
      <div style={{ marginBottom: '16px' }}>
        <label htmlFor="delivery-status-filter" style={{ fontSize: '14px', marginRight: '8px' }}>
          Status:
        </label>
        <select
          id="delivery-status-filter"
          className="input"
          style={{ width: 'auto' }}
          value={statusFilter}
          onChange={(e) => {
            const val = e.target.value;
            if (val) setSearchParams({ status: val });
            else setSearchParams({});
          }}
        >
          {DELIVERY_STATUSES.map((st) => (
            <option key={st || 'all'} value={st}>
              {st || 'All statuses'}
            </option>
          ))}
        </select>
      </div>

      {error && (
        <div className="banner-error">
          <div>{error}</div>
          <button
            type="button"
            className="btn btn-sm"
            style={{ marginTop: '8px' }}
            onClick={() => {
              setLoading(true);
              setRefreshTick((t) => t + 1);
            }}
          >
            Try again
          </button>
        </div>
      )}

      {loading && deliveries.length === 0 ? (
        <div className="panel">Loading deliveries...</div>
      ) : deliveries.length === 0 ? (
        <div className="panel">
          <p style={{ margin: 0 }}>No deliveries match this filter.</p>
        </div>
      ) : (
        <>
          <table className="data-table">
            <thead>
              <tr>
                <th>Delivery ID</th>
                <th>Event</th>
                <th>Endpoint</th>
                <th>Status</th>
                <th>Attempts</th>
                <th>Created</th>
              </tr>
            </thead>
            <tbody>
              {deliveries.map((d) => (
                <tr key={d.id}>
                  <td data-label="Delivery ID" className="mono">
                    <Link to={`/app/${id}/deliveries/${d.id}`}>{d.id}</Link>
                  </td>
                  <td data-label="Event" className="mono">
                    {d.eventType}
                    {d.orderingKey ? ` (${d.orderingKey} #${d.seq})` : ''}
                  </td>
                  <td data-label="Endpoint" className="mono">
                    {d.endpointUrl}
                  </td>
                  <td data-label="Status">
                    <span className={`status-text status-${d.status}`}>{d.status}</span>
                  </td>
                  <td data-label="Attempts" className="mono">
                    {d.attemptCount}
                  </td>
                  <td data-label="Created">
                    <TimeText iso={d.createdAt} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {nextCursor && (
            <button
              type="button"
              className="btn btn-sm"
              style={{ marginTop: '16px' }}
              onClick={() => void loadMore(nextCursor)}
            >
              Load more
            </button>
          )}
        </>
      )}
    </AppLayout>
  );
}

export function DeliveryDetailPage() {
  const { id, did } = useParams();
  const { app, notFound: appNotFound } = useAppDetails(id);
  const [delivery, setDelivery] = useState<DeliveryDetailDto | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmSkip, setConfirmSkip] = useState(false);

  const load = useCallback(async () => {
    if (!id || !did) return;
    const data = await apiRequest<DeliveryDetailDto>(`/apps/${id}/deliveries/${did}`);
    setDelivery(data);
    setError(null);
  }, [id, did]);

  useEffect(() => {
    if (!id || !did) return;
    let cancelled = false;
    void apiRequest<DeliveryDetailDto>(`/apps/${id}/deliveries/${did}`)
      .then((data) => {
        if (!cancelled) {
          setDelivery(data);
          setError(null);
        }
      })
      .catch((err) => {
        if (cancelled) return;
        if (err instanceof ApiClientError && err.status === 404) {
          setNotFound(true);
        } else {
          setError(err instanceof Error ? err.message : 'Failed to load delivery');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [id, did]);

  // Poll every 5 s while status is unfinished (e.g. after Replay)
  useEffect(() => {
    if (!delivery) return;
    if (
      delivery.status === 'pending' ||
      delivery.status === 'queued' ||
      delivery.status === 'delivering'
    ) {
      const timer = setInterval(() => {
        void load();
      }, 5000);
      return () => clearInterval(timer);
    }
    return undefined;
  }, [delivery, load]);

  if (appNotFound || notFound) return <NotFoundPage />;

  const handleReplay = async () => {
    if (!id || !did) return;
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/apps/${id}/deliveries/${did}/replay`, { method: 'POST' });
      setNotice('Replay queued');
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Failed to replay delivery');
    }
  };

  const handleSkip = async () => {
    if (!id || !did) return;
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/apps/${id}/deliveries/${did}/skip`, { method: 'POST' });
      setConfirmSkip(false);
      setNotice('Delivery skipped');
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Failed to skip delivery');
    }
  };

  const timelineItems: TimelineAttemptItem[] =
    delivery?.attempts.map((att, idx) => {
      const next = delivery.attempts[idx + 1];
      let waitLabel: string | undefined;
      if (att.result === 'failure' && next) {
        const diffSec = Math.max(
          0,
          Math.round((Date.parse(next.startedAt) - Date.parse(att.startedAt)) / 1000),
        );
        waitLabel = `waited ${diffSec} s before next try`;
      }
      return {
        id: att.id,
        attemptNumber: att.attemptNumber,
        timestampIso: att.startedAt,
        result: att.result,
        statusCode: att.statusCode,
        errorCode: att.errorCode,
        durationMs: att.durationMs,
        waitLabel,
        responseExcerpt: att.responseExcerpt,
      };
    }) ?? [];

  return (
    <AppLayout appId={id} appName={app?.name}>
      <p style={{ marginTop: 0 }}>
        <Link to={`/app/${id}/deliveries`}>Back to deliveries</Link>
      </p>
      <h1>Delivery detail</h1>

      {error && <div className="banner-error">{error}</div>}
      {notice && <div className="banner-info">{notice}</div>}

      {loading && !delivery ? (
        <div className="panel">Loading delivery...</div>
      ) : (
        delivery && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
            {delivery.orderingKey && delivery.status === 'dead' && (
              <div className="banner-warning">
                Blocking later events for key <code className="mono">{delivery.orderingKey}</code>
                {delivery.blockingLaterCount > 0 ? ` (${delivery.blockingLaterCount} waiting)` : ''}
                . Choose Replay or Skip.
              </div>
            )}

            {delivery.endpoint.status === 'disabled' && (
              <div className="banner-error">
                Disabled because the receiver returned{' '}
                {delivery.endpoint.disabledReason ?? '410 Gone'}.{' '}
                <Link to={`/app/${id}/endpoints/${delivery.endpoint.id}`}>Open endpoint</Link> to
                resume before replaying.
              </div>
            )}

            <div className="panel">
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px', alignItems: 'center' }}>
                <span className={`status-text status-${delivery.status}`}>{delivery.status}</span>
                <span className="mono">{delivery.id}</span>
              </div>
              <div style={{ marginTop: '12px', fontSize: '14px' }}>
                <div>
                  <strong>Endpoint:</strong>{' '}
                  <Link to={`/app/${id}/endpoints/${delivery.endpoint.id}`} className="mono">
                    {delivery.endpoint.url}
                  </Link>
                </div>
                <div>
                  <strong>Event:</strong>{' '}
                  <Link to={`/app/${id}/events/${delivery.event.id}`} className="mono">
                    {delivery.event.id} ({delivery.event.type})
                  </Link>
                </div>
                <div>
                  <strong>Created:</strong> <TimeText iso={delivery.createdAt} />
                </div>
                <div>
                  <strong>Expires:</strong> <TimeText iso={delivery.expiresAt} />
                </div>
              </div>

              {delivery.status === 'dead' && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginTop: '16px' }}>
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={delivery.endpoint.status === 'disabled'}
                    onClick={() => void handleReplay()}
                  >
                    Replay
                  </button>
                  {delivery.orderingKey && !confirmSkip && (
                    <button
                      type="button"
                      className="btn btn-danger"
                      onClick={() => setConfirmSkip(true)}
                    >
                      Skip
                    </button>
                  )}
                </div>
              )}

              {confirmSkip && (
                <div className="card" style={{ marginTop: '12px' }}>
                  <p style={{ marginTop: 0 }}>
                    Skipping marks this delivery as <code className="mono">skipped</code> and
                    unblocks later events for <code className="mono">{delivery.orderingKey}</code>.
                  </p>
                  <div style={{ display: 'flex', gap: '8px' }}>
                    <button
                      type="button"
                      className="btn btn-danger"
                      onClick={() => void handleSkip()}
                    >
                      Confirm skip
                    </button>
                    <button type="button" className="btn" onClick={() => setConfirmSkip(false)}>
                      Cancel
                    </button>
                  </div>
                </div>
              )}
            </div>

            <div>
              <h2>Attempt timeline</h2>
              <div className="card">
                <AttemptTimeline items={timelineItems} />
              </div>
            </div>

            <div>
              <h2>Request headers and payload</h2>
              <pre>
                <code>
                  {`content-type: application/json\nwebhook-id: ${delivery.event.id}\nwebhook-timestamp: <attempt unix seconds>\nwebhook-signature: v1,<hmac-sha256-base64>\n\n${delivery.event.payloadText}`}
                </code>
              </pre>
            </div>
          </div>
        )
      )}
    </AppLayout>
  );
}

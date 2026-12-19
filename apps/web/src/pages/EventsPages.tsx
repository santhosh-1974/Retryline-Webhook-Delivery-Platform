import { useEffect, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ApiClientError, apiRequest, type EventSummaryDto } from '../api.js';
import { AppLayout } from '../components/Layout.js';
import { TimeText } from '../components/TimeText.js';
import { useAppDetails } from '../hooks/useAppHeader.js';
import { NotFoundPage } from './PublicPages.js';

export function EventsPage() {
  const { id } = useParams();
  const { app, notFound } = useAppDetails(id);
  const [events, setEvents] = useState<EventSummaryDto[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [typeFilter, setTypeFilter] = useState('');
  const [appliedType, setAppliedType] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);

  const loadMore = async (cursor: string) => {
    if (!id) return;
    const params = new URLSearchParams();
    if (appliedType) params.set('type', appliedType);
    params.set('cursor', cursor);
    const res = await apiRequest<{ items: EventSummaryDto[]; nextCursor: string | null }>(
      `/apps/${id}/events?${params.toString()}`,
    );
    setEvents((prev) => [...prev, ...res.items]);
    setNextCursor(res.nextCursor);
  };

  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    const params = new URLSearchParams();
    if (appliedType) params.set('type', appliedType);
    const query = params.toString() ? `?${params.toString()}` : '';
    void apiRequest<{ items: EventSummaryDto[]; nextCursor: string | null }>(
      `/apps/${id}/events${query}`,
    )
      .then((res) => {
        if (!cancelled) {
          setEvents(res.items);
          setNextCursor(res.nextCursor);
          setError(null);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Failed to load events');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [id, appliedType, refreshTick]);

  if (notFound) return <NotFoundPage />;

  const handleFilter = (e: FormEvent) => {
    e.preventDefault();
    setAppliedType(typeFilter.trim());
  };

  return (
    <AppLayout appId={id} appName={app?.name}>
      <h1>Events</h1>
      <form
        onSubmit={handleFilter}
        style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginBottom: '16px' }}
      >
        <input
          aria-label="Filter by event type"
          className="input mono"
          style={{ maxWidth: '280px' }}
          placeholder="Filter by event type"
          value={typeFilter}
          onChange={(e) => setTypeFilter(e.target.value)}
        />
        <button type="submit" className="btn btn-sm">
          Apply filter
        </button>
      </form>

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

      {loading && events.length === 0 ? (
        <div className="panel">Loading events...</div>
      ) : events.length === 0 ? (
        <div className="panel">
          <p style={{ margin: 0 }}>No events found for this filter.</p>
        </div>
      ) : (
        <>
          <table className="data-table">
            <thead>
              <tr>
                <th>Event ID</th>
                <th>Type</th>
                <th>Ordering key</th>
                <th>Created</th>
              </tr>
            </thead>
            <tbody>
              {events.map((ev) => (
                <tr key={ev.id}>
                  <td data-label="Event ID" className="mono">
                    <Link to={`/app/${id}/events/${ev.id}`}>{ev.id}</Link>
                  </td>
                  <td data-label="Type" className="mono">
                    {ev.type}
                  </td>
                  <td data-label="Ordering key" className="mono">
                    {ev.orderingKey ?? 'None'}
                  </td>
                  <td data-label="Created">
                    <TimeText iso={ev.createdAt} />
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

interface EventDetailDto {
  id: string;
  type: string;
  payloadText: string;
  orderingKey: string | null;
  createdAt: string;
  deliveries: Array<{
    id: string;
    endpointId: string;
    endpointUrl: string;
    status: string;
    attemptCount: number;
    createdAt: string;
    completedAt: string | null;
  }>;
}

export function EventDetailPage() {
  const { id, vid } = useParams();
  const { app, notFound: appNotFound } = useAppDetails(id);
  const [event, setEvent] = useState<EventDetailDto | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!id || !vid) return;
    let cancelled = false;
    void apiRequest<EventDetailDto>(`/apps/${id}/events/${vid}`)
      .then((res) => {
        if (!cancelled) setEvent(res);
      })
      .catch((err) => {
        if (cancelled) return;
        if (err instanceof ApiClientError && err.status === 404) {
          setNotFound(true);
        } else {
          setError(err instanceof Error ? err.message : 'Failed to load event');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [id, vid]);

  if (appNotFound || notFound) return <NotFoundPage />;

  let formattedPayload = event?.payloadText ?? '';
  if (formattedPayload) {
    try {
      formattedPayload = JSON.stringify(JSON.parse(formattedPayload), null, 2);
    } catch {
      // Keep raw payload text
    }
  }

  return (
    <AppLayout appId={id} appName={app?.name}>
      <p style={{ marginTop: 0 }}>
        <Link to={`/app/${id}/events`}>Back to events</Link>
      </p>
      <h1>Event detail</h1>
      {error && <div className="banner-error">{error}</div>}
      {loading ? (
        <div className="panel">Loading event...</div>
      ) : (
        event && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
            <div className="panel">
              <div>
                <strong>ID:</strong> <span className="mono">{event.id}</span>
              </div>
              <div>
                <strong>Type:</strong> <span className="mono">{event.type}</span>
              </div>
              <div>
                <strong>Ordering key:</strong>{' '}
                <span className="mono">{event.orderingKey ?? 'None'}</span>
              </div>
              <div>
                <strong>Created:</strong> <TimeText iso={event.createdAt} />
              </div>
            </div>

            <div>
              <h2>Payload</h2>
              <pre>
                <code>{formattedPayload}</code>
              </pre>
            </div>

            <div>
              <h2>Deliveries</h2>
              {event.deliveries.length === 0 ? (
                <p className="muted">No matching endpoints for this event.</p>
              ) : (
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Delivery ID</th>
                      <th>Endpoint</th>
                      <th>Status</th>
                      <th>Attempts</th>
                    </tr>
                  </thead>
                  <tbody>
                    {event.deliveries.map((d) => (
                      <tr key={d.id}>
                        <td data-label="Delivery ID" className="mono">
                          <Link to={`/app/${id}/deliveries/${d.id}`}>{d.id}</Link>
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
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        )
      )}
    </AppLayout>
  );
}

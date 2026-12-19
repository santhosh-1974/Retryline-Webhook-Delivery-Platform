import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ApiClientError, apiRequest, type EndpointDto } from '../api.js';
import { AppLayout } from '../components/Layout.js';
import { TimeText } from '../components/TimeText.js';
import { useAppDetails } from '../hooks/useAppHeader.js';
import { NotFoundPage } from './PublicPages.js';

function formatEndpointState(ep: EndpointDto): string {
  if (ep.status === 'disabled') {
    return ep.disabledReason
      ? `Disabled because the receiver returned ${ep.disabledReason}.`
      : 'Disabled.';
  }
  if (ep.status === 'paused') {
    return 'Paused';
  }
  if (ep.breakerState === 'open' && ep.openUntil) {
    return `Paused after repeated failures. Next test at ${new Date(ep.openUntil).toLocaleTimeString()}.`;
  }
  if (ep.breakerState === 'half_open') {
    return 'Testing recovery (half_open)';
  }
  return 'active';
}

export function EndpointsPage() {
  const { id } = useParams();
  const { app, notFound } = useAppDetails(id);
  const [endpoints, setEndpoints] = useState<EndpointDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showAdd, setShowAdd] = useState(false);
  const [url, setUrl] = useState('');
  const [eventTypesRaw, setEventTypesRaw] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [createdSecret, setCreatedSecret] = useState<string | null>(null);
  const [copiedSecret, setCopiedSecret] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);

  const load = useCallback(async () => {
    if (!id) return;
    const res = await apiRequest<{ items: EndpointDto[] }>(`/apps/${id}/endpoints`);
    setEndpoints(res.items);
    setError(null);
  }, [id]);

  const reload = () => {
    setLoading(true);
    setRefreshTick((t) => t + 1);
  };

  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    void apiRequest<{ items: EndpointDto[] }>(`/apps/${id}/endpoints`)
      .then((res) => {
        if (!cancelled) {
          setEndpoints(res.items);
          setError(null);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Failed to load endpoints');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [id, refreshTick]);

  if (notFound) return <NotFoundPage />;

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    if (!id) return;
    setFormError(null);
    const eventTypes = eventTypesRaw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    try {
      const created = await apiRequest<EndpointDto>(`/apps/${id}/endpoints`, {
        method: 'POST',
        body: JSON.stringify({ url, eventTypes }),
      });
      setCreatedSecret(created.secret ?? null);
      setUrl('');
      setEventTypesRaw('');
      await load();
    } catch (err) {
      setFormError(err instanceof ApiClientError ? err.message : 'Failed to create endpoint');
    }
  };

  return (
    <AppLayout appId={id} appName={app?.name}>
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: '16px',
          marginBottom: '24px',
        }}
      >
        <h1 style={{ margin: 0 }}>Endpoints</h1>
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => {
            setCreatedSecret(null);
            setFormError(null);
            setShowAdd(true);
          }}
        >
          Add endpoint
        </button>
      </div>

      {error && (
        <div className="banner-error">
          <div>{error}</div>
          <button
            type="button"
            className="btn btn-sm"
            style={{ marginTop: '8px' }}
            onClick={reload}
          >
            Try again
          </button>
        </div>
      )}

      {loading ? (
        <div className="panel">Loading endpoints...</div>
      ) : endpoints.length === 0 ? (
        <div className="panel">
          <p style={{ marginTop: 0 }}>No endpoints configured for this application yet.</p>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              setCreatedSecret(null);
              setShowAdd(true);
            }}
          >
            Add endpoint
          </button>
        </div>
      ) : (
        <table className="data-table">
          <thead>
            <tr>
              <th>URL</th>
              <th>State</th>
              <th>Event types</th>
              <th>Last result</th>
            </tr>
          </thead>
          <tbody>
            {endpoints.map((ep) => (
              <tr key={ep.id}>
                <td data-label="URL" className="mono">
                  <Link to={`/app/${id}/endpoints/${ep.id}`}>{ep.url}</Link>
                </td>
                <td data-label="State">
                  <span className={`status-text status-${ep.status}`}>
                    {formatEndpointState(ep)}
                  </span>
                </td>
                <td data-label="Event types" className="mono">
                  {ep.eventTypes.length === 0 ? 'all' : ep.eventTypes.join(', ')}
                </td>
                <td data-label="Last result">
                  {ep.lastResult ? (
                    <span>
                      {ep.lastResult.result} (HTTP {ep.lastResult.statusCode ?? 'err'}) at{' '}
                      <TimeText iso={ep.lastResult.finishedAt} />
                    </span>
                  ) : (
                    <span className="muted">None</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {showAdd && (
        <div className="dialog-backdrop" role="dialog" aria-modal="true" aria-label="Add endpoint">
          <div className="dialog-box">
            <h2 style={{ marginTop: 0 }}>Add endpoint</h2>
            {createdSecret ? (
              <div>
                <div className="banner-info">
                  Copy this signing secret now. It will not be shown again.
                </div>
                <pre style={{ marginBottom: '12px' }}>
                  <code>{createdSecret}</code>
                </pre>
                <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end' }}>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      void navigator.clipboard.writeText(createdSecret);
                      setCopiedSecret(true);
                    }}
                  >
                    {copiedSecret ? 'Copied' : 'Copy secret'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => {
                      setShowAdd(false);
                      setCreatedSecret(null);
                      setCopiedSecret(false);
                    }}
                  >
                    Done
                  </button>
                </div>
              </div>
            ) : (
              <form onSubmit={(e) => void handleCreate(e)}>
                {formError && <div className="banner-error">{formError}</div>}
                <div className="field">
                  <label htmlFor="ep-url">Endpoint URL</label>
                  <input
                    id="ep-url"
                    className="input mono"
                    type="url"
                    required
                    placeholder="https://example.com/webhooks"
                    value={url}
                    onChange={(e) => setUrl(e.target.value)}
                  />
                </div>
                <div className="field">
                  <label htmlFor="ep-types">Event types (comma separated, empty means all)</label>
                  <input
                    id="ep-types"
                    className="input mono"
                    placeholder="order.paid, order.refunded"
                    value={eventTypesRaw}
                    onChange={(e) => setEventTypesRaw(e.target.value)}
                  />
                </div>
                <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end' }}>
                  <button type="button" className="btn" onClick={() => setShowAdd(false)}>
                    Cancel
                  </button>
                  <button type="submit" className="btn btn-primary">
                    Save endpoint
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}
    </AppLayout>
  );
}

export function EndpointDetailPage() {
  const { id, eid } = useParams();
  const navigate = useNavigate();
  const { app, notFound: appNotFound } = useAppDetails(id);
  const [endpoint, setEndpoint] = useState<EndpointDto | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [url, setUrl] = useState('');
  const [eventTypesRaw, setEventTypesRaw] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [rotatedSecret, setRotatedSecret] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmInput, setConfirmInput] = useState('');

  const load = useCallback(async () => {
    if (!id || !eid) return;
    const ep = await apiRequest<EndpointDto>(`/apps/${id}/endpoints/${eid}`);
    setEndpoint(ep);
    setUrl(ep.url);
    setEventTypesRaw(ep.eventTypes.join(', '));
    setError(null);
  }, [id, eid]);

  useEffect(() => {
    if (!id || !eid) return;
    let cancelled = false;
    void apiRequest<EndpointDto>(`/apps/${id}/endpoints/${eid}`)
      .then((ep) => {
        if (!cancelled) {
          setEndpoint(ep);
          setUrl(ep.url);
          setEventTypesRaw(ep.eventTypes.join(', '));
          setError(null);
        }
      })
      .catch((err) => {
        if (cancelled) return;
        if (err instanceof ApiClientError && err.status === 404) {
          setNotFound(true);
        } else {
          setError(err instanceof Error ? err.message : 'Failed to load endpoint');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [id, eid]);

  if (appNotFound || notFound) return <NotFoundPage />;

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    if (!id || !eid) return;
    setError(null);
    setNotice(null);
    const eventTypes = eventTypesRaw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    try {
      await apiRequest(`/apps/${id}/endpoints/${eid}`, {
        method: 'PATCH',
        body: JSON.stringify({ url, eventTypes }),
      });
      setNotice('Endpoint updated.');
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Failed to update endpoint');
    }
  };

  const handlePauseOrResume = async () => {
    if (!id || !eid || !endpoint) return;
    const action = endpoint.status === 'active' ? 'pause' : 'resume';
    await apiRequest(`/apps/${id}/endpoints/${eid}/${action}`, { method: 'POST' });
    setNotice(action === 'pause' ? 'Endpoint paused.' : 'Endpoint resumed.');
    await load();
  };

  const handleRotate = async () => {
    if (!id || !eid) return;
    const res = await apiRequest<{ secret: string }>(`/apps/${id}/endpoints/${eid}/rotate-secret`, {
      method: 'POST',
    });
    setRotatedSecret(res.secret);
    setNotice('Secret rotated. Previous secret remains valid for 24 hours.');
    await load();
  };

  const handleDelete = async (e: FormEvent) => {
    e.preventDefault();
    if (!id || !eid) return;
    await apiRequest(`/apps/${id}/endpoints/${eid}`, { method: 'DELETE' });
    navigate(`/app/${id}/endpoints`, { replace: true });
  };

  return (
    <AppLayout appId={id} appName={app?.name}>
      <p style={{ marginTop: 0 }}>
        <Link to={`/app/${id}/endpoints`}>Back to endpoints</Link>
      </p>
      <h1>Endpoint detail</h1>
      {error && <div className="banner-error">{error}</div>}
      {notice && <div className="banner-info">{notice}</div>}

      {loading ? (
        <div className="panel">Loading endpoint...</div>
      ) : (
        endpoint && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
            <div className="panel">
              <div>
                <strong>Status:</strong>{' '}
                <span className={`status-text status-${endpoint.status}`}>
                  {formatEndpointState(endpoint)}
                </span>
              </div>
              <div style={{ marginTop: '8px' }}>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => void handlePauseOrResume()}
                >
                  {endpoint.status === 'active' ? 'Pause endpoint' : 'Resume endpoint'}
                </button>{' '}
                <button type="button" className="btn btn-sm" onClick={() => void handleRotate()}>
                  Rotate secret
                </button>
              </div>
              {rotatedSecret && (
                <div style={{ marginTop: '12px' }}>
                  <div style={{ fontSize: '14px', fontWeight: 600 }}>New secret (shown once):</div>
                  <pre style={{ marginTop: '4px' }}>
                    <code>{rotatedSecret}</code>
                  </pre>
                </div>
              )}
            </div>

            <form className="card" onSubmit={(e) => void handleSave(e)}>
              <h2 style={{ marginTop: 0 }}>Settings</h2>
              <div className="field">
                <label htmlFor="edit-ep-url">URL</label>
                <input
                  id="edit-ep-url"
                  className="input mono"
                  type="url"
                  required
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="edit-ep-types">
                  Event types (comma separated, empty means all)
                </label>
                <input
                  id="edit-ep-types"
                  className="input mono"
                  value={eventTypesRaw}
                  onChange={(e) => setEventTypesRaw(e.target.value)}
                />
              </div>
              <button type="submit" className="btn btn-primary">
                Save settings
              </button>
            </form>

            <div className="card">
              <h2 style={{ marginTop: 0 }}>Delete endpoint</h2>
              {!confirmDelete ? (
                <button
                  type="button"
                  className="btn btn-danger"
                  onClick={() => setConfirmDelete(true)}
                >
                  Delete endpoint
                </button>
              ) : (
                <form onSubmit={(e) => void handleDelete(e)}>
                  <div className="field">
                    <label htmlFor="confirm-ep-url">
                      Type <code className="mono">{endpoint.url}</code> to confirm
                    </label>
                    <input
                      id="confirm-ep-url"
                      className="input mono"
                      value={confirmInput}
                      onChange={(e) => setConfirmInput(e.target.value)}
                    />
                  </div>
                  <div style={{ display: 'flex', gap: '8px' }}>
                    <button
                      type="submit"
                      className="btn btn-danger"
                      disabled={confirmInput !== endpoint.url}
                    >
                      Confirm delete endpoint
                    </button>
                    <button type="button" className="btn" onClick={() => setConfirmDelete(false)}>
                      Cancel
                    </button>
                  </div>
                </form>
              )}
            </div>
          </div>
        )
      )}
    </AppLayout>
  );
}

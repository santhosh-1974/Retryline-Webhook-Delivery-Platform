import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ApiClientError, apiRequest, type ApiKeyDto } from '../api.js';
import { AppLayout } from '../components/Layout.js';
import { TimeText } from '../components/TimeText.js';
import { useAppDetails } from '../hooks/useAppHeader.js';
import { NotFoundPage } from './PublicPages.js';

export function KeysPage() {
  const { id } = useParams();
  const { app, notFound } = useAppDetails(id);
  const [keys, setKeys] = useState<ApiKeyDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [name, setName] = useState('');
  const [createdKey, setCreatedKey] = useState<string | null>(null);
  const [earlyCloseWarning, setEarlyCloseWarning] = useState(false);
  const [copied, setCopied] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);

  const load = useCallback(async () => {
    if (!id) return;
    const res = await apiRequest<{ items: ApiKeyDto[] }>(`/apps/${id}/keys`);
    setKeys(res.items);
    setError(null);
  }, [id]);

  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    void apiRequest<{ items: ApiKeyDto[] }>(`/apps/${id}/keys`)
      .then((res) => {
        if (!cancelled) {
          setKeys(res.items);
          setError(null);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Failed to load API keys');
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
    const res = await apiRequest<ApiKeyDto>(`/apps/${id}/keys`, {
      method: 'POST',
      body: JSON.stringify({ name }),
    });
    setCreatedKey(res.rawKey ?? null);
    setEarlyCloseWarning(false);
    setCopied(false);
    setName('');
    await load();
  };

  const handleRevoke = async (keyId: string) => {
    if (!id) return;
    await apiRequest(`/apps/${id}/keys/${keyId}`, { method: 'DELETE' });
    await load();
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
        <h1 style={{ margin: 0 }}>API keys</h1>
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => {
            setCreatedKey(null);
            setEarlyCloseWarning(false);
            setShowCreate(true);
          }}
        >
          Create key
        </button>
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

      {loading ? (
        <div className="panel">Loading API keys...</div>
      ) : keys.length === 0 ? (
        <div className="panel">
          <p style={{ marginTop: 0 }}>No API keys created for this application yet.</p>
          <button type="button" className="btn btn-primary" onClick={() => setShowCreate(true)}>
            Create key
          </button>
        </div>
      ) : (
        <table className="data-table">
          <thead>
            <tr>
              <th>Name</th>
              <th>Prefix</th>
              <th>Created</th>
              <th>Last used</th>
              <th>Status</th>
              <th>Action</th>
            </tr>
          </thead>
          <tbody>
            {keys.map((k) => (
              <tr key={k.id}>
                <td data-label="Name">{k.name}</td>
                <td data-label="Prefix" className="mono">
                  {k.prefix}...
                </td>
                <td data-label="Created">
                  <TimeText iso={k.createdAt} />
                </td>
                <td data-label="Last used">
                  <TimeText iso={k.lastUsedAt} />
                </td>
                <td data-label="Status">
                  <span className={`status-text status-${k.revokedAt ? 'revoked' : 'active'}`}>
                    {k.revokedAt ? 'revoked' : 'active'}
                  </span>
                </td>
                <td data-label="Action">
                  {!k.revokedAt ? (
                    <button
                      type="button"
                      className="btn btn-danger btn-sm"
                      onClick={() => void handleRevoke(k.id)}
                    >
                      Revoke
                    </button>
                  ) : (
                    <span className="muted">Revoked</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {showCreate && (
        <div
          className="dialog-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Create API key"
        >
          <div className="dialog-box">
            <h2 style={{ marginTop: 0 }}>Create key</h2>
            {createdKey ? (
              <div>
                <div className="banner-info">
                  Copy this API key now. The key cannot be shown again.
                </div>
                {earlyCloseWarning && (
                  <div className="banner-warning">
                    Warning: the key cannot be shown again after closing this dialog. Copy it first
                    or click &quot;I have copied it&quot;.
                  </div>
                )}
                <pre style={{ marginBottom: '12px' }}>
                  <code>{createdKey}</code>
                </pre>
                <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end' }}>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      void navigator.clipboard.writeText(createdKey);
                      setCopied(true);
                    }}
                  >
                    {copied ? 'Copied' : 'Copy key'}
                  </button>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      if (!copied && !earlyCloseWarning) {
                        setEarlyCloseWarning(true);
                      } else {
                        setShowCreate(false);
                        setCreatedKey(null);
                      }
                    }}
                  >
                    Close
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => {
                      setShowCreate(false);
                      setCreatedKey(null);
                    }}
                  >
                    I have copied it
                  </button>
                </div>
              </div>
            ) : (
              <form onSubmit={(e) => void handleCreate(e)}>
                <div className="field">
                  <label htmlFor="key-name">Key name</label>
                  <input
                    id="key-name"
                    className="input"
                    required
                    maxLength={60}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                  />
                </div>
                <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end' }}>
                  <button type="button" className="btn" onClick={() => setShowCreate(false)}>
                    Cancel
                  </button>
                  <button type="submit" className="btn btn-primary">
                    Create key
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

function RenameAppForm({
  appId,
  initialName,
  onRenamed,
  onError,
  onSuccess,
}: {
  appId: string;
  initialName: string;
  onRenamed: (app: { id: string; name: string; createdAt: string }) => void;
  onError: (msg: string | null) => void;
  onSuccess: (msg: string | null) => void;
}) {
  const [name, setName] = useState(initialName);

  const handleRename = async (e: FormEvent) => {
    e.preventDefault();
    onError(null);
    onSuccess(null);
    try {
      const updated = await apiRequest<{ id: string; name: string; createdAt: string }>(
        `/apps/${appId}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ name }),
        },
      );
      onRenamed(updated);
      onSuccess('Application renamed.');
    } catch (err) {
      onError(err instanceof ApiClientError ? err.message : 'Failed to rename application');
    }
  };

  return (
    <form className="card" onSubmit={(e) => void handleRename(e)}>
      <h2 style={{ marginTop: 0 }}>Rename application</h2>
      <div className="field">
        <label htmlFor="app-rename">Application name</label>
        <input
          id="app-rename"
          className="input"
          required
          maxLength={60}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </div>
      <button type="submit" className="btn btn-primary">
        Save name
      </button>
    </form>
  );
}

export function SettingsPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { app, setApp, notFound } = useAppDetails(id);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmName, setConfirmName] = useState('');

  if (notFound) return <NotFoundPage />;

  const handleDelete = async (e: FormEvent) => {
    e.preventDefault();
    if (!id) return;
    await apiRequest(`/apps/${id}`, { method: 'DELETE' });
    navigate('/app', { replace: true });
  };

  return (
    <AppLayout appId={id} appName={app?.name}>
      <h1>Settings</h1>
      {error && <div className="banner-error">{error}</div>}
      {notice && <div className="banner-info">{notice}</div>}

      {app && id && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
          <RenameAppForm
            key={app.id}
            appId={id}
            initialName={app.name}
            onRenamed={setApp}
            onError={setError}
            onSuccess={setNotice}
          />

          <div className="card">
            <h2 style={{ marginTop: 0 }}>Delete application</h2>
            <p>
              Deleting this application removes all endpoints, API keys, events, deliveries, and
              attempts.
            </p>
            {!confirmDelete ? (
              <button
                type="button"
                className="btn btn-danger"
                onClick={() => setConfirmDelete(true)}
              >
                Delete application
              </button>
            ) : (
              <form onSubmit={(e) => void handleDelete(e)}>
                <div className="field">
                  <label htmlFor="confirm-app-name">
                    Type <code className="mono">{app.name}</code> to confirm
                  </label>
                  <input
                    id="confirm-app-name"
                    className="input"
                    value={confirmName}
                    onChange={(e) => setConfirmName(e.target.value)}
                  />
                </div>
                <div style={{ display: 'flex', gap: '8px' }}>
                  <button
                    type="submit"
                    className="btn btn-danger"
                    disabled={confirmName !== app.name}
                  >
                    Confirm delete application
                  </button>
                  <button type="button" className="btn" onClick={() => setConfirmDelete(false)}>
                    Cancel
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

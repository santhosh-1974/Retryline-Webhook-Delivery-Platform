import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ApiClientError, apiRequest, type AppDto, type UserDto } from '../api.js';
import { AppLayout } from '../components/Layout.js';
import { TimeText } from '../components/TimeText.js';

export function AppsPage() {
  const [apps, setApps] = useState<AppDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [name, setName] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);
  const navigate = useNavigate();

  const reloadApps = () => {
    setLoading(true);
    setRefreshTick((t) => t + 1);
  };

  useEffect(() => {
    let cancelled = false;
    void apiRequest<{ items: AppDto[] }>('/apps')
      .then((res) => {
        if (!cancelled) {
          setApps(res.items);
          setError(null);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Failed to load applications');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [refreshTick]);

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setSubmitting(true);
    try {
      const created = await apiRequest<AppDto>('/apps', {
        method: 'POST',
        body: JSON.stringify({ name }),
      });
      setShowCreate(false);
      setName('');
      navigate(`/app/${created.id}`);
    } catch (err) {
      setFormError(err instanceof ApiClientError ? err.message : 'Failed to create application');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AppLayout>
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
        <h1 style={{ margin: 0 }}>Applications</h1>
        <button type="button" className="btn btn-primary" onClick={() => setShowCreate(true)}>
          Create application
        </button>
      </div>

      {error && (
        <div className="banner-error">
          <div>{error}</div>
          <button
            type="button"
            className="btn btn-sm"
            style={{ marginTop: '8px' }}
            onClick={reloadApps}
          >
            Try again
          </button>
        </div>
      )}

      {loading ? (
        <div className="panel">Loading applications...</div>
      ) : apps.length === 0 ? (
        <div className="panel">
          <p style={{ marginTop: 0 }}>Create your first application to start sending webhooks.</p>
          <button type="button" className="btn btn-primary" onClick={() => setShowCreate(true)}>
            Create your first application
          </button>
        </div>
      ) : (
        <table className="data-table">
          <thead>
            <tr>
              <th>Name</th>
              <th>ID</th>
              <th>Created</th>
            </tr>
          </thead>
          <tbody>
            {apps.map((app) => (
              <tr key={app.id}>
                <td data-label="Name">
                  <Link to={`/app/${app.id}`}>{app.name}</Link>
                </td>
                <td data-label="ID" className="mono">
                  {app.id}
                </td>
                <td data-label="Created">
                  <TimeText iso={app.createdAt} />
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
          aria-label="Create application"
        >
          <div className="dialog-box">
            <h2 style={{ marginTop: 0 }}>Create application</h2>
            {formError && <div className="banner-error">{formError}</div>}
            <form onSubmit={(e) => void handleCreate(e)}>
              <div className="field">
                <label htmlFor="new-app-name">Application name</label>
                <input
                  id="new-app-name"
                  className="input"
                  required
                  maxLength={60}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </div>
              <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end' }}>
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    setShowCreate(false);
                    setFormError(null);
                  }}
                >
                  Cancel
                </button>
                <button type="submit" className="btn btn-primary" disabled={submitting}>
                  {submitting ? 'Creating...' : 'Create application'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </AppLayout>
  );
}

export function AccountPage() {
  const navigate = useNavigate();
  const [user, setUser] = useState<UserDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmEmail, setConfirmEmail] = useState('');

  useEffect(() => {
    void apiRequest<{ user: UserDto }>('/me')
      .then((res) => setUser(res.user))
      .catch((err) => setError(err instanceof Error ? err.message : 'Failed to load account'))
      .finally(() => setLoading(false));
  }, []);

  const handleLogout = async () => {
    await apiRequest('/auth/logout', { method: 'POST' });
    navigate('/login', { replace: true });
  };

  const handleDeleteAccount = async (e: FormEvent) => {
    e.preventDefault();
    await apiRequest('/me', { method: 'DELETE' });
    navigate('/', { replace: true });
  };

  return (
    <AppLayout>
      <h1>Account</h1>
      {error && <div className="banner-error">{error}</div>}
      {loading ? (
        <div className="panel">Loading account...</div>
      ) : (
        user && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
            <div className="card">
              <p style={{ marginTop: 0 }}>
                <strong>Email:</strong> {user.email}
              </p>
              <p>
                <strong>Created:</strong> <TimeText iso={user.createdAt} />
              </p>
              <button type="button" className="btn" onClick={() => void handleLogout()}>
                Log out
              </button>
            </div>

            <div className="card">
              <h2 style={{ marginTop: 0 }}>Delete account</h2>
              <p>
                Deleting your account permanently removes all applications, API keys, endpoints,
                events, and delivery logs.
              </p>
              {!confirmDelete ? (
                <button
                  type="button"
                  className="btn btn-danger"
                  onClick={() => setConfirmDelete(true)}
                >
                  Delete account
                </button>
              ) : (
                <form onSubmit={(e) => void handleDeleteAccount(e)}>
                  <div className="field">
                    <label htmlFor="delete-account-email">
                      Type <code className="mono">{user.email}</code> to confirm
                    </label>
                    <input
                      id="delete-account-email"
                      className="input"
                      value={confirmEmail}
                      onChange={(e) => setConfirmEmail(e.target.value)}
                    />
                  </div>
                  <div style={{ display: 'flex', gap: '8px' }}>
                    <button
                      type="submit"
                      className="btn btn-danger"
                      disabled={confirmEmail !== user.email}
                    >
                      Confirm delete account
                    </button>
                    <button
                      type="button"
                      className="btn"
                      onClick={() => {
                        setConfirmDelete(false);
                        setConfirmEmail('');
                      }}
                    >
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

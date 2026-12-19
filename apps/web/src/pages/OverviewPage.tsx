import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { apiRequest, type OverviewDto } from '../api.js';
import { AppLayout } from '../components/Layout.js';
import { useAppDetails } from '../hooks/useAppHeader.js';
import { NotFoundPage } from './PublicPages.js';

export function OverviewPage() {
  const { id } = useParams();
  const { app, notFound } = useAppDetails(id);
  const [overview, setOverview] = useState<OverviewDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copiedCurl, setCopiedCurl] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);

  const reload = () => {
    setLoading(true);
    setRefreshTick((t) => t + 1);
  };

  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    void apiRequest<OverviewDto>(`/apps/${id}/overview`)
      .then((data) => {
        if (!cancelled) {
          setOverview(data);
          setError(null);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Failed to load overview');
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

  const sampleCurl = `curl -X POST ${window.location.origin}/v1/events \\
  -H "Authorization: Bearer YOUR_API_KEY" \\
  -H "Idempotency-Key: test-event-1" \\
  -H "Content-Type: application/json" \\
  -d '{"type":"order.paid","data":{"orderId":"101"}}'`;

  const copyCurl = async () => {
    await navigator.clipboard.writeText(sampleCurl);
    setCopiedCurl(true);
    setTimeout(() => setCopiedCurl(false), 1500);
  };

  return (
    <AppLayout appId={id} appName={app?.name}>
      <h1>Overview</h1>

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
        <div className="panel">Loading overview...</div>
      ) : (
        overview &&
        (!overview.hasEvents ? (
          <div className="panel">
            <h2 style={{ marginTop: 0 }}>Finish setup</h2>
            <ol style={{ paddingLeft: '20px' }}>
              <li style={{ marginBottom: '12px' }}>
                <Link to={`/app/${id}/endpoints`}>Add an endpoint</Link>{' '}
                {overview.hasEndpoints ? '(done)' : '(pending)'}
              </li>
              <li style={{ marginBottom: '12px' }}>
                <Link to={`/app/${id}/keys`}>Create an API key</Link>{' '}
                {overview.hasApiKeys ? '(done)' : '(pending)'}
              </li>
              <li>
                Send a test event:
                <pre style={{ marginTop: '8px' }}>
                  <code>{sampleCurl}</code>
                </pre>
                <button
                  type="button"
                  className="btn btn-sm"
                  style={{ marginTop: '8px' }}
                  onClick={() => void copyCurl()}
                >
                  {copiedCurl ? 'Copied' : 'Copy curl command'}
                </button>
              </li>
            </ol>
          </div>
        ) : (
          <div className="metrics-grid">
            <div className="card">
              <div className="muted" style={{ fontSize: '14px' }}>
                Accepted (24 h)
              </div>
              <div className="metric-value mono">{overview.accepted}</div>
            </div>
            <div className="card">
              <div className="muted" style={{ fontSize: '14px' }}>
                Succeeded (24 h)
              </div>
              <div className="metric-value mono">{overview.succeeded}</div>
            </div>
            <div className="card">
              <div className="muted" style={{ fontSize: '14px' }}>
                Retrying (now)
              </div>
              <div className="metric-value mono">{overview.retrying}</div>
            </div>
            <div className="card">
              <div className="muted" style={{ fontSize: '14px' }}>
                Dead (24 h)
              </div>
              <div className="metric-value mono">
                <Link to={`/app/${id}/deliveries?status=dead`}>{overview.dead}</Link>
              </div>
            </div>
          </div>
        ))
      )}
    </AppLayout>
  );
}

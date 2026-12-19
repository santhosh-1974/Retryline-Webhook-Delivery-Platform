import { useEffect, useState } from 'react';
import { ApiClientError, apiRequest, type AppDto } from '../api.js';

export function useAppDetails(appId: string | undefined) {
  const [app, setApp] = useState<AppDto | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!appId) return;
    let cancelled = false;

    void apiRequest<AppDto>(`/apps/${appId}`)
      .then((res) => {
        if (cancelled) return;
        setApp(res);
        setNotFound(false);
        setError(null);
      })
      .catch((err) => {
        if (cancelled) return;
        if (err instanceof ApiClientError && err.status === 404) {
          setNotFound(true);
        } else {
          setError(err instanceof Error ? err.message : 'Failed to load application');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [appId]);

  return { app, setApp, notFound, loading, error };
}

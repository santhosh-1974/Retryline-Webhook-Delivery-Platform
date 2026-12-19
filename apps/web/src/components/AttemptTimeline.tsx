import { TimeText } from './TimeText.js';

export interface TimelineAttemptItem {
  id: string;
  attemptNumber: number;
  timestampIso: string;
  result: string | null;
  statusCode: number | null;
  errorCode: string | null;
  durationMs: number | null;
  waitLabel?: string;
  responseExcerpt?: string | null;
}

export function AttemptTimeline({ items }: { items: TimelineAttemptItem[] }) {
  if (items.length === 0) {
    return <p className="muted">No delivery attempts recorded yet.</p>;
  }

  return (
    <ol className="timeline">
      {items.map((item) => {
        const markerClass =
          item.result === 'success'
            ? 'timeline-marker timeline-marker-success'
            : item.result === 'failure'
              ? 'timeline-marker timeline-marker-failure'
              : 'timeline-marker';

        const statusLabel =
          item.statusCode !== null
            ? `HTTP ${item.statusCode}`
            : item.errorCode
              ? item.errorCode
              : 'In progress';

        return (
          <li key={item.id} className="timeline-item">
            <span className={markerClass} aria-hidden="true" />
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' }}>
              <strong>Attempt {item.attemptNumber}</strong>
              <span
                className={`status-text ${item.result ? `status-${item.result}` : 'status-unknown'}`}
              >
                {item.result ?? 'pending'}: {statusLabel}
              </span>
              {item.durationMs !== null && <span className="muted mono">{item.durationMs} ms</span>}
            </div>
            <div className="muted" style={{ fontSize: '14px', marginTop: '4px' }}>
              <TimeText iso={item.timestampIso} />
              {item.waitLabel ? ` (${item.waitLabel})` : ''}
            </div>
            {item.responseExcerpt && (
              <pre style={{ marginTop: '8px' }}>
                <code>{item.responseExcerpt}</code>
              </pre>
            )}
          </li>
        );
      })}
    </ol>
  );
}

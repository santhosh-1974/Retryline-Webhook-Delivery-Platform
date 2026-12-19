import { useState } from 'react';

export function TimeText({ iso }: { iso: string | null | undefined }) {
  const [showUtc, setShowUtc] = useState(false);

  if (!iso) {
    return <span className="muted">None</span>;
  }

  const date = new Date(iso);
  const localLabel = date.toLocaleString();
  const utcLabel = date.toISOString();

  return (
    <button
      type="button"
      onClick={() => setShowUtc((v) => !v)}
      title={`UTC: ${utcLabel}`}
      style={{
        background: 'none',
        border: 0,
        padding: 0,
        color: 'inherit',
        textAlign: 'left',
        font: 'inherit',
      }}
    >
      <time dateTime={utcLabel}>{showUtc ? utcLabel : localLabel}</time>
    </button>
  );
}

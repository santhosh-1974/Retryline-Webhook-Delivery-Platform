import { Link } from 'react-router-dom';
import { AttemptTimeline, type TimelineAttemptItem } from '../components/AttemptTimeline.js';
import { PublicLayout } from '../components/Layout.js';
import {
  APP_NAME,
  CONTACT_EMAIL,
  GOVERNING_LAW,
  HOSTING_REGION,
  LOG_RETENTION_DAYS,
  OPERATOR_NAME,
} from '../config.js';

const EXAMPLE_TIMELINE: TimelineAttemptItem[] = [
  {
    id: 'ex-1',
    attemptNumber: 1,
    timestampIso: '2026-12-01T10:00:00.000Z',
    result: 'failure',
    statusCode: 503,
    errorCode: null,
    durationMs: 184,
    waitLabel: 'next retry in 1 minute',
  },
  {
    id: 'ex-2',
    attemptNumber: 2,
    timestampIso: '2026-12-01T10:01:02.000Z',
    result: 'failure',
    statusCode: 503,
    errorCode: null,
    durationMs: 142,
    waitLabel: 'next retry in 5 minutes',
  },
  {
    id: 'ex-3',
    attemptNumber: 3,
    timestampIso: '2026-12-01T10:06:15.000Z',
    result: 'success',
    statusCode: 200,
    errorCode: null,
    durationMs: 63,
  },
];

const LANDING_CURL = `curl -X POST https://your-host/v1/events \\
  -H "Authorization: Bearer whk_..." \\
  -H "Idempotency-Key: order-101" \\
  -H "Content-Type: application/json" \\
  -d '{"type":"order.paid","data":{"orderId":"101"},"orderingKey":"order-101"}'`;

const NODE_VERIFY_CODE = `import crypto from 'node:crypto';

export function verifyWebhook(headers, rawBody, secret) {
  const id = headers['webhook-id'];
  const ts = headers['webhook-timestamp'];
  const sigHeader = headers['webhook-signature'];
  if (!id || !ts || !sigHeader) return false;

  const ageSeconds = Math.abs(Math.floor(Date.now() / 1000) - Number(ts));
  if (!Number.isFinite(ageSeconds) || ageSeconds > 300) return false;

  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  const expected =
    'v1,' +
    crypto
      .createHmac('sha256', key)
      .update(\`\${id}.\${ts}.\${rawBody}\`, 'utf8')
      .digest('base64');

  const expectedBuf = Buffer.from(expected, 'utf8');
  return sigHeader
    .trim()
    .split(/\\s+/)
    .some((token) => {
      const actualBuf = Buffer.from(token, 'utf8');
      return (
        actualBuf.length === expectedBuf.length &&
        crypto.timingSafeEqual(actualBuf, expectedBuf)
      );
    });
}`;

export function LandingPage() {
  return (
    <PublicLayout>
      <section className="hero-grid">
        <div>
          <h1 className="hero-title">
            Webhooks that retry when your customer&apos;s server is down
          </h1>
          <p>
            Send one API request. {APP_NAME} signs it, delivers it, retries failures and records
            every attempt.
          </p>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px', marginTop: '24px' }}>
            <Link to="/signup" className="btn btn-primary">
              Create account
            </Link>
            <Link to="/docs" className="btn">
              Read the docs
            </Link>
          </div>
        </div>

        <aside className="panel" aria-label="Example delivery attempt timeline">
          <div style={{ fontSize: '14px', fontWeight: 600, marginBottom: '12px' }}>Example</div>
          <AttemptTimeline items={EXAMPLE_TIMELINE} />
        </aside>
      </section>

      <section aria-label="Quickstart request">
        <pre>
          <code>{LANDING_CURL}</code>
        </pre>
      </section>

      <section className="sections-grid">
        <div className="card">
          <h2 style={{ fontSize: '20px', marginTop: 0 }}>Retries</h2>
          <p style={{ marginBottom: 0 }}>
            Failed deliveries retry up to 8 attempts over 7 days (1 m, 5 m, 30 m, 2 h, 5 h, 10 h, 24
            h with jitter) and enter dead state if they still fail.
          </p>
        </div>
        <div className="card">
          <h2 style={{ fontSize: '20px', marginTop: 0 }}>Signatures</h2>
          <p style={{ marginBottom: 0 }}>
            Every request carries <code className="mono">webhook-id</code>,{' '}
            <code className="mono">webhook-timestamp</code>, and HMAC-SHA256{' '}
            <code className="mono">webhook-signature</code> headers, with 24 hour overlap during
            secret rotation.
          </p>
        </div>
        <div className="card">
          <h2 style={{ fontSize: '20px', marginTop: 0 }}>Delivery log</h2>
          <p style={{ marginBottom: 0 }}>
            Inspect every attempt&apos;s timestamp, HTTP status code, duration, and truncated
            response body, then replay or skip dead deliveries.
          </p>
        </div>
      </section>

      <section className="panel">
        <h2 style={{ fontSize: '20px', marginTop: 0 }}>Limits and guarantees</h2>
        <p style={{ marginBottom: 0 }}>
          Delivery is at least once; receivers should deduplicate by{' '}
          <code className="mono">webhook-id</code>. Events and delivery records are retained for 30
          days. {APP_NAME} is a student project with no uptime guarantee.
        </p>
      </section>
    </PublicLayout>
  );
}

export function DocsPage() {
  return (
    <PublicLayout>
      <h1>{APP_NAME} documentation</h1>

      <h2>Quickstart</h2>
      <ol>
        <li>Create an application in the dashboard.</li>
        <li>Add a public HTTPS endpoint and copy its signing secret once.</li>
        <li>
          Create an API key and send an event to <code className="mono">POST /v1/events</code>.
        </li>
      </ol>

      <h2>Request format</h2>
      <p>
        Authenticate with <code className="mono">Authorization: Bearer &lt;api_key&gt;</code> and
        include <code className="mono">Idempotency-Key</code> (1 to 255 characters).{' '}
        <code className="mono">orderingKey</code> is optional. Maximum body size is 256 KB.
      </p>
      <pre>
        <code>{LANDING_CURL}</code>
      </pre>

      <h2>Outbound payload and headers</h2>
      <p>
        Outbound bodies use the exact stored JSON string:{' '}
        <code className="mono">
          {`{"id":"evt_...","type":"order.paid","createdAt":"...","data":{...}}`}
        </code>
      </p>
      <ul>
        <li>
          <code className="mono">webhook-id</code>: Event ID, identical across all retries.
        </li>
        <li>
          <code className="mono">webhook-timestamp</code>: Unix seconds of the attempt.
        </li>
        <li>
          <code className="mono">webhook-signature</code>:{' '}
          <code className="mono">v1,&lt;base64&gt;</code> HMAC-SHA256 of{' '}
          <code className="mono">id.timestamp.body</code> using the decoded 32 bytes of{' '}
          <code className="mono">whsec_...</code>. During secret rotation, two space-separated
          signatures are sent for 24 hours.
        </li>
      </ul>

      <h2>Signature verification (Node.js)</h2>
      <pre>
        <code>{NODE_VERIFY_CODE}</code>
      </pre>

      <h2>Retry schedule</h2>
      <p>
        Non-2xx responses (including 3xx redirects, which are not followed) and timeouts (10 s)
        retry up to 8 total attempts with delays of 1 m, 5 m, 30 m, 2 h, 5 h, 10 h, and 24 h plus up
        to 20% random jitter. HTTP 410 disables the endpoint and marks pending deliveries dead. HTTP
        429 honours <code className="mono">Retry-After</code> capped at 24 hours. Any unfinished
        delivery older than 7 days becomes <code className="mono">dead</code>.
      </p>

      <h2>Ordering and duplicates</h2>
      <p>
        Delivery is at least once: network timeouts or worker restarts after sending can cause
        duplicates. Deduplicate by <code className="mono">webhook-id</code>. When{' '}
        <code className="mono">orderingKey</code> is set, events for the same endpoint and key are
        sent sequentially; a <code className="mono">dead</code> delivery blocks later events on that
        key until replayed or skipped.
      </p>
    </PublicLayout>
  );
}

export function PrivacyPage() {
  return (
    <PublicLayout>
      <h1>Privacy Policy</h1>
      <p className="muted">
        Operated by {OPERATOR_NAME} for {APP_NAME}.
      </p>

      <h2>Data we collect</h2>
      <ul>
        <li>Account email address and argon2id password hash.</li>
        <li>IP addresses in HTTP server access logs for rate limiting and abuse prevention.</li>
        <li>Application names, endpoint URLs, event payloads, and truncated delivery responses.</li>
      </ul>

      <h2>Why we collect it</h2>
      <p>
        This data is used solely to authenticate your account, deliver signed webhooks to your
        configured endpoints, display delivery attempts, and prevent abuse.
      </p>

      <h2>Hosting, retention, and cookies</h2>
      <ul>
        <li>Hosted on {HOSTING_REGION}.</li>
        <li>
          Events, deliveries, and delivery attempts are retained for 30 days and then deleted
          automatically.
        </li>
        <li>Server access logs are retained for {LOG_RETENTION_DAYS} days.</li>
        <li>
          {APP_NAME} uses one strictly necessary <code className="mono">HttpOnly</code> session
          cookie (<code className="mono">retryline_session</code>) lasting 7 days. No tracking or
          advertising cookies are used.
        </li>
      </ul>

      <h2>Account deletion and contact</h2>
      <p>
        You can delete your account at any time from the Account page, which removes your user
        record, sessions, applications, endpoints, events, deliveries, and attempts. Contact{' '}
        <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a> for privacy questions.
      </p>
    </PublicLayout>
  );
}

export function TermsPage() {
  return (
    <PublicLayout>
      <h1>Terms and Conditions</h1>
      <p className="muted">
        Operated by {OPERATOR_NAME} for {APP_NAME}.
      </p>

      <h2>Acceptable use</h2>
      <p>
        You may not use {APP_NAME} to send spam, launch denial-of-service or SSRF attacks against
        third-party or private networks, or transmit regulated sensitive personal data in webhook
        payloads.
      </p>

      <h2>Rate limits and suspension</h2>
      <p>
        Ingestion is limited to 100 events per second per application, and login is limited to 5
        attempts per minute per IP address and email. Accounts or endpoints that abuse the service
        or violate these terms may be suspended or disabled.
      </p>

      <h2>No uptime guarantee and limitation of liability</h2>
      <p>
        {APP_NAME} is provided on an as-is basis as a student engineering project with no uptime
        guarantee or service level agreement. To the fullest extent permitted by law,{' '}
        {OPERATOR_NAME} is not liable for indirect, incidental, or consequential damages arising
        from missed, delayed, or duplicated webhook deliveries.
      </p>

      <h2>Governing law and contact</h2>
      <p>
        These terms are governed by the laws of {GOVERNING_LAW}. Contact{' '}
        <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a> with questions.
      </p>
    </PublicLayout>
  );
}

export function NotFoundPage() {
  return (
    <PublicLayout>
      <h1>Page not found</h1>
      <p>The page or resource you requested does not exist or is not accessible.</p>
      <Link to="/" className="btn">
        Back to home
      </Link>
    </PublicLayout>
  );
}

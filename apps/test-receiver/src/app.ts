import express, { type Express } from 'express';

export interface RecordedWebhookRequest {
  path: string;
  headers: Record<string, string | string[] | undefined>;
  rawBody: string;
  body: unknown;
  receivedAt: string;
}

export interface ReceiverResponseControl {
  statusCode: number;
  delayMs: number;
  responseBody: string;
  headers: Record<string, string>;
}

/** Create an Express server simulating a customer webhook receiver for local dev and tests. */
export function createTestReceiverApp(): Express {
  const app = express();
  const requests: RecordedWebhookRequest[] = [];
  let control: ReceiverResponseControl = {
    statusCode: 200,
    delayMs: 0,
    responseBody: '{"received":true}',
    headers: { 'content-type': 'application/json' },
  };

  app.use(
    express.raw({
      type: '*/*',
      limit: '1mb',
    }),
  );

  app.get('/healthz', (_req, res) => {
    res.status(200).json({ status: 'ok', service: 'test-receiver' });
  });

  app.get('/_requests', (_req, res) => {
    res.status(200).json({ requests });
  });

  app.post('/_reset', (_req, res) => {
    requests.length = 0;
    control = {
      statusCode: 200,
      delayMs: 0,
      responseBody: '{"received":true}',
      headers: { 'content-type': 'application/json' },
    };
    res.status(200).json({ ok: true });
  });

  app.post('/_control', (req, res) => {
    const raw = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '{}';
    const next = JSON.parse(raw) as Partial<ReceiverResponseControl>;
    control = {
      statusCode: next.statusCode ?? control.statusCode,
      delayMs: next.delayMs ?? control.delayMs,
      responseBody: next.responseBody ?? control.responseBody,
      headers: next.headers ?? control.headers,
    };
    res.status(200).json(control);
  });

  const handleWebhook: express.RequestHandler = async (req, res) => {
    const rawBody = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '';
    let parsed: unknown;
    try {
      parsed = rawBody ? JSON.parse(rawBody) : null;
    } catch {
      parsed = rawBody;
    }

    requests.push({
      path: req.path,
      headers: req.headers,
      rawBody,
      body: parsed,
      receivedAt: new Date().toISOString(),
    });

    if (control.delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, control.delayMs));
    }

    for (const [k, v] of Object.entries(control.headers)) {
      res.setHeader(k, v);
    }
    res.status(control.statusCode).send(control.responseBody);
  };

  app.post('/webhook', handleWebhook);
  app.post('/webhook/:channel', handleWebhook);

  return app;
}

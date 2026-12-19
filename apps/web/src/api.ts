export interface ApiErrorResponse {
  error: {
    code: string;
    message: string;
  };
}

export class ApiClientError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ApiClientError';
  }
}

export async function apiRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has('content-type')) {
    headers.set('content-type', 'application/json');
  }

  const response = await fetch(`/api${path}`, {
    ...init,
    headers,
    credentials: 'same-origin',
  });

  if (response.status === 401 && !path.startsWith('/auth/')) {
    const current = `${window.location.pathname}${window.location.search}`;
    if (window.location.pathname !== '/login' && window.location.pathname !== '/signup') {
      window.location.assign(`/login?next=${encodeURIComponent(current)}`);
    }
  }

  const data = (await response.json().catch(() => null)) as T | ApiErrorResponse | null;
  if (!response.ok) {
    const errBody = data as ApiErrorResponse | null;
    throw new ApiClientError(
      response.status,
      errBody?.error?.code ?? 'request_failed',
      errBody?.error?.message ?? `Request failed with status ${response.status}`,
    );
  }

  return data as T;
}

export interface UserDto {
  id: string;
  email: string;
  createdAt: string;
}

export interface AppDto {
  id: string;
  name: string;
  createdAt: string;
}

export interface OverviewDto {
  accepted: number;
  succeeded: number;
  retrying: number;
  dead: number;
  hasEvents: boolean;
  hasEndpoints: boolean;
  hasApiKeys: boolean;
}

export interface ApiKeyDto {
  id: string;
  name: string;
  prefix: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
  rawKey?: string;
}

export interface EndpointDto {
  id: string;
  url: string;
  eventTypes: string[];
  status: 'active' | 'paused' | 'disabled';
  disabledReason: string | null;
  breakerState: 'closed' | 'open' | 'half_open';
  consecutiveFailures?: number;
  openUntil: string | null;
  currentLimit?: number;
  previousSecretExpiresAt?: string | null;
  createdAt: string;
  lastResult?: {
    result: string;
    statusCode: number | null;
    finishedAt: string;
  } | null;
  secret?: string;
}

export interface EventSummaryDto {
  id: string;
  type: string;
  orderingKey: string | null;
  createdAt: string;
}

export interface DeliverySummaryDto {
  id: string;
  eventId: string;
  eventType: string;
  endpointId: string;
  endpointUrl: string;
  orderingKey: string | null;
  seq: string | null;
  status: string;
  attemptCount: number;
  nextAttemptAt: string;
  createdAt: string;
  completedAt: string | null;
}

export interface DeliveryAttemptDto {
  id: string;
  attemptNumber: number;
  startedAt: string;
  finishedAt: string | null;
  result: string | null;
  statusCode: number | null;
  errorCode: string | null;
  responseExcerpt: string | null;
  durationMs: number | null;
}

export interface DeliveryDetailDto {
  id: string;
  status: string;
  attemptCount: number;
  orderingKey: string | null;
  seq: string | null;
  blockingLaterCount: number;
  nextAttemptAt: string;
  expiresAt: string;
  createdAt: string;
  completedAt: string | null;
  event: {
    id: string;
    type: string;
    payloadText: string;
    createdAt: string;
  };
  endpoint: {
    id: string;
    url: string;
    status: string;
    disabledReason: string | null;
  };
  attempts: DeliveryAttemptDto[];
}

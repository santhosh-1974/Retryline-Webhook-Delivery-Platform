import { Redis } from 'ioredis';

export interface RateLimitDecision {
  allowed: boolean;
  retryAfterSeconds: number;
}

export interface IngestionRateLimiter {
  checkIngestionLimit(applicationId: string): Promise<RateLimitDecision>;
}

export interface LoginRateLimiter {
  checkLoginLimit(ip: string, email: string): Promise<RateLimitDecision>;
}

const INCR_WITH_EXPIRE_LUA = `
local current = redis.call("INCR", KEYS[1])
if current == 1 then
  redis.call("EXPIRE", KEYS[1], tonumber(ARGV[1]))
end
local ttl = redis.call("TTL", KEYS[1])
return { current, ttl }
`;

/** Create a Redis client from `REDIS_URL`. */
export function createRedisClient(redisUrl: string): Redis {
  return new Redis(redisUrl, {
    maxRetriesPerRequest: 2,
    enableReadyCheck: true,
  });
}

/** Redis-backed rate limiter for ingestion (100/s per app) and login (5/min per IP & email). */
export class RedisRateLimiter implements IngestionRateLimiter, LoginRateLimiter {
  constructor(private readonly redis: Redis) {}

  private async incrementWindow(
    key: string,
    windowSeconds: number,
    limit: number,
  ): Promise<RateLimitDecision> {
    const result = (await this.redis.eval(INCR_WITH_EXPIRE_LUA, 1, key, String(windowSeconds))) as [
      number,
      number,
    ];
    const count = Number(result[0]);
    const ttl = Math.max(Number(result[1]), 1);
    return {
      allowed: count <= limit,
      retryAfterSeconds: count <= limit ? 0 : ttl,
    };
  }

  async checkIngestionLimit(
    applicationId: string,
    limitPerSecond = 100,
  ): Promise<RateLimitDecision> {
    const secondBucket = Math.floor(Date.now() / 1000);
    return this.incrementWindow(`rl:ingest:${applicationId}:${secondBucket}`, 2, limitPerSecond);
  }

  async checkLoginLimit(ip: string, email: string, limitPerMinute = 5): Promise<RateLimitDecision> {
    const normalizedEmail = email.trim().toLowerCase();
    const minuteBucket = Math.floor(Date.now() / 60_000);
    const [ipDecision, emailDecision] = await Promise.all([
      this.incrementWindow(`rl:login:ip:${ip}:${minuteBucket}`, 65, limitPerMinute),
      this.incrementWindow(`rl:login:email:${normalizedEmail}:${minuteBucket}`, 65, limitPerMinute),
    ]);

    if (!ipDecision.allowed || !emailDecision.allowed) {
      return {
        allowed: false,
        retryAfterSeconds: Math.max(ipDecision.retryAfterSeconds, emailDecision.retryAfterSeconds),
      };
    }
    return { allowed: true, retryAfterSeconds: 0 };
  }
}

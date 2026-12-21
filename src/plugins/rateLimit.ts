import { FastifyPluginAsync, FastifyRequest, FastifyReply } from 'fastify';
import fp from 'fastify-plugin';
import { randomUUID } from 'crypto';
import { isIPv6 } from 'net';
import type Redis from 'ioredis';
import { createRedisClient, isRedisConfigured } from '../core/redis';
import { ErrorResponse } from '../core/errors';
import { requestPath } from '../core/requestPath';
import type { RateLimitPathConfig, RateLimitResult } from '../types';

/** Reconnect backoff cap. Reconnects never stop: a long Redis outage must not leave the
 *  limiter on per-process memory until the next restart. */
const REDIS_MAX_TIMEOUT = 1000 * 10;

/**
 * Bucket used by every path that matches no entry in `config/rate-limit.json`.
 * One bucket per IP — NOT one per path — so a client cannot multiply its budget
 * by spreading requests across endpoints.
 */
const DEFAULT_SCOPE = '*';

/**
 * The key of the rule for 401 answers in `config/rate-limit.json` — no path: it counts failed Basic
 * authentication and every other request answered 401, whatever its path, on top of the path's
 * own limit. A path with a failures-only rule of its own (`/auth/login`) keeps to that one.
 */
export const UNAUTHORIZED_RULE = '401';
const UNAUTHORIZED_DEFAULT: RateLimitPathConfig = { maxRequests: 100, windowMs: 15 * 60 * 1000 };

/** Marks a request the 401 rule has dealt with. */
const COUNTED = Symbol('rapidd.rateLimitUnauthorized');

/** Per-request refund ticket, consumed by the onResponse hook. */
const REFUND = Symbol('rapidd.rateLimitRefund');

interface RefundTicket {
    key: string;
    token: string;
    store: 'redis' | 'memory';
}

interface RateLimiterOptions {
    windowMs?: number;
    maxRequests?: number;
    /** Inject path configs directly instead of reading `config/rate-limit.json` (tests). */
    rateLimits?: Record<string, RateLimitPathConfig>;
}

/**
 * What a client is counted by: its IPv4 address, or its IPv6 /64 network. One IPv6 connection
 * gets a /64 — 2^64 addresses — so a limit per address would be none at all.
 */
export function clientKey(ip: string): string {
    const address = ip.split('%')[0];
    // An IPv4 address (also in IPv6 notation, ::ffff:1.2.3.4) is one client
    if (!isIPv6(address) || address.includes('.')) return ip;
    const [head, tail] = address.split('::');
    const groups = head ? head.split(':') : [];
    if (tail !== undefined) {
        const rest = tail ? tail.split(':') : [];
        groups.push(...Array(8 - groups.length - rest.length).fill('0'), ...rest);
    }
    return `${groups.slice(0, 4).map((group) => parseInt(group, 16).toString(16)).join(':')}::/64`;
}

class RateLimiter {
    private useRedis: boolean;
    private defaultWindowMs: number;
    private defaultMaxRequests: number;
    private rateLimits: Record<string, RateLimitPathConfig>;
    private scopeKeys: string[];
    private redis: Redis | null = null;
    private requests: Map<string, { count: number; resetTime: number }> | null = null;
    private lastCleanup = 0;

    constructor(options: RateLimiterOptions = {}) {
        this.useRedis = isRedisConfigured();
        this.defaultWindowMs = options.windowMs ?? (Number(process.env.RATE_LIMIT_WINDOW_MS) || 15 * 60 * 1000);
        this.defaultMaxRequests = options.maxRequests ?? (Number(process.env.RATE_LIMIT_MAX_REQUESTS) || 100);

        if (options.rateLimits) {
            this.rateLimits = options.rateLimits;
        } else {
            try {
                const path = require('path');
                this.rateLimits = require(path.join(process.cwd(), 'config', 'rate-limit.json'));
            } catch {
                this.rateLimits = {};
            }
        }

        // Longest first, so /api/v1/upload wins over /api for /api/v1/upload.
        this.scopeKeys = Object.keys(this.rateLimits).filter((key) => key !== UNAUTHORIZED_RULE).sort((a, b) => b.length - a.length);

        // Always present: Redis may be configured but not yet ready, and requests
        // arriving in that window are served from memory.
        this.ensureMemoryStore();

        if (this.useRedis) {
            this.redis = createRedisClient({
                db: Number(process.env.REDIS_DB_RATE_LIMIT || 0),
                lazyConnect: true,
                connectTimeout: 1000,
                retryStrategy: (times: number) => Math.min(times * 1000, REDIS_MAX_TIMEOUT),
                maxRetriesPerRequest: 3,
            });

            // Back to Redis as soon as it is usable again (also after an outage)
            this.redis.on('ready', () => {
                this.useRedis = true;
            });

            this.redis.connect().catch(() => {
                this.fallbackToMemory();
            });

            this.redis.on('error', () => {
                this.fallbackToMemory();
            });
        } else {
            this.fallbackToMemory();
        }
    }

    /**
     * Resolve a request path to the config that governs it and the bucket ("scope")
     * its requests are counted against.
     *
     * Matching is longest-prefix: a config key covers itself and everything beneath it,
     * so `/api` governs `/api/v1/users`. Counting is keyed on the matched key rather than
     * the request path, which makes a config entry an aggregate cap over its whole subtree —
     * otherwise a client could spend the limit once per endpoint. Paths matching nothing
     * share DEFAULT_SCOPE for the same reason.
     *
     * The `key + '/'` guard keeps `/api` from swallowing a sibling like `/apidocs`.
     */
    private resolveScope(reqPath: string): { config: RateLimitPathConfig; scope: string } {
        for (const key of this.scopeKeys) {
            const prefix = key.endsWith('/') ? key : `${key}/`;
            if (reqPath === key || reqPath.startsWith(prefix)) {
                return { config: this.rateLimits[key], scope: key };
            }
        }
        return {
            config: {
                maxRequests: this.defaultMaxRequests,
                windowMs: this.defaultWindowMs,
                ignoreSuccessfulRequests: false,
            },
            scope: DEFAULT_SCOPE,
        };
    }

    private fallbackToMemory(): void {
        this.useRedis = false;
        this.ensureMemoryStore();
    }

    /**
     * The memory store must exist even while Redis is the intended backend: between
     * `connect()` and `ready` — and on every blip after — `isRedisAvailable()` is false
     * and requests are served from memory. Leaving it null until an error fired meant
     * every request during a perfectly normal Redis connect window hit a TypeError.
     */
    private ensureMemoryStore(): Map<string, { count: number; resetTime: number }> {
        if (!this.requests) this.requests = new Map();
        return this.requests;
    }

    private isRedisAvailable(): boolean {
        return this.useRedis && this.redis !== null && this.redis.status === 'ready';
    }

    private setRateLimitHeaders(reply: FastifyReply, max: number, count: number, reset: number): void {
        reply.header('X-RateLimit-Limit', max);
        reply.header('X-RateLimit-Remaining', Math.max(0, max - count));
        // Epoch *seconds*, per the convention every other rate-limit implementation follows.
        // This previously emitted milliseconds, which a client doing the conventional
        // `new Date(reset * 1000)` would read as a date ~56,000 years out.
        reply.header('X-RateLimit-Reset', Math.ceil(reset / 1000));
    }

    async checkLimit(request: FastifyRequest, reply: FastifyReply): Promise<void> {
        const reqPath = requestPath(request.url);
        const { config: pathConfig, scope } = this.resolveScope(reqPath);
        const key = `${clientKey(request.ip)} - ${scope}`;

        // ?? not ||: a configured 0 means "allow nothing", not "use the default".
        const windowMs = pathConfig.windowMs ?? this.defaultWindowMs;
        const maxRequests = pathConfig.maxRequests ?? this.defaultMaxRequests;

        const { result, store } = await this.consume(key, windowMs, maxRequests);

        this.setRateLimitHeaders(reply, maxRequests, result.count, result.resetTime);
        if (!result.allowed) this.refuse(reply, result);

        // Every request is counted up front — that's what bounds a burst of in-flight
        // requests. Under ignoreSuccessfulRequests the successful ones are handed back
        // in onResponse, once a status code exists to judge them by.
        if (pathConfig.ignoreSuccessfulRequests && result.token) {
            (request as any)[REFUND] = { key, token: result.token, store } satisfies RefundTicket;
        }
    }

    /** Count one request against a budget — or, with `peek`, only look whether one is left. */
    private async consume(key: string, windowMs: number, maxRequests: number, peek = false): Promise<{ result: RateLimitResult; store: 'redis' | 'memory' }> {
        if (this.isRedisAvailable()) {
            try {
                return { result: await this.checkRateLimitRedis(key, windowMs, maxRequests, peek), store: 'redis' };
            } catch {
                // A Redis blip (failover, MISCONF, partition) rejects in-flight EVALs even
                // though status was 'ready' when we checked. Serving the request from memory
                // degrades the limit to per-process; letting the rejection escape would 500
                // an otherwise fine request.
                this.fallbackToMemory();
            }
        }
        return { result: this.checkRateLimitMemory(key, windowMs, maxRequests, Date.now(), peek), store: 'memory' };
    }

    private refuse(reply: FastifyReply, result: RateLimitResult): never {
        // Tells the client how long to back off. Delta-seconds (RFC 9110) rather than a
        // date, so it can't be misread across a clock difference. At least 1: a 0 would
        // invite an immediate retry that is certain to be rejected again.
        reply.header('Retry-After', Math.max(1, Math.ceil(result.retryAfterMs / 1000)));
        throw new ErrorResponse(429, 'rate_limit_exceeded');
    }

    /** The budget of a client's 401 answers — null where the path counts its failures itself. */
    private unauthorizedBudget(request: FastifyRequest): { key: string; windowMs: number; maxRequests: number } | null {
        const path = requestPath(request.url);
        const { config, scope } = this.resolveScope(path);
        if (scope === path && config.ignoreSuccessfulRequests) return null;
        const rule = this.rateLimits[UNAUTHORIZED_RULE];
        return {
            key: `${clientKey(request.ip)} - ${UNAUTHORIZED_RULE}`,
            windowMs: rule?.windowMs ?? UNAUTHORIZED_DEFAULT.windowMs,
            maxRequests: rule?.maxRequests ?? UNAUTHORIZED_DEFAULT.maxRequests,
        };
    }

    /** 429 once the client has used up its 401 answers — asked before (and after) a password is checked. */
    async checkUnauthorized(request: FastifyRequest, reply: FastifyReply): Promise<void> {
        const budget = this.unauthorizedBudget(request);
        if (!budget) return;
        const { result } = await this.consume(budget.key, budget.windowMs, budget.maxRequests, true);
        if (result.allowed) return;
        this.skipUnauthorized(request);
        this.setRateLimitHeaders(reply, budget.maxRequests, result.count, result.resetTime);
        this.refuse(reply, result);
    }

    /** Count a 401 — once per request; 429 when the budget is used up. */
    async countUnauthorized(request: FastifyRequest, reply: FastifyReply): Promise<void> {
        if ((request as any)[COUNTED]) return;
        this.skipUnauthorized(request);
        const budget = this.unauthorizedBudget(request);
        if (!budget) return;
        const { result } = await this.consume(budget.key, budget.windowMs, budget.maxRequests);
        if (result.allowed) return;
        this.setRateLimitHeaders(reply, budget.maxRequests, result.count, result.resetTime);
        this.refuse(reply, result);
    }

    /** This request's 401, if it gets one, says nothing about the client (the directory is down). */
    skipUnauthorized(request: FastifyRequest): void {
        (request as any)[COUNTED] = true;
    }

    /**
     * Give back the budget a successful request consumed, for paths configured with
     * `ignoreSuccessfulRequests` — leaving only failures counted, which is what makes a
     * login limit measure brute-force attempts rather than legitimate sign-ins.
     *
     * Best-effort by design: a refund that fails must never turn a served response into
     * an error, and worst case the client is charged for a request it should not have been.
     */
    async refundIfSuccessful(request: FastifyRequest, reply: FastifyReply): Promise<void> {
        const ticket = (request as any)[REFUND] as RefundTicket | undefined;
        if (!ticket) return;
        delete (request as any)[REFUND];

        if (reply.statusCode >= 400) return; // a failure — it keeps its charge

        try {
            if (ticket.store === 'redis') {
                if (this.isRedisAvailable()) {
                    await this.redis!.zrem(`rate_limit:${ticket.key}`, ticket.token);
                }
                return;
            }
            const entry = this.requests?.get(ticket.key);
            // Window stamp must still match: if it rolled over, this request's charge is
            // already gone and decrementing would steal from the new window.
            if (entry && String(entry.resetTime) === ticket.token && entry.count > 0) {
                entry.count--;
            }
        } catch {
            /* never fail a response over a refund */
        }
    }

    private async checkRateLimitRedis(
        key: string, windowMs: number, maxRequests: number, peek = false
    ): Promise<RateLimitResult> {
        const redisKey = `rate_limit:${key}`;
        // Member uniqueness comes from the caller, not a Redis counter. The previous
        // INCR-based scheme created a sibling `<key>:seq` that nothing ever expired, so
        // every (ip, scope) ever seen leaked a permanent key. A UUID is unique across
        // processes too, which an INCR per instance would not have been, and it gives
        // the refund path an exact member to ZREM.
        const member = randomUUID();

        const luaScript = `
            local key = KEYS[1]
            local max_requests = tonumber(ARGV[1])
            local window_ms = tonumber(ARGV[2])
            local member = ARGV[3]
            local peek = ARGV[4] == '1'
            -- The window is measured by Redis's clock, not the caller's. Scores set from
            -- each app instance's local clock made the limit depend on those clocks agreeing:
            -- an instance drifting by a full window would have its entries treated as expired
            -- by every other instance, and its traffic would stop counting at all.
            local t = redis.call('TIME')
            local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
            local window_start = now - window_ms
            redis.call('ZREMRANGEBYSCORE', key, 0, window_start)
            local current_count = redis.call('ZCARD', key)
            if current_count >= max_requests then
                local reset_time = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
                local oldest_time = tonumber(reset_time[2]) or now
                local reset_at = oldest_time + window_ms
                -- reset_at and the delta are both on Redis's clock; the caller must not
                -- derive the delta itself by subtracting its own local time.
                return {0, current_count, reset_at, reset_at - now}
            elseif peek then
                return {1, current_count, now + window_ms, window_ms}
            else
                redis.call('ZADD', key, now, member)
                redis.call('PEXPIRE', key, window_ms)
                return {1, current_count + 1, now + window_ms, window_ms}
            end
        `;

        const result = await this.redis!.eval(
            luaScript, 1, redisKey, maxRequests, windowMs, member, peek ? '1' : '0'
        ) as number[];
        return {
            allowed: result[0] === 1,
            count: result[1],
            resetTime: result[2],
            retryAfterMs: result[3],
            token: member,
        };
    }

    private checkRateLimitMemory(
        key: string, windowMs: number, maxRequests: number, now: number, peek = false
    ): RateLimitResult {
        // Sweep expired entries at most once per window — per-key expiry is handled
        // lazily below, so the full-map sweep is purely memory reclamation and must
        // not run on every request (it is O(active clients) per call)
        if (now - this.lastCleanup >= this.defaultWindowMs) {
            this.cleanup(now);
            this.lastCleanup = now;
        }
        // A configured 0 closes the path outright. Checked before the fresh-window paths
        // below, which would otherwise wave through the first request of every window
        // (Redis, which compares before inserting, already refuses it).
        if (maxRequests < 1) {
            return { allowed: false, count: 0, resetTime: now + windowMs, retryAfterMs: windowMs };
        }

        const requests = this.ensureMemoryStore();
        const userData = requests.get(key);

        if (peek && (!userData || now > userData.resetTime || userData.count < maxRequests)) {
            return { allowed: true, count: userData?.count ?? 0, resetTime: userData?.resetTime ?? now + windowMs, retryAfterMs: windowMs };
        }

        if (!userData) {
            const resetTime = now + windowMs;
            requests.set(key, { count: 1, resetTime });
            return { allowed: true, count: 1, resetTime, retryAfterMs: windowMs, token: String(resetTime) };
        }

        if (now > userData.resetTime) {
            userData.count = 1;
            userData.resetTime = now + windowMs;
            return {
                allowed: true, count: 1, resetTime: userData.resetTime,
                retryAfterMs: windowMs, token: String(userData.resetTime),
            };
        }

        if (userData.count >= maxRequests) {
            return {
                allowed: false, count: userData.count, resetTime: userData.resetTime,
                retryAfterMs: userData.resetTime - now,
            };
        }

        userData.count++;
        return {
            allowed: true, count: userData.count, resetTime: userData.resetTime,
            retryAfterMs: userData.resetTime - now, token: String(userData.resetTime),
        };
    }

    private cleanup(now: number): void {
        if (!this.requests) return;
        for (const [key, value] of this.requests.entries()) {
            if (now > value.resetTime) {
                this.requests.delete(key);
            }
        }
    }

    async close(): Promise<void> {
        const redis = this.redis;
        this.redis = null;
        this.useRedis = false;
        if (redis && redis.status !== 'end') {
            // quit() rejects on an already-closed connection — never fail a shutdown over it
            await redis.quit().catch(() => redis.disconnect());
        }
    }
}

let globalRateLimiter: RateLimiter | null = null;

/**
 * The rate limiter serving the most recently built app, for code outside a request
 * (scripts, jobs). Falls back to constructing one from `config/rate-limit.json` + env
 * if no app has been built in this process.
 */
function getRateLimiter(): RateLimiter {
    if (!globalRateLimiter) {
        globalRateLimiter = new RateLimiter();
    }
    return globalRateLimiter;
}

const rateLimiterPlugin: FastifyPluginAsync<RateLimiterOptions> = async (fastify, options) => {
    // One limiter per registration rather than a process-wide singleton: options passed to
    // register() are honoured (they used to be typed and then silently dropped), and each
    // app owns the instance it closes — sharing one meant closing app A left app B holding
    // a quit Redis connection, silently degrading it to per-process memory.
    const limiter = new RateLimiter(options);
    globalRateLimiter = limiter;

    // Routes can opt out: { config: { rateLimit: false } } (health probes, webhooks...)
    const applies = (request: FastifyRequest): boolean => process.env.NODE_ENV === 'production'
        && (request.routeOptions?.config as { rateLimit?: boolean } | undefined)?.rateLimit !== false;

    fastify.addHook('onRequest', async (request, reply) => {
        if (applies(request)) await limiter.checkLimit(request, reply);
    });

    // The rule for 401 answers. The auth plugin asks before it checks a password; everything
    // else that ends in a 401 is counted here, where the status is known.
    fastify.decorate('unauthorizedLimit', {
        check: async (request, reply) => { if (applies(request)) await limiter.checkUnauthorized(request, reply); },
        count: async (request, reply) => { if (applies(request)) await limiter.countUnauthorized(request, reply); },
        skip: (request) => limiter.skipUnauthorized(request),
    });
    fastify.addHook('onSend', async (request, reply, payload) => {
        if (reply.statusCode !== 401 || !applies(request)) return payload;
        try {
            await limiter.countUnauthorized(request, reply);
            return payload;
        } catch (error) {
            if (!(error instanceof ErrorResponse)) throw error;
            reply.code(429).type('application/json; charset=utf-8').removeHeader('Content-Length');
            return JSON.stringify(error.toJSON(request.language));
        }
    });

    // Refunds successful requests on paths configured with `ignoreSuccessfulRequests`.
    // Must be onResponse: the status code doesn't exist yet at onRequest time.
    fastify.addHook('onResponse', async (request, reply) => {
        if (process.env.NODE_ENV !== 'production') return;
        await limiter.refundIfSuccessful(request, reply);
    });

    fastify.addHook('onClose', async () => {
        await limiter.close();
        // Don't leave getRateLimiter() handing out an instance whose Redis is quit.
        if (globalRateLimiter === limiter) globalRateLimiter = null;
    });
};

/** The rule for 401 answers, for code that checks a password: throws 429 once it is used up */
export interface UnauthorizedLimit {
    /** Before a password is checked — and after, so parallel guesses don't learn which was right */
    check(request: FastifyRequest, reply: FastifyReply): Promise<void>;
    /** A wrong password — also on routes that answer without a user */
    count(request: FastifyRequest, reply: FastifyReply): Promise<void>;
    /** Don't count this request: whether the password is right could not be told */
    skip(request: FastifyRequest): void;
}

declare module 'fastify' {
    interface FastifyInstance {
        /** Not there while rate limiting is off (buildApp({ rateLimit: false }), RATE_LIMIT_ENABLED=false) */
        unauthorizedLimit?: UnauthorizedLimit;
    }
}

export default fp(rateLimiterPlugin, { name: 'rapidd-rate-limiter' });
export { RateLimiter, getRateLimiter };
export type { RateLimiterOptions };

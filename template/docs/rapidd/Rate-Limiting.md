# Rate Limiting

Limits protect your API from password guessing, runaway clients and overload. Sensible ones are already active in production, so there is nothing you have to do. This page is for when they don't fit: stricter for one path, looser for another, or off.

It counts in memory, or in Redis if you have several instances.

## How It Works

- Rate limits are enforced **per IP address + scope** (IPv6: per /64 network — one connection has 2^64 addresses). A scope is a matching entry in
  `config/rate-limit.json` (which governs that path and everything beneath it), or a single
  shared bucket for every path that matches no entry — see [How paths match](#how-paths-match)
- Redis uses a sliding window; the in-memory fallback uses a fixed window
- Redis provides distributed rate limiting across multiple instances
- Automatically falls back to in-memory when Redis is unavailable
- Rate limiting is **only active in production** (`NODE_ENV=production`)

## Configuration

The [setup wizard](Setup.md) edits both parts (*Rate limits*): the default limit and the rules per
path — with suggestions from your routes, *Protect sign-in* (10 failed sign-ins per 15 minutes),
and a check which rule applies to a path.

### Environment Variables

```env
# Enable/disable rate limiting (default: true)
RATE_LIMIT_ENABLED=true

# Default window: 15 minutes (in milliseconds)
RATE_LIMIT_WINDOW_MS=900000

# Default max requests per window
RATE_LIMIT_MAX_REQUESTS=100

# Redis (optional — falls back to memory if not set)
REDIS_HOST=localhost
REDIS_PORT=6379
REDIS_PASSWORD=
REDIS_DB_RATE_LIMIT=0
```

### Disable Rate Limiting

```env
RATE_LIMIT_ENABLED=false
```

Or programmatically:

```typescript
const app = await buildApp({ rateLimit: false });
```

## Per-Path Configuration

Create `config/rate-limit.json` to set limits per path:

```json
{
    "/auth/login": {
        "maxRequests": 10,
        "windowMs": 300000
    },
    "/auth/refresh": {
        "maxRequests": 20,
        "windowMs": 60000
    },
    "/api/v1/search": {
        "maxRequests": 50,
        "windowMs": 60000
    },
    "/api/v1/upload": {
        "maxRequests": 5,
        "windowMs": 3600000
    }
}
```

### Path Config Fields

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `maxRequests` | number | `RATE_LIMIT_MAX_REQUESTS` | Max requests in the window |
| `windowMs` | number | `RATE_LIMIT_WINDOW_MS` | Window duration in milliseconds |
| `ignoreSuccessfulRequests` | boolean | `false` | Count only failed responses (status >= 400) |

### How paths match

Matching is **longest-prefix**. An entry governs its own path and everything beneath it, and the
most specific entry wins:

| Request | Matched entry | Limit applied |
|---------|---------------|---------------|
| `/api/v1/users` | `/api` | 1000 / 60s |
| `/api/v1/upload/avatar.png` | `/api/v1/upload` | 5 / hour (more specific than `/api`) |
| `/apidocs` | *(none)* | default — `/api` does not swallow a sibling path |
| `/healthz` | *(none)* | default |

**A limit is a budget for the whole subtree, not for each endpoint.** Requests are counted against
the *matched entry*, so `/api: 1000` means 1000 requests per minute across all of `/api/**`
combined — not 1000 per endpoint. Likewise, every path matching no entry shares **one** default
bucket per IP. This is deliberate: if each endpoint had its own budget, a client could multiply its
allowance simply by spreading requests across endpoints.

### Only counting failures

`ignoreSuccessfulRequests: true` charges a request up front, then refunds it once the response
turns out to be successful (status < 400). Only failures end up consuming budget.

This is what you want on a login route: it caps brute-force attempts without ever locking out a
user who is signing in successfully.

```json
{
    "/auth/login": {
        "maxRequests": 10,
        "windowMs": 900000,
        "ignoreSuccessfulRequests": true
    }
}
```

Use it deliberately, though — on a broad entry like `/api` it means **successful traffic is never
limited at all**, and only errors count toward the cap.

> The `X-RateLimit-Remaining` header is computed before the handler runs, so on a path using this
> flag it reflects the pre-refund count and may under-report what's actually left.

### Failed authentication — the `401` rule

Requests answered `401` have a rule of their own, on top of their path's limit: failed Basic
authentication on any route, and missing, invalid or expired tokens. The key is the status, not a path:

```json
{
    "401": {
        "maxRequests": 100,
        "windowMs": 900000
    }
}
```

100 per 15 minutes and client is also the default without the entry. Once a client has used it up:

- **Basic credentials are refused with `429` before the password is checked** — on every route,
  also those that answer without a user. Guesses sent in parallel don't learn which one was right.
- Requests that would be answered `401` are answered `429`, with `Retry-After`.
- Requests with a valid token or cookie are served as before.

A path with a failures-only rule of its own — `/auth/login` as shipped — keeps to that rule; its
401s don't count here. Without one, `/auth/login` comes under this rule. When the directory behind a
Basic login (LDAP, WebDAV) is unreachable, the attempt isn't counted. Users behind one address share
this budget as they share every other — raise it where many of them call the API without a session.

In a route of your own that checks a password, `fastify.unauthorizedLimit?.check(request, reply)`
before the check does the same.

## Response Headers

Every response includes rate limit headers:

```
X-RateLimit-Limit: 100
X-RateLimit-Remaining: 95
X-RateLimit-Reset: 1700001234
```

| Header | Description |
|--------|-------------|
| `X-RateLimit-Limit` | Maximum requests allowed in the window |
| `X-RateLimit-Remaining` | Requests remaining in the current window |
| `X-RateLimit-Reset` | Unix timestamp in **seconds** when the window resets |

> **Changed in 2.3.2:** `X-RateLimit-Reset` is now Unix **seconds**. It previously emitted
> milliseconds, which a client following the usual convention (`new Date(reset * 1000)`) would
> read as a date tens of thousands of years out. If you parse this header, drop any `/ 1000`.

## Rate Limit Exceeded

When a client exceeds the limit:

- **Status:** `429 Too Many Requests`
- **Body:** `{ "status_code": 429, "message": "Rate limit exceeded", "key": "rate_limit_exceeded" }`
- The message is translated based on the request's `Accept-Language` header; `key` is the stable machine-readable identifier
- **`Retry-After:`** seconds to wait before retrying (added in 2.3.2), e.g. `Retry-After: 42`

`Retry-After` is delta-seconds rather than a date, so it can't be misread across a clock
difference between your server and the client. When Redis is the backing store the value is
measured by Redis's clock, so it stays correct even if an app instance's clock has drifted.

## Redis Implementation

When Redis is available, rate limiting uses a Lua script for atomic operations:

1. Remove expired entries from a sorted set (`ZREMRANGEBYSCORE`)
2. Count current entries (`ZCARD`)
3. If under limit, add a new entry (`ZADD`) scored by Redis's clock, whose member is a caller-supplied UUID
4. Refresh the TTL on the key (`PEXPIRE`)

This is atomic and race-condition-free, making it safe for distributed deployments. The member is
generated by the caller rather than a Redis counter, so it stays unique across instances and gives
`ignoreSuccessfulRequests` a specific entry to `ZREM` when refunding.

The window is measured by **Redis's** clock (`TIME`), not by each app server's. Instances therefore
don't need their clocks synchronised with one another for the limit to hold — a drifting instance
can neither leak traffic past the limit nor have its own requests discounted.

### Redis Key Format

```
rate_limit:{ip} - {scope}
```

Where `{scope}` is the matched config entry, or `*` for the shared default bucket:

```
rate_limit:192.168.1.100 - /api        # matched the /api entry
rate_limit:192.168.1.100 - *           # matched no entry
```

Every key carries a TTL of its window, so buckets expire on their own and nothing accumulates.

## Memory Fallback

When Redis is unavailable:

- Uses an in-memory `Map<string, { count: number; resetTime: number }>`
- Uses a **fixed** window (Redis uses a sliding one), so a client can burst across a window
  boundary — up to 2× the limit in a short span
- Expired entries are swept at most once per window; each bucket also expires lazily on read
- Rate limits are **per-process** (not shared across instances)

### Automatic Fallback

The rate limiter automatically switches between Redis and memory:

1. **Starts with Redis** (if `REDIS_URL` or `REDIS_HOST` is set — `rediss://` / `REDIS_TLS=true` for TLS)
2. **Falls back to memory** if Redis connection fails or times out
3. **Returns to Redis** as soon as it is ready again — reconnect attempts never stop (backoff up to 10 seconds), so a long outage does not leave the instance on per-process limits until restart

## Order and the `/auth` routes

Rate limiting runs **before** authentication: a throttled request is answered with 429 before any password check, LDAP bind or token introspection happens. The shipped `config/rate-limit.json` protects `/auth/login` (10 failed attempts per 15 minutes) and the remaining `/auth` routes — SSO login/callback, ticket exchange, refresh — with 60 requests per minute.

## Exempting Routes

A route can opt out of rate limiting entirely — health probes, webhooks from a trusted sender, internal callbacks:

```typescript
fastify.post('/webhooks/payments', { config: { rateLimit: false } }, handler);
```

The built-in `/health` endpoints are exempt.

## Development Mode

Rate limiting is **disabled in development** by default. The plugin hook checks:

```typescript
if (process.env.NODE_ENV !== 'production') return;
```

This means you won't hit rate limits during local development, regardless of configuration.

## Programmatic Access

The framework source lives in your project, so import it by path — `@rapidd/core` is not a
runtime dependency (see [Architecture & Updates](Getting-Started.md#architecture--updates)):

```typescript
import { getRateLimiter } from './src/plugins/rateLimit';

// The limiter serving the app built in this process. Outside a request (a script or job),
// this constructs one from config/rate-limit.json + env if no app has been built.
const limiter = getRateLimiter();

// Close it (cleans up the Redis connection). buildApp() already does this on shutdown.
await limiter.close();
```

### Configuring in code

`config/rate-limit.json` + env is the normal path. If you'd rather configure at registration,
the plugin accepts the same values, and they win over the file and the environment:

```typescript
import rateLimitPlugin from './src/plugins/rateLimit';

await app.register(rateLimitPlugin, {
    maxRequests: 50,
    windowMs: 60_000,
    rateLimits: {
        '/auth/login': { maxRequests: 10, windowMs: 900_000, ignoreSuccessfulRequests: true },
    },
});
```

Each registration owns its own limiter, so building several apps in one process (tests, for
example) keeps them independent — closing one does not disturb another.

## Example: Strict Login Protection

```json
{
    "/auth/login": {
        "maxRequests": 5,
        "windowMs": 300000
    }
}
```

This allows only 5 login attempts per IP every 5 minutes — effective brute-force protection.

## Limitations

- **IP-based only** — No user-based or token-based rate limiting. Behind a shared proxy, all users share the same rate limit
- **No rate limit bypass** — No API key or admin exemption mechanism
- **Prefix matching only** — Entries match by longest path prefix. There is no wildcard/glob or method-specific matching (`GET` and `POST` on a path share a budget)
- **Development mode skipped** — Rate limits are never enforced outside production
- **Memory fallback doesn't scale** — In-memory limits are per-process and not shared across cluster workers
- **Memory fallback is a fixed window** — Only Redis gives you a true sliding window

## Best Practices

1. **Set strict limits on auth endpoints** — Login, refresh, and password reset should have low limits (5-10 per 5 minutes)
2. **Use Redis in production** — Memory fallback doesn't scale across instances
3. **Monitor `X-RateLimit-Remaining`** — Clients should respect rate limit headers and implement backoff
4. **Don't rely solely on rate limiting for security** — Combine with authentication, ACL, and CORS
5. **Set `TRUST_PROXY` in production** — to your proxies' addresses or a hop count (`1`: one proxy at a private address); behind Cloudflare `private,cloudflare`. Without trusting the proxy, all requests behind it appear to come from its IP — one budget for everyone; trusting every proxy (`true`, the production default) lets a client that reaches the API directly set its own IP and dodge its limit

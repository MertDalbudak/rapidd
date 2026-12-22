# Deployment & Production

A Rapidd project is a normal Node.js application. It runs wherever Node or Docker does. This page covers both, what to set before you go live, and what to do when one server is no longer enough. In a hurry? Go to the [checklist](#production-checklist).

## Build for Production

### 1. Compile TypeScript

```bash
npm run build
# or: npx tsc
```

This outputs compiled JavaScript to `dist/`.

### 2. Generate Prisma Client

```bash
npx prisma generate
```

### 3. Start

```bash
NODE_ENV=production node dist/main.js
```

## Docker

### Dockerfile

Every project has a `dockerfile` — multi-stage, Alpine, non-root, with a health check. Build it
from the project root (it needs `package-lock.json`):

```bash
docker build -t my-api .
```

The image holds what the server loads, for one database:

| | In the image |
|---|---|
| Database driver | The one for the datasource provider in `prisma/schema.prisma`: `postgresql` → `@prisma/adapter-pg` + `pg`; `mysql` (MySQL, MariaDB) → `@prisma/adapter-mariadb` + `mariadb` |
| Prisma | The client generated from the schema at build time, with the query compiler for that database. No Prisma CLI — run migrations from CI or your machine |
| Packages | `dependencies` of `package.json` (what the image installed is in its `/app/package.json`). No `devDependencies`: TypeScript, Prisma CLI, `@rapidd/build` |

`--build-arg DATABASE_PROVIDER=postgresql|mysql` overrides the schema's provider. An image started
against the other database stops there: the setup wizard reports the mismatch, or — with
`SETUP_WIZARD=off` — the server exits with `@prisma/adapter-mariadb is not installed, so
MySQL/MariaDB databases can't be used`.

### docker-compose.yml

```yaml
version: '3.8'

services:
  app:
    build: .
    ports:
      - "3000:3000"
    environment:
      NODE_ENV: production
      DATABASE_URL: postgresql://app:password@db:5432/mydb
      DATABASE_URL_ADMIN: postgresql://admin:password@db:5432/mydb
      JWT_SECRET: ${JWT_SECRET}
      JWT_REFRESH_SECRET: ${JWT_REFRESH_SECRET}
      REDIS_URL: redis://redis:6379
      ALLOWED_ORIGINS: yourdomain.com
      TRUST_PROXY: "1"
      LOG_FORMAT: json
      COOKIE_SECRET: ${COOKIE_SECRET}
    depends_on:
      - db
      - redis
    restart: unless-stopped

  db:
    image: postgres:16-alpine
    environment:
      POSTGRES_USER: admin
      POSTGRES_PASSWORD: password
      POSTGRES_DB: mydb
    volumes:
      - pgdata:/var/lib/postgresql/data
    restart: unless-stopped

  redis:
    image: redis:7-alpine
    command: redis-server --appendonly yes
    volumes:
      - redisdata:/data
    restart: unless-stopped

volumes:
  pgdata:
  redisdata:
```

### Start

```bash
docker-compose up -d
```

## Environment Configuration

See [Setup Wizard](Setup.md#containers-and-orchestrators) for how first-start setup works in
containers (`ENV_FILE=/app/data/.env` on a volume), how to export the configuration for compose or
Kubernetes (Review → Export), and when to set `SETUP_WIZARD=off`.

### Required in Production

| Variable | Why |
|----------|-----|
| `DATABASE_URL` | Database connection |
| `JWT_SECRET` | Persistent access token signing |
| `JWT_REFRESH_SECRET` | Persistent refresh token signing |
| `ALLOWED_ORIGINS` | CORS security |
| `COOKIE_SECRET` | Signed cookies (if using cookie auth) |

### Recommended in Production

| Variable | Why |
|----------|-----|
| `DATABASE_URL_ADMIN` | With row-level security: the owner's connection, for sign-in and migrations |
| `REDIS_URL` (or `REDIS_HOST`) | Shared sessions and rate limits across instances |
| `TRUST_PROXY` | Your proxies' addresses or hop count — correct client IPs, no spoofing |
| `NODE_ENV=production` | Enables security headers, rate limiting, strict CORS |
| `LOG_FORMAT=json`, `LOG_DIR=` | Structured logs to stdout for your log aggregator |
| `PUBLIC_URL` | OIDC callback URLs — **required** for SSO login in production |
| `ACL_DEFAULT=deny` | New tables stay closed until they have an ACL |

### Generate Secrets

```bash
# Generate a random JWT secret
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"

# Or with openssl
openssl rand -hex 32
```

## Security Headers

Rapidd automatically sets security headers in production:

| Header | Value | Purpose |
|--------|-------|---------|
| `X-Content-Type-Options` | `nosniff` | Prevents MIME type sniffing |
| `Referrer-Policy` | `strict-origin-when-cross-origin` | Controls referrer information |
| `Content-Security-Policy` | `default-src 'none'; frame-ancestors 'none'` | Prevents embedding and XSS |
| `Permissions-Policy` | `camera=(), microphone=(), geolocation=()` | Disables browser APIs |
| `Strict-Transport-Security` | `max-age=31536000; includeSubDomains` | Forces HTTPS (production only) |

## CORS

### Development
All origins allowed (`origin: true`).

### Production
Strict origin checking based on `ALLOWED_ORIGINS`:

```env
ALLOWED_ORIGINS=example.com,app.example.com
```

- Exact hostname matching (strips protocol prefix)
- Subdomain matching: `app.example.com` is allowed if `example.com` is in the list
- Requests without an `Origin` header are allowed (non-browser requests)
- The API's own origin is always allowed (pages it serves, e.g. login forms, posting back)
- `X-Request-Id`, the `X-RateLimit-*` headers and `Retry-After` are exposed to browser code
- Extra request headers: `CORS_ALLOWED_HEADERS=X-Tenant-Id,X-Client-Version`

## Reverse Proxy

### Nginx

```nginx
server {
    listen 80;
    server_name api.example.com;
    return 301 https://$server_name$request_uri;
}

server {
    listen 443 ssl;
    server_name api.example.com;

    ssl_certificate /etc/ssl/certs/api.example.com.pem;
    ssl_certificate_key /etc/ssl/private/api.example.com.key;

    location / {
        proxy_pass http://localhost:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;

        # WebSocket support (if needed)
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
    }
}
```

Tell Rapidd which proxies to trust so it reads the client IP from `X-Forwarded-For`:

```env
TRUST_PROXY=1                      # one proxy hop at a private address (nginx, ingress)
TRUST_PROXY=10.0.0.0/8,127.0.0.1   # or the proxies' addresses
TRUST_PROXY=private,cloudflare     # Cloudflare in front of nginx on this machine (below)
TRUST_PROXY=1,203.0.113.0/24       # another proxy at a public address: its ranges
```

`private` is this machine and private networks (`loopback`, `linklocal`, `uniquelocal`),
`cloudflare` Cloudflare's published ranges. Unset, Rapidd trusts **any** sender of
`X-Forwarded-For` — fine in development; production logs a warning, since a client could then
spoof its IP — and its rate-limit bucket.

### Behind Cloudflare

visitor → Cloudflare → nginx on the machine → Rapidd: Cloudflare and nginx each add the address
they saw to `X-Forwarded-For`, so the API receives `visitor, cloudflare-server` from `127.0.0.1`.

| `TRUST_PROXY` | The API sees |
|---------------|--------------|
| `1`, `2` | **a Cloudflare server** for every visitor — Cloudflare's addresses are public, and a hop is trusted only from a proxy address. One rate limit for all visitors behind the same Cloudflare server |
| unset, `true` | the visitor — but a client that bypasses Cloudflare (straight to the server's IP) sets any IP it likes |
| `private,cloudflare` | the visitor; a forged `X-Forwarded-For` is ignored, and a client that bypasses Cloudflare is seen with its own address |

nginx must **add** to the header (`proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`,
as above): replacing it with `$remote_addr` leaves only Cloudflare's address. Cloudflare straight
to Rapidd: `cloudflare` is enough. Cloudflare Tunnel (`cloudflared` on the machine) connects from
`127.0.0.1`: `1` or `private` — `private` also when nginx sits between the tunnel and Rapidd.

The setup wizard recognises Cloudflare — on its own request (Cloudflare's headers and servers) or
because `PUBLIC_URL` resolves to Cloudflare — shows the way the request came in and whom the API
takes the visitor for, and proposes `private,cloudflare` (filled in while `TRUST_PROXY` is unset).
The API itself logs once when Cloudflare's requests arrive with Cloudflare as the client.

## Graceful Shutdown

`main.ts` starts the app with `startServer()`, which handles `SIGTERM` (sent by Docker / Kubernetes on stop) and `SIGINT`:

1. `/health/ready` starts answering **503 `shutting_down`**
2. after `SHUTDOWN_DELAY_MS` (default 0) the listener closes; **in-flight requests finish** (their keep-alive connections close with the response)
3. `onClose` hooks run — database pools, Redis connections, log flush
4. the process exits with code 0 — or 1 if draining exceeds `SHUTDOWN_TIMEOUT_MS` (default 10 s)

On Kubernetes, set `SHUTDOWN_DELAY_MS=5000` (or a `preStop` sleep) so the endpoint is removed before the listener closes, and keep `terminationGracePeriodSeconds` above delay + timeout.

Process-level errors: `uncaughtException` is logged (and reported via `errorReporter`) and exits with code 1; `unhandledRejection` is logged and reported but doesn't exit.

## Logging

Rapidd uses a custom `Logger` class that writes to the console and (optionally) log files.

### Request IDs

Every request gets an id — the incoming `X-Request-Id` when it is a safe token (letters, digits, `._:-`, max 128 chars), else a UUID. It is returned as `X-Request-Id` and stamped on **every log line written while handling the request**, including errors deep inside models or auth providers. Report it to support; search for it in your logs.

### JSON logs

`LOG_FORMAT=json` writes one JSON object per line — `time`, `level`, `msg`, `requestId`, plus the logged data as fields — ready for ELK, Loki, Datadog or Cloud Logging. In containers, combine with `LOG_DIR=` (empty) to log to stdout only.

### Redaction

At `LOG_LEVEL=finest` request and response bodies and headers are logged — with passwords, tokens, secrets, tickets, API keys and the `Authorization` / `Cookie` / `Set-Cookie` / auth-token headers replaced by `[REDACTED]`.

### Console Output
Enabled in all environments except `test` (where it is suppressed to keep test output clean).

### File Output
Logs are written to two files:
- `logs/app.log` — All log messages
- `logs/error.log` — Error-level messages only

### Log Levels (`LOG_LEVEL`)

| Level | Description |
|-------|-------------|
| `essential` | Minimal output (default) |
| `fine` | Adds JSON data to log entries |
| `finest` | Pretty-printed JSON for maximum detail |

### Request Logging

Each request is logged with method, URL, status, response time and request id; `fine` adds client IP and user id; `finest` adds (redacted) headers and bodies. Routes can opt out: `{ config: { accessLog: false } }` — the health endpoints do.

### Error Tracking

Pass an `errorReporter` to report every 5xx and process-level crash to your error tracker:

```typescript
startServer({ errorReporter: (error, request) => Sentry.captureException(error) });
```

### Prisma Logging

| NODE_ENV | Log Levels |
|----------|------------|
| `development` | `query`, `error`, `warn` |
| `production` | `error` only |

## Health Checks

| Endpoint | Purpose | Answers |
|---|---|---|
| `GET /health` | Liveness — the process serves requests | `200 {"status":"ok"}` |
| `GET /health/ready` | Readiness — dependencies reachable | `200` or `503` with per-check status |

```json
{ "status": "ok", "checks": { "database": "ok", "sessions": "ok" } }
```

- **database** — `SELECT 1`; a failure makes the instance unready.
- **sessions** — the session store; Redis being down reports `degraded` but keeps the instance ready (sessions fall back to memory) — failing readiness there would pull *every* instance out of the load balancer at once.
- During shutdown readiness answers `503 {"status":"shutting_down"}`.

Health endpoints skip authentication, rate limiting and access logging. Disable them with `HEALTH_ENABLED=false`; an app that defines its own `/health` routes keeps them.

```yaml
# Kubernetes
livenessProbe:  { httpGet: { path: /health, port: 3000 } }
readinessProbe: { httpGet: { path: /health/ready, port: 3000 } }
```

## Static Files

If the `public/static/` directory exists, Fastify serves it at `/static/`:

```
public/
  static/
    logo.png     → GET /static/logo.png
    styles.css   → GET /static/styles.css
```

Override the path:
```env
PUBLIC_STATIC=/app/assets
```

## Production Checklist

### Security
- [ ] `JWT_SECRET` and `JWT_REFRESH_SECRET` are set (server won't start without them)
- [ ] `COOKIE_SECRET` is set (if using cookie auth)
- [ ] `ALLOWED_ORIGINS` is set (not allowing all origins)
- [ ] `NODE_ENV=production`
- [ ] `TRUST_PROXY` set to your proxy's IP/CIDR or hop count
- [ ] No secrets committed in `config/app.json` (use `${ENV_VAR}` references)
- [ ] `ACL_DEFAULT=deny`, or the startup log shows no unrestricted models
- [ ] HTTPS is configured (via reverse proxy or load balancer)
- [ ] Database credentials use a dedicated app user (not root/admin)
- [ ] `DATABASE_URL_ADMIN` is set for RLS (separate admin connection)

### Performance
- [ ] Redis is configured (`REDIS_URL` / `REDIS_HOST`; `rediss://` or `REDIS_TLS=true` for managed Redis)
- [ ] `API_RESULT_LIMIT` is set to a reasonable value
- [ ] Database indexes exist on columns used in filters and sorts
- [ ] Prisma client is generated (`npx prisma generate`)

### Reliability
- [ ] Docker container runs as non-root user
- [ ] `restart: unless-stopped` in docker-compose
- [ ] Database volumes are persistent
- [ ] Log aggregation is configured (`LOG_FORMAT=json`)
- [ ] Liveness/readiness probes point at `/health` and `/health/ready`
- [ ] `SHUTDOWN_DELAY_MS` / grace period fit your orchestrator

### Monitoring
- [ ] Rate limit headers are monitored
- [ ] Error response rates are tracked
- [ ] Database connection pool usage is monitored
- [ ] Redis connectivity is monitored

## Scaling

### Horizontal Scaling

Rapidd is stateless when using Redis for sessions and rate limiting:

```yaml
services:
  app:
    build: .
    deploy:
      replicas: 3
    environment:
      REDIS_URL: redis://redis:6379
      # All instances share Redis for sessions and rate limits
```

### Database Scaling

- Use read replicas for `DATABASE_URL`
- Use the primary for `DATABASE_URL_ADMIN`
- Connection pooling is handled by Prisma (via the pg pool)

### Caveats

- **Without Redis**, rate limits and sessions are per-process and not shared
- **OAuth token cache** (ApiClient) is per-process. Multiple instances may fetch separate tokens, which is fine

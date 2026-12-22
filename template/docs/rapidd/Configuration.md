# Configuration

Every setting, with its default. You only have to set `DATABASE_URL`; in production, sign-in needs two secrets as well. Everything else is here for the day you want it different.

The [setup wizard](Setup.md) shows and edits all of them on first start. The env file is `.env`, or
the path in `ENV_FILE` (set in the real environment; the Docker image uses `/app/data/.env` on a
volume). Values from the real environment always win over the file.

## Environment Variables

The groups below follow `.env.example` and the setup wizard: the same sections, in the same order.

### Server

#### Server

| Variable | Default | Description |
|----------|---------|-------------|
| `NODE_ENV` | `development` | `development`, `production`, or `test` |
| `HOST` | `0.0.0.0` | Server bind address |
| `PORT` | `3000` | Server port |
| `PUBLIC_URL` | derived per request (development only) | Externally visible base URL of the API — OIDC callback URLs. **Required in production for SSO login** |
| `TRUST_PROXY` | `true` | Which proxies may set `X-Forwarded-*` — the client IP of rate limits and logs. Their addresses: IPs, CIDRs and the names `private` (this machine and private networks), `cloudflare` (Cloudflare's servers), `loopback`, `linklocal`, `uniquelocal` (`10.0.0.0/8,127.0.0.1`). Or a hop count: `1` trusts one proxy at a private address, `1,203.0.113.0/24` one at those addresses (Fastify trusts a hop only from a proxy address, so a client reaching the server directly cannot set its IP). Behind Cloudflare: `private,cloudflare` — see [Deployment](Deployment.md#behind-cloudflare). `true` trusts every proxy, `false` none. Set it explicitly in production — trusting everyone lets clients spoof their IP |
| `BODY_LIMIT` | `1048576` | Max request body size in bytes |
| `RECEIVE_TIMEOUT_MS` | `300000` | How long a client may take to send a request, body included. Raise it for large uploads over slow connections; `0` sets no limit |
| `REQUEST_ID_HEADER` | `x-request-id` | Incoming header whose (validated) value becomes the request id |

#### Health & shutdown

| Variable | Default | Description |
|----------|---------|-------------|
| `HEALTH_ENABLED` | `true` | `GET /health` and `GET /health/ready` |
| `SHUTDOWN_DELAY_MS` | `0` | After SIGTERM, keep serving this long with readiness 503 before closing |
| `SHUTDOWN_TIMEOUT_MS` | `10000` | Max time for in-flight requests to finish on shutdown |

### Data stores

#### Database (required)

| Variable | Default | Description |
|----------|---------|-------------|
| `DATABASE_URL` | **required** | Prisma connection string. Must start with `postgresql://`, `postgres://`, `mysql://`, or `mariadb://` |
| `DATABASE_URL_ADMIN` | same as `DATABASE_URL` | The connection of the tables' owner, which row-level security doesn't restrict. Used for sign-in, the Prisma commands, the setup wizard and `create-user` |
| `DATABASE_PROVIDER` | auto-detected | Override auto-detection: `postgresql` or `mysql` |
| `TEST_DATABASE_URL` | (none) | A second database for [tests](Getting-Started.md#tests) that write. Never the one of `DATABASE_URL` |
| `TEST_DATABASE_URL_ADMIN` | same as `TEST_DATABASE_URL` | Its owner's connection, when the tests run with row-level security |

Connection string parameters — the same URL works for the API and for Prisma's CLI:

| Database | Parameter | Effect |
|----------|-----------|--------|
| PostgreSQL | `schema=store` | The schema the API queries (default `public`) |
| PostgreSQL | `connection_limit=20` | Pool size (default 10) |
| PostgreSQL | `pool_timeout=5` | Seconds to wait for a free connection |
| PostgreSQL | `sslmode=require` … | Passed to `pg` as usual |
| MySQL / MariaDB | `connection_limit=20` | Pool size (default 10) |
| MySQL / MariaDB | `connect_timeout=5`, `socket_timeout=30` | Seconds |
| MySQL / MariaDB | `socket=/var/run/mysqld/mysqld.sock` | Connect through a Unix socket |
| MySQL / MariaDB | `sslaccept=strict` / `accept_invalid_certs`, `sslcert=ca.pem` (relative to `prisma/`), `ssl=true` | TLS — required by most managed MySQL services |
| MySQL 8 | `allowPublicKeyRetrieval=false` | MySQL 8 signs in with `caching_sha2_password`; without TLS the client fetches the server's RSA key (as Prisma's CLI does). Turn that off — and use TLS — where the network between API and database is untrusted |

#### Redis

Redis is optional. When neither `REDIS_URL` nor `REDIS_HOST` is set, rate limiting and sessions use in-memory storage.

| Variable | Default | Description |
|----------|---------|-------------|
| `REDIS_URL` | (none) | Connection URL — `rediss://` for TLS. Takes precedence over host/port; a database number in the URL wins over the `REDIS_DB_*` values |
| `REDIS_HOST` | (none) | Redis server hostname |
| `REDIS_PORT` | `6379` | Redis server port |
| `REDIS_USERNAME` | (none) | Redis 6+ ACL user |
| `REDIS_PASSWORD` | (none) | Redis password |
| `REDIS_TLS` | `false` | TLS for `REDIS_HOST` connections (managed Redis) |
| `REDIS_DB_RATE_LIMIT` | `0` | Redis database index for rate limiting |
| `REDIS_DB_AUTH` | `1` | Redis database index for session storage |

### Security

#### Access control

| Variable | Default | Description |
|----------|---------|-------------|
| `ACL_DEFAULT` | `allow` | Models without an entry in `src/config/acl.ts`: `allow` (unrestricted) or `deny` |
| `RLS_ENABLED` | `true` on PostgreSQL | `false` turns row-level security off. MySQL and MariaDB have none |
| `RLS_NAMESPACE` | `app` | Namespace of the RLS variables (`app.current_user_id`) |

RLS variables are configured in `config/rls.json` or `src/config/rls.ts` — not via environment variables. See [Row-Level Security](Row-Level-Security.md) for details.

#### Browser access

| Variable | Default | Description |
|----------|---------|-------------|
| `ALLOWED_ORIGINS` | (none) | Comma-separated list of allowed CORS origins. A bare host (`example.com`) allows any scheme/port and its subdomains; an entry with scheme/port (`https://app.example.com:8443`) requires that scheme and port. In development, all origins are allowed. The API's own origin is always allowed |
| `CORS_ALLOWED_HEADERS` | (none) | Extra request headers browsers may send, comma-separated (e.g. `X-Tenant-Id`) |
| `COOKIE_SECRET` | (none) | Signs cookies, the auth cookies included. Without it, cookies are not signed |
| `COOKIE_SAME_SITE` | `strict` | SameSite policy for cookies: `strict`, `lax`, or `none` (`none` requires HTTPS). Auth cookies use `AUTH_COOKIE_SAME_SITE` |

#### Rate limiting

Per-path limits live in `config/rate-limit.json` — see [Rate Limiting](Rate-Limiting.md).

| Variable | Default | Description |
|----------|---------|-------------|
| `RATE_LIMIT_ENABLED` | `true` | Enable/disable rate limiting globally |
| `RATE_LIMIT_WINDOW_MS` | `900000` (15min) | Default rate limit window |
| `RATE_LIMIT_MAX_REQUESTS` | `100` | Default max requests per window |

### API

#### Queries & responses

| Variable | Default | Description |
|----------|---------|-------------|
| `API_RESULT_LIMIT` | `500` | Maximum records returned per query (hard cap) |
| `API_INCLUDE_RESULT_LIMIT` | `API_RESULT_LIMIT` | Max rows loaded per included list relation (`0` disables the cap) |
| `PAGINATION_MODE` | `offset` | Pagination style: `offset` (limit/offset) or `page` (page/pageSize) |
| `MAX_FILTER_CONDITIONS` | `100` | Max leaf conditions in a single `q` filter (incl. boolean groups) |
| `MAX_FILTER_ARRAY_LENGTH` | `1000` | Max elements in an array filter (`id=[1,2,3]`) |
| `API_TIMEZONE` | server timezone | IANA zone (e.g. `Europe/Berlin`) in which date-only filter values (`on:2024-06-15`) are read as calendar days. Validated at startup |
| `DEFAULT_LANGUAGE` | `en_US` | Language for requests that name none |

#### Outgoing requests

Calls made with [ApiClient](ApiClient.md) to the services in `config/app.json`.

| Variable | Default | Description |
|----------|---------|-------------|
| `REQUEST_TIMEOUT` | `10000` | Default timeout in ms for ApiClient requests |
| `API_MAX_RETRIES` | `2` | Default retry count for ApiClient requests — every method; `"retry": false` on a service or endpoint in `config/app.json` turns retries off there, a `retries` count in code wins |

### Operations

#### Logging

| Variable | Default | Description |
|----------|---------|-------------|
| `LOG_LEVEL` | `essential` | Logging verbosity: `essential`, `fine`, or `finest` |
| `LOG_FORMAT` | `text` | `text` or `json` (one object per line, for log aggregators) |
| `LOG_DIR` | `logs` | Directory for log files; empty disables file logging |
| `FASTIFY_LOGGER` | `false` | Fastify's own per-request logger, in addition to Rapidd's |

#### Setup wizard

| Variable | Default | Description |
|----------|---------|-------------|
| `SETUP_WIZARD` | `auto` | `auto`: while the API cannot start, serve the [setup wizard](Setup.md) instead · `on`: at every start, before the API · `off`: exit with the error. `npm run setup` opens the wizard any time |
| `SETUP_PASSWORD` | random per start, printed with the wizard link | The wizard's access password. Set your own (≥ 16 characters) only when a script drives the setup |
| `ENV_FILE` | `.env` | The env file to load and edit — set it in the real environment |

### Authentication

All auth settings are auto-configured when a user table is detected. Override only when needed.

#### Sign-in providers

| Variable | Default | Description |
|----------|---------|-------------|
| `AUTH_PROVIDERS` | `local` | Identity providers in order: `local`, `ldap`, `oidc`, `webdav` — or `none`: no sign-in, every request is anonymous (see [Authentication](Authentication.md#no-sign-in)) |

Each provider has its own variables — LDAP / Active Directory (`LDAP_*`), OpenID Connect / OAuth2
(`OIDC_*`, and `AUTH_LOGIN_REDIRECT` below), WebDAV (`WEBDAV_*`): see [Authentication](Authentication.md).
`.env.example` lists them in the same group.

#### Tokens

| Variable | Default | Description |
|----------|---------|-------------|
| `JWT_SECRET` | auto-generated | Secret for signing access tokens. **Required in production** — server refuses to start without it |
| `JWT_REFRESH_SECRET` | auto-generated | Secret for signing refresh tokens. **Required in production** |
| `AUTH_ACCESS_TOKEN_EXPIRY` | `1d` | Access token lifetime: a number and a unit — `30m`, `1h`, `7d` (`s`, `m`, `h`, `d`, `w`); a bare number is seconds |
| `AUTH_REFRESH_TOKEN_EXPIRY` | `7d` | Refresh token lifetime |

#### Sessions

| Variable | Default | Description |
|----------|---------|-------------|
| `AUTH_SESSION_STORAGE` | `redis` if Redis is configured, else `memory` | Session store: `redis` or `memory` |
| `AUTH_SESSION_TTL` | `86400` (24h) | Session idle timeout in seconds (sliding) |
| `AUTH_SESSION_MAX_AGE` | `0` (unlimited) | Absolute session lifetime in seconds |

#### Session transport

| Variable | Default | Description |
|----------|---------|-------------|
| `AUTH_STRATEGIES` | `bearer` | Comma-separated auth strategies: `bearer`, `basic`, `cookie`, `header` |
| `AUTH_COOKIE_NAME` | `token` | Cookie name when using cookie strategy (refresh cookie: `<name>_refresh`) |
| `AUTH_COOKIE_DOMAIN` | (none) | Cookie domain, e.g. `.example.com` |
| `AUTH_COOKIE_SAME_SITE` | `strict` | SameSite for auth cookies |
| `AUTH_COOKIE_SECURE` | `true` in production | Secure flag for auth cookies |
| `AUTH_CUSTOM_HEADER` | `X-Auth-Token` | Header name when using header strategy |

#### User table

| Variable | Default | Description |
|----------|---------|-------------|
| `DB_USER_TABLE` | auto-detected (`user`, `users`, `account`, `accounts`) | Override the user model name (e.g., `accounts`) |
| `DB_USER_PASSWORD_FIELD` | auto-detected | Override the password field name (e.g., `hash`) |
| `DB_USER_IDENTIFIER_FIELDS` | auto-detected | Comma-separated login identifier fields (e.g., `email,username`) |
| `AUTH_SALT_ROUNDS` | `10` | bcrypt cost, 4–31 — each step doubles the time a password check takes (10–12 is usual) |

#### External identities

For users from LDAP, OpenID Connect and WebDAV.

| Variable | Default | Description |
|----------|---------|-------------|
| `AUTH_LINK` | `email` | How external identities link to user rows: `email`, `username`, `subject`, `<field>:<attribute>`, or `false` — without a row, users are their claims (`id`, `email`, `name`, `groups`, `roles`) |

#### OpenID Connect / OAuth2

| Variable | Default | Description |
|----------|---------|-------------|
| `AUTH_LOGIN_REDIRECT` | `/` | Where SSO logins land without `?redirect=` |

Set-but-invalid values of enumerated variables (`LOG_LEVEL`, `ACL_DEFAULT`, `AUTH_SESSION_STORAGE`, ...) are reported at startup.

## config/app.json

The `config/app.json` file configures external services, per-path auth strategies, and supported languages.

### Structure

```json
{
    "services": { ... },
    "endpointAuthStrategy": { ... },
    "languages": [ ... ]
}
```

### Environment variables in config

Any string may reference environment variables — `${NAME}` or `${NAME:-default}`. Keep secrets (API keys, client secrets) in the environment or your secret store instead of committing them:

```json
{ "authorization": { "type": "api-key", "key": "${SEVDESK_API_KEY}" } }
```

Unset variables without a default become empty strings and are reported at startup.

### Services

Define external API services for use with `ApiClient`. See [ApiClient](ApiClient.md) for full documentation.

```json
{
    "services": {
        "MyAPI": {
            "hostname": "api.example.com",
            "path": "/v1",
            "secure": true,
            "headers": {
                "Accept": "application/json"
            },
            "authorization": {
                "type": "bearer",
                "token": "${MY_API_TOKEN}"
            },
            "endpoints": {
                "getUser": {
                    "path": "/users/{{id}}",
                    "method": "GET"
                }
            }
        }
    }
}
```

### Languages

Array of supported language codes. `DEFAULT_LANGUAGE` is the default when it is listed here; otherwise the first entry that has a matching locale file.

```json
{
    "languages": [
        "en_US",
        "de_DE",
        "fr_FR",
        "es_ES",
        "tr_TR"
    ]
}
```

Language codes must match filenames in the `locales/` directory (e.g., `locales/en_US.json`).

## Path Conventions

Rapidd uses `process.cwd()` as the project root. The following paths are derived automatically:

| Path | Default | Override |
|------|---------|----------|
| Routes | `routes/` (dev) or `dist/routes/` (prod) | `ROUTES_PATH` env var or `buildApp({ routesPath })` |
| Locales | `locales/` | `STRINGS_PATH` env var |
| Public/Static | `public/static/` | `PUBLIC_PATH` / `PUBLIC_STATIC` env vars |
| Config file | `config/app.json` | Hardcoded |

## Plugin Registration Order

Rapidd registers Fastify plugins in this order:

1. **Body parsing** (`@fastify/formbody`)
2. **Static files** (`@fastify/static`) — only if `public/static/` exists
3. **Cookies** (`@fastify/cookie`) — signed, httpOnly, secure in production, sameSite: strict
4. **CORS** (`@fastify/cors`) — strict origin checking in production, `origin: true` in development
5. **Security headers** — X-Content-Type-Options, CSP, Referrer-Policy, etc.
6. **Language resolution** — resolves `request.language` from cookies/headers
7. **Request utilities** — decorates `request.model` and `request.parseListQuery()`
8. **Response utilities** — decorates `reply.sendList()`, `reply.sendError()`, `reply.handleError()`, `reply.sendResponse()`, and `request.getTranslation()`
9. **Rate limiting** (optional) — before sign-in, so a refused request costs no password check
10. **Authentication** — providers, sessions, auth routes
11. **RLS context** — sets row-level security variables per-request
12. **App plugins** — `buildApp({ plugins: [...] })` / `startServer({ plugins: [...] })`
13. **Routes** — loaded from `routes/`
14. **Health checks** — `/health`, `/health/ready` (unless the app defines them)

Every request first gets its id (`X-Request-Id`) and a log context, so all log lines written while handling it carry the id.

## buildApp / startServer options

`main.ts` calls `startServer()`, which builds the app, listens, and shuts down gracefully on SIGTERM/SIGINT. Both accept the same options (env vars stay the deployment-time configuration; these are for code):

```typescript
import * as Sentry from '@sentry/node';
import { startServer } from './src/server';

startServer({
    plugins: [myPlugin, [otherPlugin, { option: 1 }]],   // registered before the routes
    errorReporter: (error, request) => Sentry.captureException(error),  // every 5xx + process crashes
    auth: { validateUser: (user) => user.active },       // AuthOptions, overrides src/config/auth.ts
    health: true,
});
```

Plugins that add decorators must be wrapped with `fastify-plugin` to be visible outside themselves.

## TypeScript Configuration

Recommended `tsconfig.json`:

```json
{
    "compilerOptions": {
        "target": "ES2022",
        "module": "commonjs",
        "lib": ["ES2022"],
        "outDir": "./dist",
        "rootDir": ".",
        "strict": true,
        "esModuleInterop": true,
        "skipLibCheck": true,
        "forceConsistentCasingInFileNames": true,
        "resolveJsonModule": true,
        "declaration": true,
        "declarationMap": true,
        "sourceMap": true
    },
    "include": ["src/**/*", "routes/**/*", "main.ts"],
    "exclude": ["node_modules", "dist", "__test__"]
}
```

## Best Practices

1. **Always set `JWT_SECRET` and `JWT_REFRESH_SECRET` in production** - The server refuses to start without them. In development, secrets are auto-generated with a console warning
2. **Use `DATABASE_URL_ADMIN`** when using RLS - The admin connection bypasses RLS for auth queries
3. **Set `ALLOWED_ORIGINS`** in production - Development mode allows all origins by default
4. **Use Redis in production** - In-memory rate limiting and sessions don't scale across instances
5. **Keep secrets out of `config/app.json`** - Reference them as `${ENV_VAR}`
6. **Consider `ACL_DEFAULT=deny`** - New tables stay closed until someone writes their ACL; the startup log lists models without an entry either way
7. **Keep `API_RESULT_LIMIT` reasonable** - Large limits can cause memory issues with deeply nested includes

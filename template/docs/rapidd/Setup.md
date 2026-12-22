# Setup Wizard

Rapidd configures itself in the browser. The setup wizard shows every setting the API reads and
where its value comes from, tests connections, turns the database into a data model and generated
code, creates the first user, and edits row-level security, rate limits and the external
services your app calls — then starts the API. Access control is code (`src/config/acl.ts`):
the wizard generates a starting point and shows which models have no entry.

- [When it opens](#when-it-opens)
- [The pages](#the-pages)
- [Saving](#saving)
- [Guards](#guards)
- [Where the configuration goes](#where-the-configuration-goes)
- [Containers and orchestrators](#containers-and-orchestrators)
- [Security](#security)

## When it opens

`npm run dev` / `npm start` serve the wizard **instead of the API** while the API cannot start:

| Reason | Example |
|--------|---------|
| No or malformed `DATABASE_URL` | a freshly created project |
| The Prisma client has not been generated — or was generated for another database | after `create-project`, before `prisma generate` |
| JWT secrets missing in production (with auth enabled) | `NODE_ENV=production` without `JWT_SECRET` |
| A broken identity provider configuration | `AUTH_PROVIDERS=ldap` without `LDAP_URL` |
| An unknown `API_TIMEZONE` | `API_TIMEZONE=Mars/Base` |
| A `config/rls.json` that cannot be used | invalid JSON |

These are exactly the problems that already stop the API — a deployment that starts now is never
sent into setup by a stricter rule. The console prints why and how to open the wizard:

```
  Rapidd is not configured yet — the setup wizard is running.
    · DATABASE_URL: Required
    · prisma/client: The Prisma client has not been generated

  Open:  http://localhost:3000/setup?password=gTnAefocsLsR71LKcxWXKP_DzJIDZlXj
```

When you finish, the API starts **in the same process, on the same port** — no restart.

### Any time: `npm run setup`

```bash
npm run setup
```

serves the wizard whether or not the API could start — to change services, rate limits or any
setting of a configured project. Finishing saves and ends the command (it does
not start the API — `npm run dev` / `npm start` do), even while something the API needs is
still missing: the console and the last page say what. Stop a running API first, or use another
port (`PORT=3001 npm run setup`). In the Docker image: `docker run … <image> setup`
(production builds without `tsx`: `node dist/main.js setup`).

### `SETUP_WIZARD`

| `SETUP_WIZARD` | |
|----------------|---|
| `auto` (default) | the wizard while the API cannot start |
| `on` | the wizard at **every** start, before the API; finishing starts it. Set it back to `auto` afterwards (*Review & start* offers it) |
| `off` | exit with the error — for orchestrated deployments where a missing variable should crash the pod |

`npm run setup` works with every value.

## The pages

| Page | What it does |
|------|--------------|
| **Overview** | Why the API cannot start, with a link to the fix; key figures; the setup steps and their state |
| **Database** | The connection string (and the admin connection for sign-in), a connection test with server version and tables; Redis, folded until you set it up |
| **Data model & API** | The schema's actions — read it from the database, create tables, apply migrations, generate the Prisma client — and every model with its generated model class, REST route and whether `src/config/acl.ts` has an entry for it (with a warning when credential columns would be returned). Select models and generate model classes, routes and `src/config/acl.ts` (while it has no entries). Rename relations (see [Relation names](#relation-names)), and add the indexes lookups lack (see [Indexes](#indexes)) |
| **Sign-in** | Identity providers (local, LDAP / Active Directory, OpenID Connect, SAML, WebDAV), tokens, sessions, transport, the user table, how external identities become users — with connection tests and an optional test sign-in. SAML: upload the identity provider's metadata (or give its URL), see what it says — entity id, sign-on URL, certificates and their expiry — and the values to register this API there, with its metadata to download (see [SAML](#saml)) |
| **First user** | The first account of the user table; the form follows the schema |
| **Row-level security** | PostgreSQL: four steps from nothing to protected tables. Create a database role for the API, say whose rows they are, check the rule proposed for every table, and look at the result as one of your users. Session variables, single policies and a policy builder are below it. See [Row-Level Security](Row-Level-Security.md) |
| **Rate limits** | The default limit and rules per path, with suggestions from your routes and a check which rule applies to a path. See [Rate Limiting](Rate-Limiting.md) |
| **Services** | The external APIs your app calls with `ApiClient`: base URL, authorization (credentials stay in the environment as `${NAME}`), default headers and parameters, endpoints — and a test call per endpoint. See [ApiClient](ApiClient.md) |
| **Environment** | Every variable of the env file, by group, searchable, with defaults, help, source and validation |
| **Review & start** | Every change before it is written: settings with their old and new value, files as a diff. Export the complete configuration as `.env`, docker compose, Kubernetes Secret or shell. Save — or save and start the API |

Settings set in the **real environment** (not the env file) are shown as such and locked: an
env-file value would be ignored, so the wizard does not pretend to change them.

## Saving

Settings and config files are **staged in the browser** until *Review & start* — the bar at the
bottom counts what is unsaved, and leaving the page asks first. Saving validates everything
first and writes nothing while one value or file is invalid: the env file, `config/app.json`,
`config/rate-limit.json`, `config/rls.json` and an uploaded `config/saml-idp-metadata.xml` are
written together.

Two kinds of work happen right away, because they act on the database or the code: the schema
actions, relation renames, indexes and code generation (*Data model & API*), and row-level
security changes (*Row-level security* — each one shows its SQL and asks first). Generating code
never overwrites a file.

## Relation names

Read from a database, a relation is named after the related table — `employees` for an
employee's manager, `other_employees` for the people reporting to them,
`Follow_Follow_followerIdToUser` when two relations lead to the same table. These names are the
API's: `include=`, `fields=` and filters use them.

Each model's row on *Data model & API* links its relations (*· 5 relations*), and *Relation names*
in the toolbar lists the models with suggestions. A suggestion comes from the foreign key for a
to-one relation (`manager_id` → `manager`), from the related model for the other side
(`comments`, or `employees_by_manager_id` / `followsByFollowerId` when there are several),
`parent` / `children` for a `parent_id`, in the model's naming style. Take them, or type your own.

Renaming rewrites the field names in `prisma/schema.prisma` (formatted, validated, the previous
version kept as `schema.prisma.bak`) and generates the Prisma client. The database does not
change, nor does generated code. Requests and your own code that use an old name — including
`src/config/acl.ts` — have to change: an unknown name is a `400 relation_not_exist`.

## Indexes

A lookup without an index reads the whole table — fine for a hundred rows, slow and heavy for a
million. *Data model & API* checks the lookups the API makes and shows a notice when some lack
one; *Indexes* in the toolbar opens the same review any time:

| Lookup | Why the API makes it |
|--------|----------------------|
| Foreign keys | `include=` and nested routes (`/posts/:id/comments`) find the related rows by them, and deleting a row checks the rows that reference it. PostgreSQL does not index foreign keys by itself — this is the usual gap, e.g. the second column of a join table's key. MySQL and MariaDB do, unless `relationMode = "prisma"` leaves the foreign keys out |
| Access filters | The columns `src/config/acl.ts` filters every read by — found by asking `getAccessFilter` for a regular user (the user table's columns with placeholder values, flags off). Flags and enums get no index of their own: too few distinct values |
| Sign-in | The user table's identifier columns (password sign-in), and the column LDAP, OIDC and WebDAV identities link by (`AUTH_LINK`). On PostgreSQL an email link compares case-insensitively, which no plain index serves — a note says so |

A lookup counts as served when an index starts with its columns — in the schema (`@id`,
`@unique`, `@@index`, `@@unique`) or, when the database can be read, in the database itself,
which then decides: an index the schema lists but the database lacks is listed too. With the
database readable, each row shows the table's estimated size and, on PostgreSQL, how often it was
read in full; larger tables come first.

The SQL is Prisma's own — `prisma migrate diff` from the schema to the schema with the index —
so the names are Prisma's (`posts_author_id_idx`) and the database, the schema and the
migrations stay in step. Adding them:

- **With `prisma/migrations`:** a migration (`<timestamp>_add_indexes`) of that SQL, deployed
  with `prisma migrate deploy` (with any other pending migration), and `@@index` lines in the
  schema. An index the schema lists but the database lacks is not offered — apply the migrations.
- **Without:** built in the database — on PostgreSQL with `CREATE INDEX CONCURRENTLY`, one at a
  time, so reads and writes go on while a large table is indexed (a failed build's invalid index
  is dropped again); MySQL and MariaDB build online anyway — then the `@@index` lines go into the
  schema. With `DATABASE_URL_ADMIN` when set: an index needs the table's owner.

Either way the schema is formatted, validated and written with the previous version kept as
`schema.prisma.bak`, and the Prisma client is generated.

## SAML

With `saml` among the identity providers, *Sign-in* has a SAML section:

- **The identity provider's metadata** — its URL (https; the API reads it again daily, so
  certificate rollovers need nothing), or the file: *Upload metadata file* stages it as
  `config/saml-idp-metadata.xml`, checked before it can be saved (XML, an identity provider, a
  sign-on endpoint for the HTTP-Redirect binding). What it says is shown: the IdP's entity id, its
  sign-on URL, its signing certificates with their expiry — and whether it asks for signed
  requests.
- **This API at the identity provider** — the entity id and assertion consumer URL to register
  (from `PUBLIC_URL`), with copy buttons, and this API's metadata to download for IdPs that import
  it.
- **Test connection** checks it all with the unsaved settings — the uploaded file included.

The SAML library is optional: the section says so when `@node-saml/node-saml` is not installed.
See [Authentication → SAML 2.0](Authentication.md#saml-20).

## Trusted proxies and Cloudflare

`TRUST_PROXY` (*Environment* → Server) lists the values it accepts — `private`, `cloudflare`,
addresses, hop counts, `true`, `false` — each with what it trusts; the common ones fill the field
with a click. Under it the wizard shows how its own request came in — e.g.
`you 203.0.113.9 → Cloudflare 172.68.1.10 → this machine 127.0.0.1 → API` — and whom the API
takes you for with the value as set.

When Cloudflare is in front — its headers or servers on the request, or `PUBLIC_URL` resolving
to Cloudflare — and the value does not trust it (a hop count: every visitor would be a Cloudflare
server) or, in production, trusts every proxy, the field proposes `private,cloudflare` with one click, and
*Review & start* lists it. While `TRUST_PROXY` is unset the proposal is filled in (marked
*Suggested*, saved with the setup); cleared, it stays cleared for the run. A proxy on the machine
that replaces `X-Forwarded-For` instead of adding to it is pointed out too. See
[Deployment](Deployment.md#behind-cloudflare).

## JSON columns on MariaDB

MariaDB stores a `JSON` column as `LONGTEXT` with a `json_valid()` check, so Prisma reads it as
`String` and the API returned JSON as text. After *Read from the database* the wizard types those
columns `Json` (the output says which). A schema pulled before shows a notice with **Type as
Json**. MySQL's `JSON` type is a type of its own and needs nothing.

## Guards

The schema and code actions can never damage an existing system:

| Action | Runs only when |
|--------|----------------|
| `prisma generate` | a database connection is configured (`prisma.config.ts` needs it) |
| `prisma db pull` | the schema has **no** models — pulling would replace them |
| `prisma db push` | the database has **none** of the schema's tables — create-only |
| `prisma migrate deploy` | `prisma/migrations` exists |
| `rapidd build` | `@rapidd/build` is installed and the schema has models — existing files are never overwritten |

A fresh schema (no models yet) follows the database: its datasource provider switches to `mysql`
for a MySQL / MariaDB URL. A schema with models for another database is a real mismatch and is
reported instead.

Code is generated per component (`--only model`, `--only route`, `--only acl`) for the selected
models. `src/config/acl.ts` is only written while it has no entry — once it has, it is your code
and the build leaves it alone. An older `@rapidd/build` that takes one model per run is driven
model by model.

Indexes are only ever added — never dropped or changed — and only the `CREATE INDEX` statements
Prisma generates for them run: a diff with anything else is refused.

Row-level security changes run with `DATABASE_URL_ADMIN` when set (changing a table's security
needs its owner), in one transaction — or as a migration, when the project has `prisma/migrations`. Their SQL is generated on the server from names checked
against the schema — the browser only describes the policy.

The first user can only be created while the user table is **empty**. `npm run create-user` adds
one at any time, from the terminal.

## Where the configuration goes

- The env file: `ENV_FILE` if set (in the real environment), else `.env` in the project. Written
  with owner-only permissions (`0600`).
- Config files in `config/`, readable (`0644`) — they hold no secrets: credentials of services
  are `${NAME}` references, their values go to the env file.
- Every file is written atomically; the previous version is kept as `.bak` (git-ignored).
- Existing env lines are updated in place — comments, order and formatting stay. New settings go
  under their `# ── Section` heading inside their `# ══ GROUP` banner, created where
  `.env.example` has them when missing — a wizard-written file has the same structure.
- Values are quoted only as far as needed, so `dotenv` reads back exactly what you entered
  (passwords with `#` or quotes, filters with quotes, multi-line keys).
- The real environment always wins over the file (dotenv's rule) — the wizard tells you when a
  setting is set there.

## Containers and orchestrators

The Docker image keeps the env file on a volume — `ENV_FILE=/app/data/.env`, `VOLUME /app/data` —
so a configuration written by the wizard survives redeploys:

```bash
docker run -p 3000:3000 -v my-api-data:/app/data my-api
docker logs <container>          # shows the wizard link with its setup password
```

Put `config/` on a volume too when you edit services, rate limits or RLS variables in a container
— or bake the files into the image.

While the wizard runs, `/health` answers `200 {"status":"setup"}` (the container is alive) and
`/health/ready` answers `503` (no traffic is routed to it).

With Kubernetes, compose or a secret store, configure through the environment instead: run the
wizard once (locally or in a throwaway container), take *Review & start* → **Export**
(Kubernetes Secret / compose), commit the `config/*.json` files, and set `SETUP_WIZARD=off` so a
missing variable fails the rollout loudly.

## Security

- **Setup password** — random per start, printed to the console only, never to log files; or
  your own in `SETUP_PASSWORD` (≥ 16 characters) when a script drives the setup. The link
  `/setup?password=…` exchanges it for an `HttpOnly`, `SameSite=Strict` session cookie and
  redirects, so the password leaves the address bar and history. Without the link, the page asks
  for it.
- **No cross-site requests** — API calls with the cookie also need the `X-Rapidd-Setup` header,
  which no other site can send.
- **Scripted installs** — `Authorization: Bearer <setup password>` against `/setup/api/*`.
- **Brute force** — 10 wrong passwords lock the client out for 15 minutes.
- **Strict page** — `Content-Security-Policy` with a per-response nonce, no external resources
  (works offline), `frame-ancestors 'none'`, `Referrer-Policy: no-referrer`, `Cache-Control: no-store`.
  Only the logo (`/setup/assets/logo.png`) is served without the password.
- **Secrets stay on the server** — the page receives masked values; *Show* fetches one on request.
- **Service tests** are sent once from the server, without retries, with a 10 s timeout; secret
  query values are masked in what the page shows.
- The wizard warns when it is reached over unencrypted HTTP from another machine — prefer
  `ssh -L 3000:localhost:3000` or running it locally.
- It exists only while the API cannot start, with `SETUP_WIZARD=on`, or during `npm run setup` —
  a running API serves no setup routes at all.

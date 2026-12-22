# Getting Started

From an empty folder to a running API. Three commands and a page in your browser.

## Prerequisites

- **Node.js** `^22.12` or `>=24` — i.e. Node 22 LTS (22.12+) or 24+. Node 20 reached
  end-of-life on 2026-04-30 and is no longer supported. The 22.12 floor comes from Prisma 7,
  which uses `require(esm)` — unflagged only from Node 22.12; older 22.x patch releases won't
  run Prisma's client.
- **PostgreSQL** or **MySQL/MariaDB** database
- Tables in it, or none yet: Rapidd reads an existing database, or creates the tables from a schema
  you write

## Installation

Rapidd scaffolds its framework code **into your project** (it is a template, not an
installed library): the base classes (`src/orm`, `src/core`, `src/plugins`, `src/app.ts`, …)
live in your repo, and the build tool generates your models, routes, and config alongside
them. Create a project with:

```bash
mkdir my-project && cd my-project
npx @rapidd/core create-project && npm install
```

> Why scaffolded and not `npm install @rapidd/core`? Generated models import the base
> `Model` relatively (`../orm/Model`) and `main.ts` imports `./src/app`, so the framework
> source must live in your project. `create-project` copies it in; commit the result.

## Setup

Start the project — it has no configuration yet, so the **setup wizard** opens instead of the API:

```bash
npm run dev
```

```
  Rapidd is not configured yet — the setup wizard is running.
    · DATABASE_URL: Required
    · prisma/client: The Prisma client has not been generated

  Open:  http://localhost:3000/setup?password=gTnAefocsLsR71LKcxWXKP_DzJIDZlXj
```

Open the link and walk through it: enter and test the database connection, read the schema from
an existing database (or create the tables from your schema), generate the Prisma client and the
models / routes / ACL, create the first user, review, and **Save and start the API** — the API
starts right away in the same process. See [Setup Wizard](Setup.md) for everything it covers.

<details>
<summary>The same steps by hand</summary>

### 1. Configure your database

`create-project` scaffolds a `.env.example` documenting every supported variable. Copy it and
set your database URL:

```bash
cp .env.example .env
```

```env
DATABASE_URL="postgresql://user:password@localhost:5432/mydb?schema=public"
```

For MySQL/MariaDB:

```env
DATABASE_URL="mysql://user:password@localhost:3306/mydb"
```

> **Prisma 7 note:** the connection URL lives in `prisma.config.ts` (already wired to
> `env("DATABASE_URL")`), and the `datasource` block in `prisma/schema.prisma` has only a
> `provider` — no `url` line. `prisma db pull` produces the correct format automatically.
>
> **MySQL / MariaDB by hand:** the project starts with `provider = "postgresql"` in
> `prisma/schema.prisma`; set it to `"mysql"` before `prisma db pull`, which otherwise stops with
> P1013. The setup wizard switches it for you.

### 2. Pull your database schema

```bash
npx prisma db pull
```

This generates `prisma/schema.prisma` from your existing database. Rapidd reads this schema to understand your models, relationships, and field types.

> Starting from an empty database instead? Write your `prisma/schema.prisma` by hand and
> run `npx prisma db push` to create the tables, then continue below.

### 3. Generate the Prisma client

```bash
npx prisma generate
```

### 4. Build routes and models

```bash
npx rapidd build
```

This generates:
- `src/models/*.ts` - Model subclasses for each table
- `routes/api/v1/*.ts` - REST routes (GET, POST, PATCH, DELETE) for each model
- `src/config/acl.ts` - Access control configuration (if not already present); credential columns
  (password hashes, secrets, tokens) are omitted from responses by default

- `src/models/schema-types.ts` - Your schema as types; the only file that is written again each time

### 5. Create the first user

```bash
npm run create-user -- email=anna@example.com
```

It prints a generated password, once. Without fields, it lists the ones your user table has. To set the
password yourself, add `--password-stdin` and pass it through standard input.

### 6. Start the development server

```bash
npm run dev
```

</details>

> **You don't need to write an entry point.** `create-project` already scaffolded `main.ts` in
> your project root. It loads `.env`, serves the setup wizard while the API cannot start, then
> builds the Fastify app via `buildApp()`, listens on the `PORT` / `HOST` from your environment,
> and exits non-zero if boot fails. Edit it only if you need custom bootstrap logic.

Your API is now running. Every table in your database has REST endpoints:

```
GET    /api/v1/users          # List users (paginated)
GET    /api/v1/users/:id      # Get single user
POST   /api/v1/users          # Create user
PATCH  /api/v1/users/:id      # Update user
DELETE /api/v1/users/:id      # Delete user
```

## Project Structure

After setup, your project should look like this:

```
my-project/
  prisma/
    schema.prisma           # Database schema (generated by prisma db pull)
  src/
    config/
      acl.ts                # Access control rules (edit this)
      rls.ts                # RLS context function (edit this)
    middleware/
      model.ts              # CRUD hooks (edit this; import it in main.ts)
    models/
      Users.ts              # Generated model subclass
      Posts.ts              # Generated model subclass
      ...
    orm/
      Model.ts              # Base model (from rapidd)
      QueryBuilder.ts       # Query builder (from rapidd)
    plugins/                # Fastify plugins (from rapidd)
    core/                   # Core utilities (from rapidd)
    auth/                   # Auth, identity providers, session stores (from rapidd)
    utils/                  # ApiClient, Logger
    app.ts                  # App factory
  routes/
    api/v1/
      users.ts              # Generated REST routes
      posts.ts              # Generated REST routes
      ...
  locales/
    en_US.json              # English translations
    de_DE.json              # German translations
    ...
  config/
    app.json                # Other systems you call, languages
  test/
    api.test.ts             # Tests every project starts with
    helper.ts               # Requests as a user of your choice
  docs/rapidd/              # This documentation
  AGENTS.md                 # The project, explained to AI assistants
  .env                      # Environment variables
  main.ts                   # Entry point
  package.json
  tsconfig.json
```

## What Gets Auto-Detected

Rapidd reads your Prisma schema and automatically configures:

| Feature | How It's Detected |
|---------|-------------------|
| **User table** | Tables named `users`, `user`, `accounts`, etc. |
| **Password field** | Fields named `password`, `hash`, `passwd`, `passwordHash` |
| **Identifier fields** | Unique string fields like `email`, `username` |
| **Keys** | `@id` / `@@id` — or a model's `@unique` / `@@unique` when it has none; composite keys of any length (`a~b~c` in URLs) |
| **Relations** | Prisma `@relation` directives |
| **Database provider** | From `DATABASE_URL` prefix (`postgresql://` or `mysql://`) |
| **RLS support** | PostgreSQL: on. MySQL and MariaDB have no row-level security |

## Quick Test

After starting the server, test your API:

```bash
# List all records from a table
curl http://localhost:3000/api/v1/users

# Get a single record
curl http://localhost:3000/api/v1/users/1

# Create a record
curl -X POST http://localhost:3000/api/v1/users \
  -H "Content-Type: application/json" \
  -d '{"name": "John", "email": "john@example.com"}'

# Filter records
curl "http://localhost:3000/api/v1/users?q=name=%25John%25"

# Include relations
curl "http://localhost:3000/api/v1/users?include=posts"
```

## Tests

```bash
npm run typecheck    # names and types, the whole project
npm test             # the tests in test/
```

Four tests are there from the start: the API reaches its database, every route file loads, no route
answers without sign-in, and every table has access rules.

A test of your own signs in as someone and calls the API. No server has to run:

```typescript
// test/tasks.test.ts
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { database, needsTestDatabase, resetDatabase, signInAs } from './helper';

before(resetDatabase); // every run starts with empty tables

test('a user sees only their own tasks', needsTestDatabase, async () => {
    await database.users.create({ data: { email: 'anna@example.com', password: '-' } });
    const anna = await signInAs({ email: 'anna@example.com' });
    const { status, body } = await anna.get('/api/v1/tasks');
    assert.equal(status, 200);
    assert.ok(body.data.every((task: any) => task.assignee_id === anna.user.id));
});
```

Tests that write need a database of their own. Create an empty one, put its address into `.env` as
`TEST_DATABASE_URL`, and run `npm run test:db` to create the tables. Tests marked `needsTestDatabase` are
skipped until then, and nothing in `test/helper.ts` writes to the database of the API.

## Adding Authentication

If your database has a user table with a password field, authentication is automatically enabled. See [Authentication](Authentication.md) for details.

Login endpoint:
```bash
curl -X POST http://localhost:3000/auth/login \
  -H "Content-Type: application/json" \
  -d '{"user": "john@example.com", "password": "secret"}'
```

Response:
```json
{
  "user": { "id": 1, "name": "John", "email": "john@example.com" },
  "accessToken": "eyJhbG...",
  "refreshToken": "eyJhbG..."
}
```

Company directory or single sign-on instead (or in addition)? Add a provider with env vars — no code:

```env
AUTH_PROVIDERS=ldap,local                 # Active Directory first, local accounts as fallback
LDAP_URL=ldaps://dc1.corp.example.com
LDAP_BIND_DN=CN=svc-api,OU=Service Accounts,DC=corp,DC=example,DC=com
LDAP_BIND_PASSWORD=...
LDAP_SEARCH_BASE=DC=corp,DC=example,DC=com
```

OpenID Connect (Entra ID, Keycloak, Okta, ...) and WebDAV work the same way — see [Authentication](Authentication.md).

## Running in production

`main.ts` starts the server with `startServer()`: `/health` and `/health/ready` for probes, graceful shutdown on `SIGTERM`, a request id on every response and log line. See [Deployment & Production](Deployment.md).

## Generated Route Structure

Rapidd generates three types of route files:

**Standalone routes** (e.g., `routes/api/v1/tag.ts`) - Standard CRUD for a model.

**Parent routes** (e.g., `routes/api/v1/post/index.ts`) - CRUD for a parent model that has sub-routes registered under `/:id/`.

**Sub-routes** (e.g., `routes/api/v1/post/_comment.ts`) - CRUD for a child model scoped to a parent via `/:id/comment/`. Files prefixed with `_` are loaded as sub-routes by the parent's index file.

All generated routes set the model instance on `request.model` in the `preHandler` hook
(with `strictWrites: true`) and use `request.parseListQuery()` for query parsing. Handlers
don't need `try/catch` — thrown errors propagate to the framework's global error handler,
which translates them and maps Prisma errors to HTTP responses.

## Using Models outside an HTTP request

Inside a route the framework has already loaded the Prisma DMMF. In a **standalone script**
(seed, cron, one-off), await it before the first model call, and disconnect at the end:

```typescript
import 'dotenv/config';
import { initializeDMMF, disconnectAll } from './src/core/prisma';
import { createSystemUser } from './src/core/user';
import { Users } from './src/models/Users';

async function main() {
    await initializeDMMF();                 // required before any model op in a script
    const admin = { user: createSystemUser() };  // bypasses ACL for trusted internal work
    await new Users(admin).create({ /* ... */ });
    await disconnectAll();
}

main();
```

Notes for direct Model use: `Decimal` columns come back as Prisma `Decimal` objects (use
`Number(x)` / `String(x)`; they JSON-serialize to number strings at the HTTP edge);
`count("status=active")` and `count({ status: 'active' })` take the filter directly (not wrapped as `{ q }`);
and `getMany` defaults `totalResults: true` (pass `false` for the `hasMore` cursor shape).
`getMany({ where })` adds a server-side Prisma `where` (AND-ed with the client filter and the
ACL — never pass unparsed client input there); `q` may also be an object of field equality
conditions (`{ courseId: '5' }`, parsed by field type). `model.parseKey('courseId', '5')` parses a
URL segment the way ids are parsed.

`upsertMany` reports `created`, `updated`, `skipped` (new rows the bulk insert dropped on a
unique conflict) and `failed`/`totalFailed`. On PostgreSQL each record's failure is contained by a
savepoint, so the report matches what commits; a repeated key within one batch updates the row
the batch created; deadlocks and serialization conflicts fail the whole call.

## Architecture & Updates

Rapidd is a **vendored framework**, not an installed library. It's worth understanding this
before you build something long-lived on it, because it's the first question that matters for
maintenance.

**What lives where after `create-project`:**

- The **entire framework source** — `src/orm`, `src/plugins`, `src/auth`, `src/core`,
  `src/utils`, `src/app.ts` — is copied into *your* repository. Commit it. You can read and
  edit any of it.
- `@rapidd/core` is **not** a runtime dependency of your project. Check your generated
  `package.json`: the only Rapidd package there is `@rapidd/build`, and it's a
  **devDependency** — its sole job is to (re)generate `src/models/*` and `routes/api/v1/*`
  from your Prisma schema when you run `npx rapidd build`.

**What this buys you:** total ownership. There is no hosted service, no framework runtime you
can't step into, no magic you can't `grep`. If the auth flow doesn't fit your needs, you edit
`src/auth`. Nothing is off-limits.

**The trade-off — how updates work:** because the framework lives in your repo rather than in
`node_modules`, **`npm update` does not upgrade the framework**. When a new `@rapidd/core`
release fixes a bug or a security issue in, say, the auth layer, existing projects do **not**
receive it automatically. Each project is effectively forked from the framework at scaffold
time. To adopt upstream framework changes you have two options:

1. **Diff against a fresh scaffold** (recommended for core changes). In a scratch directory,
   run `npx @rapidd/core@latest create-project`, then diff its `src/` against yours and apply
   the deltas to the files you haven't customized:
   ```bash
   mkdir /tmp/rapidd-next && cd /tmp/rapidd-next
   npx @rapidd/core@latest create-project
   # compare framework source only (your models/routes/config are yours):
   diff -ruN /tmp/rapidd-next/src/orm    /path/to/your-project/src/orm
   diff -ruN /tmp/rapidd-next/src/plugins /path/to/your-project/src/plugins
   diff -ruN /tmp/rapidd-next/src/auth   /path/to/your-project/src/auth
   ```
2. **Bump `@rapidd/build`** and re-run `npx rapidd build` to pick up code-generation
   improvements (new route/model output). This upgrades *generated* code, not the vendored
   framework source.

**Keeping upgrades painless:** prefer the extension points over editing framework internals,
so future diffs stay small. Put access rules in `src/config/acl.ts`, business logic in
`src/middleware/model.ts` (imported from `main.ts`), RLS wiring in `src/config/rls.ts`, and app configuration in
`config/app.json` — these are yours by design and `create-project` never overwrites them.
Reserve edits to `src/orm`, `src/plugins`, and `src/auth` for cases the hooks genuinely can't
cover, and keep them localized. Watch the [releases](https://github.com/MertDalbudak/rapidd/releases)
and [CHANGELOG](https://github.com/MertDalbudak/rapidd/blob/master/CHANGELOG.md) so you know
when a security-relevant framework change lands.

## Next Steps

- [Make It Yours](Make-It-Yours.md) - Change and extend what was generated
- [Scenarios](Scenarios.md) - Setups for common kinds of projects
- [Configuration](Configuration.md) - All environment variables and config options
- [Query API](Query-API.md) - Filtering, sorting, pagination, and field selection
- [Access Control](Access-Control.md) - Restrict who can read/write/delete
- [Model Middleware](Model-Middleware.md) - Add business logic hooks

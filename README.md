<img width="64" height="64" alt="logo" src="https://github.com/user-attachments/assets/706dd13b-212c-4076-b4d7-94dec4001a06" />

# Rapidd

**A REST API from your database, in a TypeScript project you own.**

[![npm](https://img.shields.io/npm/v/@rapidd/core?color=cb3837&logo=npm&logoColor=white)](https://www.npmjs.com/package/@rapidd/core)
[![TypeScript](https://img.shields.io/badge/TypeScript-6.x-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Fastify](https://img.shields.io/badge/Fastify-5.x-000000?logo=fastify&logoColor=white)](https://fastify.dev/)
[![Prisma](https://img.shields.io/badge/Prisma-7.x-2D3748?logo=prisma&logoColor=white)](https://www.prisma.io/)
[![License: ISC](https://img.shields.io/badge/License-ISC-blue.svg)](LICENSE)
[![CI](https://github.com/MertDalbudak/rapidd/actions/workflows/ci.yml/badge.svg)](https://github.com/MertDalbudak/rapidd/actions/workflows/ci.yml)

Point Rapidd at a PostgreSQL, MySQL or MariaDB database, and every table gets an endpoint with
filtering, relations, sign-in and access rules. The code is generated into your repository. You
change the parts that are special about your project and leave the rest alone.

```
GET /api/v1/posts?q=status=published,author.name=%erika%&include=author&sort=id:desc&limit=10
```

---

## Up and running

```bash
mkdir my-api && cd my-api
npx @rapidd/core create-project && npm install
npm run dev
```

The console prints a link to a setup page in your browser. There you connect the database, let
Rapidd read its tables, generate the code, choose how people sign in and create the first user.
Press **Save and start the API**, and it is running.

You need Node.js 22.12+ or 24+, and a database: an existing one, or an empty one that Rapidd
fills from your schema.

> **[Getting Started](https://github.com/MertDalbudak/rapidd/wiki/Getting-Started)** walks through it step by step, also without the browser.

---

## Make it yours

Everything has a place where you change it. The bigger the change, the further down this list you go:

| You want to… | You touch |
|---|---|
| change a limit, a language, a connection | `.env`, `config/`, `locales/` (no code) |
| decide who sees and changes which records | `src/config/acl.ts` |
| do something before or after a record is read or written | `src/middleware/model.ts` |
| give a model methods of its own | `src/models/Posts.ts` |
| add, change or remove an endpoint | `routes/` (a file's path is its URL) |
| add a Fastify plugin | `main.ts` |
| let people sign in another way | `src/config/auth.ts` |
| change how the framework itself works | `src/`, it's in your repository |

`npx rapidd build` only adds files that are missing. What you changed stays as you left it. A table
you add later needs a rule of its own in `acl.ts`; `ACL_DEFAULT=deny` keeps it closed until then.

**Who may see what.** A rule returns `true`, `false`, or a filter that is added to every query:

```typescript
// src/config/acl.ts
posts: {
    getAccessFilter: (user) => ({ OR: [{ author_id: user.id }, { status: 'published' }] }),
    getUpdateFilter: (user) => ({ author_id: user.id }),
    getOmitFields: () => ['internal_notes'],
},
```

**Something of your own on every write:**

```typescript
// src/middleware/model.ts
modelMiddleware.use('before', 'create', async (ctx) => {
    ctx.data = { ...ctx.data, author_id: ctx.user?.id };
    return ctx;
}, 'posts');
```

**An endpoint next to the generated ones.** It follows the same access rules:

```typescript
// src/models/Posts.ts
async publish(id: string) {
    return this.update(id, { status: 'published', published_at: new Date() });
}

// routes/api/v1/posts.ts → POST /api/v1/posts/7/publish
fastify.post('/:id/publish', async (request) => {
    const { id } = request.params as { id: string };
    return (request.model as Posts).publish(id);
});
```

> **[Make It Yours](https://github.com/MertDalbudak/rapidd/wiki/Make-It-Yours)** goes through every step, with an example for each.

---

## Mistakes show early

Your tables, fields and relations are types. A misspelled one is marked in your editor, in access
rules, hooks and model calls:

```typescript
await posts.getMany({ include: 'autor' });   // compile error: did you mean "author"?
```

`npm test` works from the first day. It checks that every route loads, that none answers without
sign-in, and that every table has access rules. For your own tests, sign in as anyone and call the API:

```typescript
const anna = await signInAs({ email: 'anna@example.com' });
const { status, body } = await anna.get('/api/v1/posts');
```

A client that writes `?status=done` instead of `?q=status=done` gets an error that says so, not every
record.

**Working with an AI assistant?** Each project has an `AGENTS.md` that explains it, and this
documentation in `docs/rapidd/`, in the version you use.

---

## Fits your project

| Your situation | What you do |
|---|---|
| A database that has grown for years | Connect it. Any key names, composite keys and tables without an `id` work as they are |
| An internal tool with company accounts | `AUTH_PROVIDERS=ldap` for Active Directory, `oidc` or `saml` for single sign-on |
| One product, many customers | A tenant filter in `acl.ts`. On PostgreSQL, the setup page can have the database enforce it too, with a rule proposed for every table |
| Customers who bring their own sign-in | One provider per customer in `src/config/auth.ts` |
| Public data, no accounts | `AUTH_PROVIDERS=none`, and rules that say what everyone may read |
| A web or mobile app | Tokens in the response, or `AUTH_STRATEGIES=cookie` for httpOnly cookies |
| Other systems to talk to | Describe them in `config/app.json` and call them with `ApiClient` |
| Jobs and scripts | Use the same models without HTTP |

> **[Scenarios](https://github.com/MertDalbudak/rapidd/wiki/Scenarios)** shows the setup for each.

---

## Use only what you need

The parts don't depend on each other. Leave out what your project doesn't need:

| Part | Without it |
|---|---|
| Sign-in | `AUTH_PROVIDERS=none` |
| Rate limiting | `RATE_LIMIT_ENABLED=false` |
| Redis | Don't set it. Sessions and limits stay in memory, which is enough for one instance |
| Row-level security | Off until you set it up |
| Health endpoints | `HEALTH_ENABLED=false` |
| Log files | `LOG_DIR=` (console only) |
| File uploads, ApiClient | Not active until you use them |
| LDAP, SAML | You install their packages only if you use them |
| A table's endpoint | Empty its route file |

Mail, queues and payments are not included on purpose. Use the library you already like.

---

## What the generated API can do

```
GET /api/v1/posts?q=status=published,title=%typescript%       filter, also with OR(...) and AND(...)
GET /api/v1/posts?q=created_at=after:2026-01-01               dates, numbers, lists, null
GET /api/v1/posts?include=author,comments.user                relations
GET /api/v1/posts?fields=id,title,author.name                 only these fields
GET /api/v1/posts?sort=created_at:desc&limit=10&offset=20     sorting and pages
```

`POST`, `PATCH` and `DELETE` work as you'd expect, and one request can write related records too.
Access rules hold everywhere: in filters, relations, selected fields and nested writes.
[Query API](https://github.com/MertDalbudak/rapidd/wiki/Query-API)

**Sign-in** is on as soon as there is a user table. People sign in with your own accounts, LDAP /
Active Directory, OpenID Connect (Entra ID, Keycloak, Okta, …), SAML 2.0 or WebDAV, alone or
combined. Sessions can be ended at any time.
[Authentication](https://github.com/MertDalbudak/rapidd/wiki/Authentication)

**Also there when you want it:** [file uploads](https://github.com/MertDalbudak/rapidd/wiki/File-Uploads),
an [HTTP client](https://github.com/MertDalbudak/rapidd/wiki/ApiClient) for other APIs,
[rate limits](https://github.com/MertDalbudak/rapidd/wiki/Rate-Limiting), and messages in
[10 languages](https://github.com/MertDalbudak/rapidd/wiki/Internationalization-(i18n)).

---

## Going live

```bash
npm run build && npm start
# or
docker build -t my-api . && docker run -p 3000:3000 --env-file .env my-api
```

```env
NODE_ENV=production
JWT_SECRET=...                       # 32+ random characters; the server won't start without them
JWT_REFRESH_SECRET=...
ALLOWED_ORIGINS=app.example.com
TRUST_PROXY=private                  # the proxy in front of the API
REDIS_URL=rediss://cache.example.com # for more than one instance
```

Security headers, strict CORS, rate limits, health checks, request ids and a graceful shutdown are
already on. [Deployment](https://github.com/MertDalbudak/rapidd/wiki/Deployment-&-Production) has
Docker Compose, nginx, Kubernetes and a checklist.

---

## You own the code

`create-project` copies the framework into your repository. There is no hosted service, and
nothing hidden in `node_modules` that you can't read or change.

The other side of this: `npm update` doesn't update the framework in your project. You take over
new versions by comparing them with a fresh project. That stays easy as long as your changes are
in the places listed under [Make it yours](#make-it-yours).
[How updates work](https://github.com/MertDalbudak/rapidd/wiki/Getting-Started#architecture--updates)

| Package | What it is |
|---|---|
| [`@rapidd/core`](https://www.npmjs.com/package/@rapidd/core) | The framework and the command that creates a project |
| [`@rapidd/build`](https://www.npmjs.com/package/@rapidd/build) | Generates models, routes and access rules from your Prisma schema |

### How it compares

| | Rapidd | Hasura | PostgREST | Supabase | Strapi |
|---|:---:|:---:|:---:|:---:|:---:|
| Full source code ownership | ✓ | — | — | — | ✓ |
| Schema-first (no UI) | ✓ | ✓ | ✓ | ✓ | — |
| REST API | ✓ | partial | ✓ | ✓ | ✓ |
| Multiple database engines | ✓** | ✓ | — | — | ✓ |
| Built-in auth | ✓ | — | — | ✓ | ✓ |
| Per-model ACL | ✓ | ✓ | — | — | ✓ |
| Row-level security | ✓* | ✓ | ✓ | ✓ | — |
| Before/after middleware | ✓ | — | — | — | ✓ |
| Custom routes alongside generated | ✓ | — | — | ✓ | ✓ |
| No vendor dependency | ✓ | ✓ | ✓ | — | ✓ |

<sub>* PostgreSQL only. Everything else works on PostgreSQL and MySQL/MariaDB.</sub><br>
<sub>** PostgreSQL and MySQL/MariaDB — one database per app, not several at once.</sub>

---

## Documentation

| I want to… | |
|---|---|
| start | [Getting Started](https://github.com/MertDalbudak/rapidd/wiki/Getting-Started) · [Setup Wizard](https://github.com/MertDalbudak/rapidd/wiki/Setup) |
| adapt it to my project | [Make It Yours](https://github.com/MertDalbudak/rapidd/wiki/Make-It-Yours) · [Scenarios](https://github.com/MertDalbudak/rapidd/wiki/Scenarios) · [Model Middleware](https://github.com/MertDalbudak/rapidd/wiki/Model-Middleware) |
| control who gets in, and what they see | [Authentication](https://github.com/MertDalbudak/rapidd/wiki/Authentication) · [Access Control](https://github.com/MertDalbudak/rapidd/wiki/Access-Control-(ACL)) · [Row-Level Security](https://github.com/MertDalbudak/rapidd/wiki/Row%E2%80%90Level-Security-(RLS)) |
| call the API | [Query API](https://github.com/MertDalbudak/rapidd/wiki/Query-API) |
| look up a setting | [Configuration](https://github.com/MertDalbudak/rapidd/wiki/Configuration) · [`.env.example`](.env.example) |
| go live | [Deployment](https://github.com/MertDalbudak/rapidd/wiki/Deployment-&-Production) · [Rate Limiting](https://github.com/MertDalbudak/rapidd/wiki/Rate-Limiting) |

---

Issues and pull requests are welcome: [open an issue](https://github.com/MertDalbudak/rapidd/issues).

[ISC](LICENSE) · Built by [Mert Dalbudak](https://github.com/MertDalbudak)

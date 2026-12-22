# Make It Yours

A generated API covers what every project needs. This page is about the rest: the rules, side
effects and endpoints that only your project has.

Every kind of change has its place. They are listed here from small to large. Start at the top
and stop at the first one that does the job.

| Step | You touch | For |
|---|---|---|
| [1. Settings](#1-settings) | `.env`, `config/`, `locales/` | connections, limits, languages |
| [2. Access rules](#2-access-rules) | `src/config/acl.ts` | who sees and changes what |
| [3. Hooks](#3-hooks) | `src/middleware/model.ts` | something before or after a record is read or written |
| [4. Models](#4-models) | `src/models/` | methods of your own |
| [5. Endpoints](#5-endpoints) | `routes/` | new, changed or removed URLs |
| [6. Plugins](#6-plugins) | `main.ts` | anything from the Fastify world, and uploads |
| [7. Sign-in](#7-sign-in) | `src/config/auth.ts` | other ways to log in, checks at login |
| [8. The framework](#8-the-framework-itself) | `src/` | when nothing above fits |

**Your changes are safe.** `npx rapidd build` only writes files that don't exist yet. Models, routes
and access rules you have edited are never overwritten, so you can add a table and run it again
at any time. The new table gets a model and an endpoint. Its access rule is yours to write: until
there is one, every signed-in user can reach the table, or nobody with `ACL_DEFAULT=deny`.

**Mistakes show early.** The names of your tables, fields and relations are types. Write `getMany({ include:
'autor' })`, and your editor marks it. `npm run typecheck` checks the whole project, and
[`npm test`](Getting-Started.md#tests) tells you when a route answers without sign-in or a table has no rule.

**You work with an AI assistant?** Every project has an `AGENTS.md` that explains it to one: where things
go, the commands, the usual mistakes. Add what is special about your project. This documentation is in
`docs/rapidd/`, in the version your project was made with.

The examples use a `posts` table with `title`, `status`, `published_at` and `author_id`.

---

## 1. Settings

Most behavior is a setting. `npm run setup` opens the [setup page](Setup.md), which shows every one of
them with its current value and an explanation. The same settings are in:

- **`.env`**: connections, sign-in, limits, logging. [All variables](Configuration.md)
- **`config/rate-limit.json`**: how often a path may be called. [Rate Limiting](Rate-Limiting.md)
- **`config/app.json`**: other systems your app calls, languages, and which kind of sign-in a path accepts. [Configuration](Configuration.md#configappjson)
- **`locales/`**: every message the API sends. Edit a text, or add a language as a new file. [Internationalization](Internationalization.md)

## 2. Access rules

`src/config/acl.ts` has an entry per table. A rule gets the signed-in user and returns `true` (all
records), `false` (none), or a filter:

```typescript
posts: {
    canCreate: (user) => user.id != null,
    getAccessFilter: (user) => ({ OR: [{ author_id: user.id }, { status: 'published' }] }),
    getUpdateFilter: (user) => ({ author_id: user.id }),
    getDeleteFilter: (user) => user.is_admin === true,
    getOmitFields: () => ['internal_notes'],
},
```

`user` is your own row from the user table, or what the identity provider says about the person. Roles
in a column, a separate table, directory groups: use whatever you have. The rules apply
everywhere a record can turn up, including relations and filters.

[Access Control](Access-Control.md) has all six rules with examples.

## 3. Hooks

A hook runs before or after a record is read or written, whichever endpoint it came through. Put
yours in `src/middleware/model.ts`:

```typescript
import { modelMiddleware } from '../core/middleware';
import { ErrorResponse } from '../core/errors';

// Every new post belongs to whoever creates it
modelMiddleware.use('before', 'create', async (ctx) => {
    ctx.data = { ...ctx.data, author_id: ctx.user?.id };
    return ctx;
}, 'posts');

// A rule of your business
modelMiddleware.use('before', 'update', async (ctx) => {
    if (ctx.data?.title === '') throw new ErrorResponse(400, 'title_required');
    return ctx;
}, 'posts');

// Tell someone, once the record is saved
modelMiddleware.use('after', 'create', async (ctx) => {
    await notifyEditors(ctx.result);
    return ctx;
}, 'posts');
```

Leave out the last argument and the hook runs for every table.
[Model Middleware](Model-Middleware.md) has more to copy: soft delete, timestamps, audit log, caching.

## 4. Models

When something has a name in your project, give it a method. `src/models/Posts.ts` is yours:

```typescript
export class Posts extends Model<'posts'> {
    constructor(options?: ModelOptions) {
        super('posts', options);
    }

    static override QueryBuilder = new QueryBuilder('posts');

    async publish(id: string) {
        return this.update(id, { status: 'published', published_at: new Date() });
    }
}
```

`publish` goes through `update`, so the access rules and hooks for updates apply to it too. You can
also override the built-in methods (`get`, `getMany`, `create`, `update`, `upsert`, `upsertMany`,
`delete`, `count`) and call `super` for the original.

## 5. Endpoints

A file in `routes/` is an endpoint. Its path is its URL:

| File | URL |
|---|---|
| `routes/api/v1/posts.ts` | `/api/v1/posts` |
| `routes/api/v1/stats.ts` | `/api/v1/stats` |
| `routes/api/v2/posts.ts` | `/api/v2/posts` |
| `routes/webhooks/billing.ts` | `/webhooks/billing` |

**Add to a generated endpoint.** The generated file is yours to edit. `request.model` is ready to use:

```typescript
// routes/api/v1/posts.ts → POST /api/v1/posts/7/publish
fastify.post('/:id/publish', async (request) => {
    const { id } = request.params as { id: string };
    return (request.model as Posts).publish(id);
});
```

**Set what clients may not.** `request.model` acts for the user, so it doesn't write fields that
`getWritableFields` leaves out. Check who may do this, then write with the system user:

```typescript
// routes/api/v1/posts.ts → POST /api/v1/posts/7/approve, with approved_at not writable for clients
fastify.post('/:id/approve', async (request) => {
    const { id } = request.params as { id: string };
    if (!request.user!.is_editor) throw new ErrorResponse(403, 'no_permission');
    await request.model!.get(id); // throws unless this user may see the post
    await new Posts({ user: createSystemUser() }).update(id, { approved_at: new Date() });
    return request.model!.get(id); // read as the user: the system user sees hidden fields too
});
```

**Add a new one.** Create the file, and it is loaded at the next start:

```typescript
// routes/api/v1/stats.ts → GET /api/v1/stats
import type { FastifyPluginAsync } from 'fastify';
import { Posts } from '../../../src/models/Posts';

const stats: FastifyPluginAsync = async (fastify) => {
    fastify.get('/', async (request) => {
        fastify.requireAuth(request);
        const posts = new Posts({ user: request.user! });
        return {
            drafts: await posts.count('status=draft'),
            published: await posts.count('status=published'),
        };
    });
};

export default stats;
```

Pass the user to the model as above and the access rules apply. Without a user, a model has full
access. That is meant for your own jobs, not for requests.

**Remove one.** Don't delete the file, because the next `rapidd build` would write it again. Empty it:

```typescript
// Not part of the API
export default async () => {};
```

## 6. Plugins

Rapidd runs on [Fastify](https://fastify.dev/ecosystem/), so its plugins work here. Pass them in `main.ts`:

```typescript
await startServer({
    plugins: [
        requestTimer,
        [uploadPlugin, { allowedTypes: 'images', maxFileSize: 2 * 1024 * 1024 }],
    ],
    errorReporter: (error) => Sentry.captureException(error),
});
```

They are active before your routes load. One of your own is a few lines:

```typescript
// src/plugins/requestTimer.ts
import fp from 'fastify-plugin';

export default fp(async (fastify) => {
    fastify.addHook('onSend', async (_request, reply) => {
        reply.header('Server-Timing', `total;dur=${reply.elapsedTime.toFixed(1)}`);
    });
});
```

With `uploadPlugin` registered as above, a route takes files:

```typescript
const file = await request.uploadFile();
if (!file) throw new ErrorResponse(400, 'no_file_uploaded');
return { path: await file.saveTo('./uploads/avatars') };
```

[File Uploads](File-Uploads.md) · [All options of `startServer`](Configuration.md#buildapp--startserver-options)

## 7. Sign-in

Your user table, LDAP / Active Directory, OpenID Connect, SAML and WebDAV need [settings only](Authentication.md).
`src/config/auth.ts` is for everything beyond that:

```typescript
const auth: AuthConfig = {
    // Create an account at the first login through the company directory
    provision: (identity) => ({ email: identity.email, name: identity.name }),
    // Keep people out who may not sign in (anymore)
    validateUser: (user) => user.status === 'active',
};
```

If you have a login system of your own, wrap it in an object:

```typescript
const partner: AuthProvider = {
    name: 'partner',
    type: 'custom',
    async authenticate(username, password) {
        const ok = await partnerApi.verify(username, password);
        return ok ? { provider: 'partner', subject: username, email: username, groups: [], roles: [], claims: {} } : null;
    },
};

const auth: AuthConfig = { providers: [partner, { type: 'local' }] };
```

They are tried in this order. What you set in this file takes priority over the environment variables.
[Custom providers](Authentication.md#custom-providers) lists what else a provider can do.

## 8. The framework itself

The framework is in your repository too, so you can change it like any other code:

| Folder | What it does |
|---|---|
| `src/orm/` | turns requests into database queries, applies the access rules |
| `src/plugins/` | one file per part: sign-in, rate limits, security headers, responses, uploads |
| `src/auth/` | providers, sessions, tokens |
| `src/core/` | database connection, settings, errors, translations |
| `src/utils/` | logger, HTTP client |

Try steps 1 to 7 first. Changes there survive a new Rapidd version untouched, while a change in these
folders is one you compare again with every update. If you need one, keep it small and commit it
separately. See [How updates work](Getting-Started.md#architecture--updates).

---

## Leaving parts out

You don't have to use everything. Each part can be turned off, or stays inactive until you use it:

| Part | Without it |
|---|---|
| Sign-in | `AUTH_PROVIDERS=none`. Your access rules then decide what everyone may do |
| Rate limiting | `RATE_LIMIT_ENABLED=false` |
| Redis | Don't set it. Sessions and limits stay in memory, which is enough for one instance |
| Row-level security | Don't configure any variables, or set `RLS_ENABLED=false` |
| Health endpoints | `HEALTH_ENABLED=false` |
| Log files | `LOG_DIR=` with nothing after it logs to the console only |
| Setup page | `SETUP_WIZARD=off` |
| File uploads | Active once you register the plugin |
| Calls to other systems | Active once you use `ApiClient` |
| LDAP, SAML | Their packages (`ldapts`, `@node-saml/node-saml`) are installed only if you use them |

Mail, queues and payments are not included on purpose. Install the library you like and use it in a
hook or a route.

## Next

- [Scenarios](Scenarios.md): complete setups for common projects
- [Query API](Query-API.md): what clients can ask for

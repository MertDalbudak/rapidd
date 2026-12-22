# Working on this project

A REST API made with [Rapidd](https://github.com/MertDalbudak/rapidd): TypeScript, Fastify 5, Prisma 7,
PostgreSQL, MySQL or MariaDB. The framework is **not** a dependency. Its source is in `src/`, copied from
`@rapidd/core`, and belongs to this project. Every table has a generated model and a generated route.

Rapidd is not widely known, so **don't guess its API. Read [docs/rapidd/](docs/rapidd/README.md)**, the
documentation in the version this project was made with (index at the end), or the source in `src/`.

## Commands

| | |
|---|---|
| `npm run dev` | start with reload; opens the setup page while something is missing |
| `npm run typecheck` | the whole project, with `test/` and `scripts/`; finds misspelled tables, fields and relations |
| `npm test` | the tests in `test/`, no running server needed |
| `npm run test:db` | create the tables in `TEST_DATABASE_URL`, for tests that write |
| `npx prisma migrate dev --name …` | after a change of `prisma/schema.prisma`: write the migration and run it |
| `npx rapidd build` | after that: the Prisma client and types, models and routes for new tables; never changes existing ones |
| `npm run create-user -- email=…` | an account, without a browser |
| `npm run setup` | the setup page for people: database, sign-in, row-level security |

**Before you say something is done: `npm run typecheck && npm test`.** Write a test for every access rule and
every route you add ([how](docs/rapidd/Getting-Started.md#tests)).

## Where things go

| For | File |
|---|---|
| tables and relations | `prisma/schema.prisma` |
| who may read, create, change and delete what | `src/config/acl.ts` |
| something before or after a record is read or written | `src/middleware/model.ts` |
| a method of a model | `src/models/<Model>.ts` |
| an endpoint | `routes/`: the path of the file is its URL |
| sign-in beyond the settings | `src/config/auth.ts` |
| Fastify plugins, start | `main.ts` |
| settings | `.env`, documented in `.env.example`; `config/*.json` |
| messages | `locales/*.json`: a key per message, in every language |

Leave `src/orm`, `src/core`, `src/plugins`, `src/auth`, `src/setup`, `src/utils` alone unless nothing above
does the job: changes there have to be merged with every new Rapidd version. Never edit
`src/models/schema-types.ts` and `prisma/client/`, they are generated.

## Rules

1. **A new table is open to every signed-in user until it has rules in `src/config/acl.ts`.** The generated ones
   allow everything as well. Write real ones together with the table.
2. **Read filters don't limit writes.** `getUpdateFilter` and `getDeleteFilter` decide which records, `canCreate`
   and `getWritableFields` what is written. If a column decides whose record it is (`owner_id`,
   `organization_id`, `is_admin`), keep it out of `getWritableFields` and set it in a hook. A relation writes its
   foreign key: in a list of your own, leave out `owner` as well as `owner_id` (`fieldsExcept` does it for you).
3. **In a route, a model gets the user:** `new Posts({ user: request.user!, strictWrites: true })`. Without a
   user it has full access, which is for jobs.
4. **`prisma` and `authPrisma` know no access rules.** In routes use models; use Prisma directly only for what
   models can't do, and filter by the user yourself.
5. **A route you add is public until it asks for a user:** `fastify.requireAuth(request)`.
6. **Don't catch errors in routes.** Throw `new ErrorResponse(400, 'key_in_locales')`; the framework translates
   it and answers.

## Recipes

**Add a table.** Edit `prisma/schema.prisma` → `npx prisma migrate dev --name add_tasks` → `npx rapidd build` →
rules in `src/config/acl.ts` → test. If the database had tables before the project and there is no
`prisma/migrations`, use `npx prisma db push` instead: `migrate dev` would want to empty it.

**The table people sign in with** is found by its name: `user(s)` or `account(s)`. For another one set
`DB_USER_TABLE=employees` in `.env`, before `npx rapidd build`.

**Access rules.** A rule returns `true` (all records), `false` (none) or a Prisma `where`:

```typescript
// src/config/acl.ts
tasks: {
    canCreate: (user, data) => user.id != null,
    getAccessFilter: (user) => ({ project: { org: { members: { some: { user_id: user.id } } } } }),
    getUpdateFilter: (user) => ({ assignee_id: user.id }),
    getDeleteFilter: () => false,
    getOmitFields: () => ['internal_note'],                          // never in a response
    getWritableFields: () => fieldsExcept('tasks', 'author_id'),     // from '../core/dmmf'; leaves out `author` too
},
```

**A hook.** What it sets is written, also fields that clients may not write:

```typescript
// src/middleware/model.ts
modelMiddleware.use('before', 'create', async (ctx) => {
    ctx.data = { ...ctx.data, author_id: ctx.user?.id };
    return ctx;
}, 'tasks');
```

**An endpoint.** Generated route files are yours to edit; `request.model` is set in them:

```typescript
// routes/api/v1/tasks.ts → POST /api/v1/tasks/7/finish
fastify.post('/:id/finish', async (request) => {
    const { id } = request.params as { id: string };
    return request.model!.update(id, { status: 'done' });
});
```

`request.model` acts for the user: a field outside `getWritableFields` is refused. For an endpoint that sets one,
check the user yourself and write with the system user, from `src/core/user`:

```typescript
// also in routes/api/v1/tasks.ts
fastify.post('/:id/claim', async (request) => {
    const { id } = request.params as { id: string };
    await request.model!.get(id);              // throws unless this user may see it
    await new Tasks({ user: createSystemUser() }).update(id, { author_id: Number(request.user!.id) });
    return request.model!.get(id);             // read as the user: the system user sees hidden fields too
});
```

```typescript
// routes/api/v1/stats.ts → GET /api/v1/stats
import type { FastifyPluginAsync } from 'fastify';
import { Tasks } from '../../../src/models/Tasks';

const stats: FastifyPluginAsync = async (fastify) => {
    fastify.get('/', async (request) => {
        fastify.requireAuth(request);
        const tasks = new Tasks({ user: request.user! });
        return { todo: await tasks.count({ status: 'todo' }) };
    });
};

export default stats;
```

**Models in code.** `getMany` returns `{ data, meta }`; ids may be strings:

```typescript
const { data } = await tasks.getMany({ q: 'status=todo,project.name=%web%', include: 'project,assignee', sortBy: 'due_at', limit: 50 });
const mine = await tasks.getMany({ where: { assignee_id: user.id } });   // a Prisma where, never from the client
const task = await tasks.get(7, 'project');                              // throws 404
await tasks.create({ title: 'New', project_id: 1 });
await tasks.update(7, { status: 'done' });
```

**A job.** `await initializeDMMF()` first, `await disconnectAll()` last, both from `src/core/prisma`. Pass
`{ user: createSystemUser() }` to models ([example](docs/rapidd/Scenarios.md#jobs-and-scripts)).

**Remove an endpoint.** Replace the content of its file with `export default async () => {};`. A deleted file is
written again by the next `rapidd build`.

## What clients send

```
GET /api/v1/tasks?q=status=todo,due_at=before:2027-01-01&include=project&fields=id,title,project.name&sort=due_at:desc&limit=10&offset=20
```

Filters go into `q`, comma means *and*: `status=todo`, `status=[todo,doing]`, `title=%word%`, `price=gt:10`,
`due_at=#NULL`, `project.name=Web`, `OR(status=todo,assignee_id=7)`. An unknown parameter, field or relation answers
400. A list is `{ data, meta }`, with `meta.total` only for `totalResults=true`. A record is the object itself.
Sign-in: `POST /auth/login` with `{ "user", "password" }`, then `Authorization: Bearer <accessToken>`.

## Usual mistakes

- **Row-level security is on** if `config/rls.json` has `rules`. Then jobs see no rows through models: use
  `authPrisma` there, also to create a new organization. After adding a table, someone has to give it a rule in
  `npm run setup` → *Row-level security*.
- **`request.user` is the user as of sign-in**, read again at every token refresh (at most a day). If losing a right has
  to count at once, call `getAuth()?.revokeUserSessions(id)` in an after-hook.
- **Tests that write** start with `before(resetDatabase)` and are marked `needsTestDatabase`; test data goes in through
  `database`. All three are in `test/helper.ts`.
- **Scripts run no hooks** unless they import `src/middleware/model`.
- **Nested writes** (`POST /projects` with `tasks: [...]`) check the access rules of `tasks`, but run only the
  hooks of `projects`. If a hook sets something in `tasks` that matters, leave `tasks` out of the writable fields of
  `projects`.
- **`Decimal` and `BigInt`** are strings in responses.
- **A composite key** is written `a~b` in URLs.
- **Passwords** are hashed with `getAuth().hashPassword()`; the API doesn't accept them as a normal field.
- **After-hooks run when the record is saved.** Throwing there doesn't undo it.

## Documentation

| Question | Page |
|---|---|
| what can clients ask for, which errors come back | [Query-API](docs/rapidd/Query-API.md) |
| access rules, also on relations and nested writes | [Access-Control](docs/rapidd/Access-Control.md) |
| hooks: soft delete, timestamps, audit log | [Model-Middleware](docs/rapidd/Model-Middleware.md) |
| models, routes, plugins, with examples | [Make-It-Yours](docs/rapidd/Make-It-Yours.md) |
| complete setups: many customers, single sign-on, public data, jobs | [Scenarios](docs/rapidd/Scenarios.md) |
| sign-in: local, LDAP, OpenID Connect, SAML, cookies | [Authentication](docs/rapidd/Authentication.md) |
| rules in PostgreSQL itself | [Row-Level-Security](docs/rapidd/Row-Level-Security.md) |
| every setting | [Configuration](docs/rapidd/Configuration.md) |
| calling other systems | [ApiClient](docs/rapidd/ApiClient.md) |
| uploads | [File-Uploads](docs/rapidd/File-Uploads.md) |
| limits per path | [Rate-Limiting](docs/rapidd/Rate-Limiting.md) |
| languages | [Internationalization](docs/rapidd/Internationalization.md) |
| going live | [Deployment](docs/rapidd/Deployment.md) |
| the setup page | [Setup](docs/rapidd/Setup.md) |

## This project

<!-- Yours: what the project is for, words its people use, decisions that are not obvious from the code -->

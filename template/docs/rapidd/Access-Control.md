# Access Control (ACL)

Who may see, create, change and delete which records, and which fields? You decide it in one file,
`src/config/acl.ts`, with an entry per model. The rules apply everywhere a record can turn up: in
lists, relations, filters and nested writes.

A new project starts with rules that let every signed-in user do everything, with passwords and
tokens hidden. Go through the file before you go live.

## `src/config/acl.ts`

```typescript
// src/config/acl.ts
import type { AclConfig, RapiddUser } from '../types';

// Your user, your data — e.g. a flag, a role column, related roles or directory groups
const isAdmin = (user: RapiddUser) => user.is_admin === true;

const acl: AclConfig = {
    model: {
        posts: {
            getAccessFilter: (user) => (isAdmin(user) ? true : { author_id: user.id }),
            getUpdateFilter: (user) => (isAdmin(user) ? true : { author_id: user.id }),
            getDeleteFilter: (user) => isAdmin(user),
            getOmitFields: (user) => (isAdmin(user) ? [] : ['internal_notes']),
        },
    },
};

export default acl;
```

`rapidd build` writes the file while it has no entry yet — an entry per model in which every
user may create, read, update and delete, with credential columns (password hashes, secrets,
tokens, API keys) hidden from responses. The user table's password column is not writable
through the API either — it would be stored as sent, unhashed, and any user could set any
user's. Set it in your own code (`getAuth().hashPassword()`, as the system user), or hash it in
[model middleware](Model-Middleware.md#password-hashing) and make it writable for the rows a user
may change. The user table is `DB_USER_TABLE`, else a model called `user`, `users`, `account` or
`accounts`; its password column `DB_USER_PASSWORD_FIELD`, else one called `password`, `hash`,
`passwd`, ... — a user table without one (sign-in through LDAP, OIDC or WebDAV only) gets no
password rule. From then on the file is your code and is never changed; the setup wizard shows
which models have no entry.

### The user your hooks receive

Every hook receives the signed-in user. Rapidd assumes nothing about it but `id` — no role
field, no groups: they are your data, and your hooks read whatever describes access in your
schema. `user.id` is always the user row's key, whatever its column is called (`member_id`,
`uuid`; a composite key as `"a~b"`) — sessions, tokens and revocation are filed under it.

| The user is | Comes from |
|---|---|
| A row of your user table (password stripped) | `local` sign-in, and LDAP / OIDC / WebDAV identities linked to a row (`AUTH_LINK`) |
| The identity's claims: `{ id, email, name, username, groups, roles, provider }` | LDAP / OIDC / WebDAV without a user-table row — `groups` and `roles` as the directory or identity provider asserts them |
| What `resolveUser` returns | `src/config/auth.ts` |
| `{ id: null }` | Every request while sign-in is off (`AUTH_PROVIDERS=none`) |

**It is the row as it was at sign-in,** read again at every token refresh. Someone who is no longer an
administrator keeps that access until then, up to a day by default. When a change has to count at
once, end the person's sessions in a hook:

```typescript
// src/middleware/model.ts
modelMiddleware.use('after', 'update', async (ctx) => {
    if (ctx.data && 'is_admin' in ctx.data) await getAuth()?.revokeUserSessions(ctx.result.id);   // from '../auth/Auth'
    return ctx;
}, 'users');
```

```typescript
// A role column
const isAdmin = (user: RapiddUser) => user.role === 'admin';
// Roles in their own table — loaded with the user: startServer({ auth: { userInclude: { roles: true } } }) in main.ts
const isAdmin = (user: RapiddUser) => (user.roles as { name: string }[] | undefined)?.some((r) => r.name === 'admin') ?? false;
// Directory or identity-provider groups (users without a user-table row)
const isAdmin = (user: RapiddUser) => (user.groups as string[] | undefined)?.includes('CN=App Admins,OU=Groups,DC=corp,DC=example') ?? false;
```

> While sign-in is off, `user.id` is `null` — an ownership filter such as `{ author_id: user.id }`
> would match rows whose owner IS NULL. Return `false` (or a filter that matches nothing) for
> such requests.

> A filter with an `undefined` value — usually an attribute the user doesn't have, like
> `{ owner_id: user.uid }` — **denies** and is logged. Prisma ignores undefined conditions, so
> it would otherwise match every row.

### Models without an entry: `ACL_DEFAULT`

By default a model without an entry is **unrestricted** for every authenticated user (fail-open, Rapidd's historical behavior). For new tables to stay closed until someone writes their entry, set:

```env
ACL_DEFAULT=deny
```

Models without an entry then deny create, read, update and delete — and are skipped when included as relations — for every user except the [system user](#the-system-user). Either way, the startup log lists the models that have no entry:

```
[WARN] ACL: 2 model(s) have no ACL entry and are UNRESTRICTED for every authenticated user: session, user_email_verification. Add access control in src/config/acl.ts, or set ACL_DEFAULT=deny.
```

### Fail closed

An `acl.ts` that does not load (a syntax error, a broken import) stops the API at start —
access control never silently disappears.

### Mistakes the compiler finds

`rapidd build` writes the names and types of your schema to `src/models/schema-types.ts`. With it, a
misspelled model, field or relation in `acl.ts` is an error in your editor and in
`npm run typecheck`, and `user` has the columns of your user table. If your users come from an identity
provider without a user table, they have whatever it says, and the compiler doesn't check them.

## ACL Methods

Each model can define up to six ACL methods:

| Method | Controls | When Called |
|--------|----------|------------|
| `getAccessFilter` | Read access (GET, list, count) | Every `get()`, `getMany()`, `count()` call |
| `canCreate` | Create permission | Every `create()` (and per-item for nested/upsert creates) |
| `getUpdateFilter` | Update permission + scope | Every `update()` / `upsert()` call |
| `getDeleteFilter` | Delete permission + scope | Every `delete()` call |
| `getOmitFields` | Fields hidden from responses **and** from filtering/sorting | Every response (including relations) |
| `getWritableFields` | Whitelist of fields a user may write | Every `create()` / `update()` — see below |

A missing method allows everything it controls. All methods receive the current user
([above](#the-user-your-hooks-receive)):

```typescript
interface RapiddUser {
    id: string | number | null;
    [key: string]: unknown; // Your user's attributes
}
```

## getAccessFilter

Controls which records a user can read. Runs on every `get()` and `getMany()` call.

### Return Values

| Return | Effect |
|--------|--------|
| `true` | Full access (no filter applied) |
| `false` | Access denied (throws 403) |
| `{ ... }` (object) | Prisma `where` clause merged into every query |

### Examples

```typescript
const acl: AclConfig = {
    model: {
        // Users can only see their own records
        orders: {
            getAccessFilter: (user) => {
                if (isAdmin(user)) return true;
                return { userId: user.id };
            },
        },

        // Only admins can see user records
        users: {
            getAccessFilter: (user) => {
                if (isAdmin(user)) return true;
                // Regular users can only see themselves
                return { id: user.id };
            },
        },

        // Company-scoped access
        projects: {
            getAccessFilter: (user) => {
                if (isAdmin(user)) return true;
                return { companyId: user.companyId };
            },
        },

        // Block all access for non-admins
        auditLogs: {
            getAccessFilter: (user) => {
                return isAdmin(user);
            },
        },
    },
};
```

### How the Filter is Applied

The user's filter and the ACL filter are combined with `AND` so neither can overwrite
the other — a user filter can only **narrow** results within the ACL scope, never widen it:

```typescript
// User query: GET /api/v1/orders?q=status=active
// ACL: getAccessFilter returns { userId: user.id }
// Resulting Prisma query:
prisma.orders.findMany({
    where: {
        AND: [
            { status: { equals: 'active' } }, // From user's filter
            { userId: 5 }                      // From ACL
        ]
    }
});
```

(When only one side is present, it is used directly without the `AND` wrapper.)

### 404 vs 403 Distinction

A single-record fetch (`get()`) looks the record up with the access filter applied — one query
when the record is found and permitted. Only when it isn't found under a restricting filter does
Rapidd check whether it exists at all, to answer "record exists but you can't access it" (403)
instead of "record doesn't exist" (404).

## canCreate

Controls whether a user can create records. Called before every `create()` operation.

### Return Values

| Return | Effect |
|--------|--------|
| `true` | Creation allowed |
| `false` | Creation denied (throws 403) |

### Examples

```typescript
const acl: AclConfig = {
    model: {
        posts: {
            canCreate: (user, data) => {
                // Signed-in users only — anonymous requests (sign-in off) have no id
                return user.id != null;
            },
        },

        companies: {
            canCreate: (user, data) => {
                // Only admins can create companies
                return isAdmin(user);
            },
        },

        comments: {
            canCreate: (user, data) => {
                // Users can create comments, but the data must include their userId
                return data?.userId === user.id || isAdmin(user);
            },
        },
    },
};
```

The `data` parameter contains the request body, allowing validation based on the data being created.

## getUpdateFilter

Controls which records a user can update. Works like `getAccessFilter` but for write operations.

### Return Values

| Return | Effect |
|--------|--------|
| `true` | Can update any record |
| `false` | Cannot update any record (throws 403) |
| `{ ... }` (object) | Prisma `where` clause added to the update query |

### Examples

```typescript
const acl: AclConfig = {
    model: {
        posts: {
            getUpdateFilter: (user) => {
                if (isAdmin(user)) return true;
                // Users can only update their own posts
                return { authorId: user.id };
            },
        },

        users: {
            getUpdateFilter: (user) => {
                if (isAdmin(user)) return true;
                // Users can only update themselves
                return { id: user.id };
            },
        },
    },
};
```

The filter is added to the Prisma `update()` `where` clause. A record the filter leaves out (the user doesn't own it) answers `403 no_permission_to_update`; one that doesn't exist, `404 record_not_found`.

The filter decides **which rows** an update may change — not the **values** it writes. A user who
may update a row of their tenant may also set its `tenant_id` to another tenant. Keep such
columns fixed: leave them out of `getWritableFields` where only creates need them, or refuse the
change in a before-update hook ([Model Middleware](Model-Middleware.md)). On PostgreSQL, a
row-level security policy's `WITH CHECK` refuses it in the database.

## getDeleteFilter

Controls which records a user can delete. Same pattern as `getUpdateFilter`.

### Examples

```typescript
const acl: AclConfig = {
    model: {
        posts: {
            getDeleteFilter: (user) => {
                if (isAdmin(user)) return true;
                return { authorId: user.id };
            },
        },

        // Nobody can delete audit logs
        auditLogs: {
            getDeleteFilter: () => false,
        },
    },
};
```

## getOmitFields

Controls which fields are hidden from API responses. Hidden fields are removed from every response, including when the model appears as a relation in another query.

### Return Values

Returns an array of field names to omit.

### Examples

```typescript
const acl: AclConfig = {
    model: {
        users: {
            getOmitFields: (user) => {
                if (isAdmin(user)) return [];

                // Hide sensitive fields from non-admins
                return ['password', 'passwordHash', 'ssn', 'balance'];
            },
        },

        orders: {
            getOmitFields: (user) => {
                if (isAdmin(user)) return [];
                // Hide internal fields
                return ['internalNotes', 'costPrice', 'margin'];
            },
        },
    },
};
```

### Levels of Enforcement

`getOmitFields` is enforced everywhere a field could leak:

1. **Direct queries** - Fields are added to Prisma's `omit` clause
2. **Relation includes** - When the model is loaded as a relation (at any depth), omit fields are applied
3. **Field selection** - Even when using `?fields=`, omitted fields are excluded from the `select` clause
4. **Filtering & sorting** - `q=balance=gt:100000` or `sort=balance` on a hidden field returns
   `403 field_not_filterable`, so a client can't infer a hidden value by probing

This means a user can never read an omitted field — or its ordering/existence — even by
explicitly requesting, filtering, or sorting on it. System users bypass these checks.

Create, update, and upsert **responses** also apply the omit clause, so a write never
echoes a hidden field back (e.g. creating a user does not return the stored password).

### Omit and writes (write-only fields)

Omitted fields are also stripped from **write** payloads (create/update), so a user can't
set a field they can't see — **except write-only fields**: a field the schema requires with
no default (the archetype is `password` — hidden on read, mandatory on write) is kept, since
stripping it would make the record impossible to create. So the common pattern just works:

```typescript
users: {
    getOmitFields: () => ['password'],   // hidden on read; still writable on create (required, no default)
}
```

To block an *optional* field from writes while showing it on read, use `getWritableFields`
(a whitelist) rather than `getOmitFields`.

## getWritableFields

Controls **which fields** a user may write in `create()` / `update()` payloads (field-level
write control, complementing `getOmitFields` which is read-level).

### Return Values

| Return | Effect |
|--------|--------|
| `null` | No restriction — any field may be written (subject to `getOmitFields`) |
| `[ ... ]` (array) | Whitelist — only these fields may be written |

### Two Enforcement Modes

The behavior depends on how the model was constructed:

- **REST edge (`strictWrites: true`)** — a payload containing a non-writable field is
  **rejected** with `403 fields_not_writable`, listing the offending fields. Generated routes
  construct models with `strictWrites: true`, so API clients get a hard error.
- **Internal calls (default)** — non-writable fields are **silently left out**: the call succeeds
  without writing them. To set a protected field in your own code, set it in a
  [before-hook](Model-Middleware.md) (what a hook sets is written), or use a model with the
  [system user](#the-system-user), as in [Make It Yours](Make-It-Yours.md#5-endpoints).

```typescript
const acl: AclConfig = {
    model: {
        users: {
            getWritableFields: (user) => {
                if (isAdmin(user)) return null;      // admins write anything
                return ['name', 'email', 'avatar'];          // users only these
            },
        },
    },
};
```

To allow everything but a few fields, name those. Fields you add to the table later are writable then:

```typescript
import { fieldsExcept } from '../core/dmmf';

getWritableFields: () => fieldsExcept('users', 'is_admin', 'organization_id'),
```

A foreign key and its relation write the same column. `fieldsExcept('tasks', 'author_id')` therefore leaves
out `author` as well: with `{ "author": { "connect": { "id": 5 } } }` a client could set it otherwise. In a
list of your own, leave out both. From the other side it is covered: `PATCH /users/5` with
`{ "tasks": [{ "id": 7 }] }` would make user 5 the author of task 7, so it answers `403 fields_not_writable` for
users who may not write `author_id`. A task *created* that way does belong to user 5. If clients may not do
that either, leave `tasks` out of the writable fields of `users`.

A request like `PATCH /api/v1/users/1` with `{ "name": "X", "is_admin": true }` from a
non-admin returns `403 fields_not_writable` with `data.fields = ["is_admin"]`. The whitelist
also applies to nested relation write payloads, and identifier fields (PKs/FKs used to
address records) are always allowed. The [system user](#the-system-user) bypasses the whitelist.

> Because internal code strips rather than rejects, enforce field-level rules that must
> block clients at the REST edge (which `strictWrites` handles automatically for generated routes).

## The System User

Some operations need to run with full privileges (internal jobs, seeding, trusted
server-side logic). Rapidd represents this with a **system user** that bypasses all ACL
checks:

- `getAccessFilter`, `getUpdateFilter`, `getDeleteFilter` are not applied
- `canCreate` always returns `true`
- `getWritableFields` / omit-based filter & sort restrictions are not applied

Create one with `createSystemUser()`:

```typescript
import { createSystemUser } from './src/core/user';

// Identity-less: id defaults to null (no fabricated value).
const model = new Users({ user: createSystemUser() });
// Attributes only for auditing/logging:
const auditing = new Users({ user: createSystemUser({ id: 1, job: 'cron' }) });
```

Constructing a model with no `user` at all yields the same system user, so internal calls
are simply `new Users()`.

The bypass is keyed off an internal, **non-forgeable symbol marker** — not an attribute.
A request body or auth token can never set it, so a client cannot escalate to a system
user by controlling any of their data. (Earlier versions used `role === 'application'`, which
was both a magic value that might not exist in your schema and forgeable — that convention
has been removed.)

### The Default User

When a `Model` is constructed **without** a `user`, the acting identity is resolved in
order:

1. the explicit `options.user`, else
2. the app's configured default user from `src/config/user.ts` (optional), else
3. the framework **system user** (bypasses ACL).

Define a default in `src/config/user.ts` when unauthenticated/internal calls should act
as a concrete identity — **your** schema's id type, and whatever attributes your
`src/config/acl.ts` reads:

```typescript
// src/config/user.ts
import type { RapiddUser } from '../types';

// A real identity — goes through ACL as this user:
const defaultUser: RapiddUser | null = { id: 1 };

// Or return null to fall back to the ACL-bypassing system user (the default).
export default defaultUser;
```

> **Important:** The fallback default (system user) bypasses ACL. If unauthenticated API
> requests must be restricted, require authentication on your routes (generated routes
> already reject requests without a user), or configure a non-privileged default user.

## Complete Example

```typescript
import type { AclConfig, RapiddUser } from '../types';

const acl: AclConfig = {
    model: {
        users: {
            getAccessFilter: (user) => {
                if (isAdmin(user)) return true;
                return { id: user.id }; // Users see only themselves
            },
            canCreate: (user) => isAdmin(user),
            getUpdateFilter: (user) => {
                if (isAdmin(user)) return true;
                return { id: user.id }; // Users edit only themselves
            },
            getDeleteFilter: (user) => isAdmin(user),
            getOmitFields: (user) => {
                if (isAdmin(user)) return [];
                return ['password', 'resetToken', 'loginAttempts'];
            },
        },

        posts: {
            getAccessFilter: (user) => {
                if (isAdmin(user)) return true;
                // Users see published posts + their own drafts
                return {
                    OR: [
                        { status: 'published' },
                        { authorId: user.id },
                    ],
                };
            },
            canCreate: (user) => user.id != null,
            getUpdateFilter: (user) => {
                if (isAdmin(user)) return true;
                return { authorId: user.id };
            },
            getDeleteFilter: (user) => {
                if (isAdmin(user)) return true;
                return { authorId: user.id };
            },
        },

        comments: {
            getAccessFilter: () => true, // Everyone can see comments
            canCreate: (user) => !!user.id, // Must be logged in
            getUpdateFilter: (user) => {
                if (isAdmin(user)) return true;
                return { userId: user.id };
            },
            getDeleteFilter: (user) => {
                if (isAdmin(user)) return true;
                return { userId: user.id };
            },
        },
    },
};

export default acl;
```

## ACL on Relations

ACL rules are also enforced when models appear as relations:

```typescript
// Given: GET /api/v1/users?include=orders
// If orders.getAccessFilter returns { userId: user.id }

// Prisma query becomes:
prisma.users.findMany({
    include: {
        orders: {
            where: { userId: user.id },  // ACL filter on relation
            omit: { internalNotes: true } // ACL omit on relation
        }
    }
});
```

ACL access filters on relations apply to **list relations** (one-to-many) and to
**optional to-one relations** (Prisma returns `null` when the filter doesn't match).
For **required** to-one relations Prisma can't filter the include, so a row-level access
filter can't be enforced there — only `getOmitFields` applies (a one-time warning is logged
so the gap is visible). Enforce required-to-one row rules via the parent's access filter or middleware.

The related model's filter applies as it is — including conditions that go through the
relation back to the parent: a comment rule `{ post: { authorId: user.id } }` also limits the
comments of `GET /posts?include=comments`.

If ACL returns `false` for a related model, that relation is silently excluded from the include.
The same holds for a relation named in `fields=`, alone (`fields=id,author`) or with its fields
(`fields=id,author.name`).

**Filters and sorts through a relation** (`q=posts.title=%x%`, `sort=author.name`) see only the
related rows the user may read — a filter can't probe rows the rule hides. A model the rule
denies (`false`) can't be filtered or sorted through: `403 field_not_filterable`. A sort is the
exception for a model the rule restricts: Prisma takes no filter in `orderBy`, so
`sort=comments._count` counts all comments.
A foreign key in a write payload (`{ categoryId: 3 }`) links only to a row the user may read
in that model: a filter narrows the link, `false` refuses it with `403 no_permission`. The same
holds inside nested writes (`{ orders: [{ customerId: 3 }] }`), and for a composite foreign key,
which is sent with all its columns (`400 incomplete_foreign_key` otherwise) — a column it shares
with another foreign key (a `tenant_id`) is taken from the parent in a nested write, or from the
row's key in an update. In a nested write, the foreign key back to the parent is the nesting's:
a client's copy of it is ignored.

**Linking rows moves them.** A nested item that names only an existing row
(`PATCH /posts/2 { comments: [{ id: 9 }] }`) links it to this parent — which rewrites the row's
foreign key: it must be readable **and** updatable for the user (`403 no_permission_to_update`
otherwise). So must the linked rows of raw `connect` / `set` / `disconnect` on such relations.
Links of an implicit many-to-many are rows of their own — readable is enough there. A plain
object for a to-one relation (`{ project: { name: 'x' } }`) updates the linked row under its
update rule.

### Raw Prisma nested writes

Write payloads may use Prisma's own nested operations instead of Rapidd's shapes. They are held
to the **related** model's ACL just the same:

| Operation | Checked against |
|-----------|-----------------|
| `connect`, `set`, `disconnect`, `connectOrCreate.where` | `getAccessFilter` — you can only link records you can read; where the foreign key is on the linked rows (list relations, the other side of a to-one), `getUpdateFilter` too — linking rewrites them |
| `create`, `createMany`, `connectOrCreate.create`, `upsert.create` | `canCreate`, plus omit / writable field stripping |
| `update`, `updateMany`, `upsert` | `getUpdateFilter`, plus field stripping |
| `delete`, `deleteMany` | `getDeleteFilter` — `{ tags: { deleteMany: {} } }` deletes only what the user may delete |

A filter of `false` rejects the whole request with 403 (`no_permission`,
`no_permission_to_update`, `no_permission_to_delete`). With `strictWrites` (the REST edge),
non-writable fields inside these payloads are rejected with `fields_not_writable` like top-level
ones. The [system user](#the-system-user) bypasses all of it.

## ACL vs RLS: MySQL and PostgreSQL

ACL is Rapidd's **application-level** access control. It works on every database (PostgreSQL, MySQL, MariaDB) and handles most access control needs.

PostgreSQL users get an additional layer: **Row-Level Security (RLS)**, which enforces access rules inside the database itself. This means even raw SQL queries or database tools respect the rules.

| Concern | ACL (all databases) | RLS (PostgreSQL only) |
|---------|---------------------|----------------------|
| Enforcement layer | Application (Node.js) | Database engine |
| Record-level filtering | `getAccessFilter` → Prisma `where` | `CREATE POLICY ... USING (...)` |
| Field-level hiding | `getOmitFields` | Not supported |
| Create permission | `canCreate` | Policies with `WITH CHECK` |
| Bypass risk | Application bugs could skip ACL | Cannot be bypassed by app code |
| Setup required | Edit `src/config/acl.ts` | Write SQL policies + ACL config |

**For MySQL users:** ACL is your primary access control mechanism. It covers record filtering, create/update/delete permissions, and field hiding. The only thing you miss compared to PostgreSQL is database-level enforcement — meaning your access rules live in application code rather than in the database. For most applications, this is perfectly fine.

**For PostgreSQL users:** Use both. ACL handles the application logic (field hiding, create validation, complex business rules), and RLS provides a safety net at the database level.

See [Row-Level Security](Row-Level-Security.md) for details on setting up RLS policies.

## Limitations

- **Required to-one relation includes** - Row-level access filters can't be enforced on required to-one includes (a Prisma limitation); `getOmitFields` still applies. See "ACL on Relations" above
- **Rules select rows, not values** - `getUpdateFilter` decides which rows an update may change, not what it writes into them (see [getUpdateFilter](#getupdatefilter))
- **Sorts through a restricted relation** count all its rows (Prisma has no filter in `orderBy`)
- **Raw nested `updateMany` / `deleteMany` under a rule through a relation** (`{ post: { authorId: user.id } }`) fail closed with 400 — Prisma's nested `where` takes the row's own columns only. Update or delete those rows through their model's own route
- **Static at load time** - `src/config/acl.ts` is loaded once when the server starts. Changes require a restart. If it fails to load, the API does not start

## Best Practices

1. **Start with the most restrictive access** and open up as needed
2. **Decide privileged access first** (e.g. `if (isAdmin(user)) return true;`) before building filters
3. **Use `getOmitFields` for sensitive data** rather than relying on clients not to read it
4. **Test access control with different kinds of users** and **return explicitly for every user** — a filter hook that returns `undefined` applies no filter (all rows), while `canCreate` returning `undefined` denies
5. **Keep ACL pure** — don't perform async operations or database calls in ACL methods. They run on every request and must be fast

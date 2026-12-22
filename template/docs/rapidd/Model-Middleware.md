# Model Middleware

Run your own code whenever a record is read or written: fill in a field, check a rule, notify someone, keep a log. A hook works for every endpoint of the model, the generated ones and your own.

Not sure a hook is the right place? [Make It Yours](Make-It-Yours.md) compares the options.

## Overview

Middleware hooks intercept Model operations at two points:

- **`before`** - Runs before the database operation. Can modify data, abort the operation, or substitute a custom result.
- **`after`** - Runs after the database operation. Can transform the result before it's returned.

## Registration

Middleware is registered in `src/middleware/model.ts` (part of the project `create-project`
makes, with commented examples). `main.ts` and `test/helper.ts` load that file. A script that should run
the hooks imports it itself, and so does a project made with 3.1 or older: put this line into `main.ts`,
after `await firstBoot()`, because hooks can only load once the Prisma client is generated:

```typescript
await import('./src/middleware/model');
```

```typescript
import { modelMiddleware } from '../core/middleware';

// Global middleware (all models)
modelMiddleware.use('before', 'create', async (ctx) => {
    ctx.data = { ...ctx.data, createdAt: new Date() };
    return ctx;
});

// Model-specific middleware
modelMiddleware.use('before', 'create', async (ctx) => {
    ctx.data = { ...ctx.data, slug: slugify(ctx.data.title) };
    return ctx;
}, 'posts');
```

### Signature

```typescript
modelMiddleware.use(
    hook: 'before' | 'after',
    operation: MiddlewareOperation,
    fn: (ctx: MiddlewareContext) => Promise<MiddlewareContext | void> | MiddlewareContext | void,
    model?: string  // Optional: scope to specific model. Default: '*' (all models)
);
```

### Available Operations

| Operation | Description |
|-----------|-------------|
| `create` | Create a new record |
| `update` | Update an existing record |
| `upsert` | Create or update a record |
| `upsertMany` | Batch create/update |
| `delete` | Delete a record |
| `get` | Fetch a single record |
| `getMany` | Fetch multiple records |
| `count` | Count records |

## Context Object

The middleware function receives a `MiddlewareContext` object with the following properties:

```typescript
interface MiddlewareContext {
    model: { name: string };         // Model being operated on
    operation: string;                // Operation name
    user: RapiddUser | null;         // Authenticated user
    timestamp: Date;                  // When the operation started

    // Control flags
    abort: boolean;                   // Set true to stop the operation
    skip: boolean;                    // Skip flag (for custom logic)
    softDelete: boolean;             // Convert delete to update (after-delete hooks see true when it happened)

    // Shared between the operation's before and after hooks
    state: Record<string, any>;

    // Operation-specific data (varies by operation)
    data?: Record<string, unknown>;   // Create/update data
    id?: string | number;             // Record ID (get/update/delete)
    result?: unknown;                 // Query result (after hooks)
    query?: string | Record<string, unknown>; // Filter query (getMany/count)
    where?: Record<string, unknown>;  // getMany: conditions of the server, on top of the client's filter
    include?: string | Record<string, unknown>; // Relations to include
    take?: number;                    // Pagination limit
    skip_offset?: number;             // Pagination offset
    sortBy?: string | null;           // Sort field (null = the model's key order)
    sortOrder?: string | null;        // Sort direction ('asc' | 'desc')
    options?: Record<string, unknown>; // Prisma options
    fields?: string | null;           // Field selection
    unique_key?: string | string[];   // Upsert key
    prismaOptions?: Record<string, unknown>; // Extra Prisma options

    [key: string]: unknown;           // Extensible
}
```

### Passing state from `before` to `after`

`ctx.state` is one object per operation, shared by its `before` and `after` hooks — no more stashing values on the context under made-up keys:

```typescript
modelMiddleware.use('before', 'update', async (ctx) => {
    ctx.state.previous = await prisma.orders.findUnique({ where: { id: Number(ctx.id) } });
    return ctx;
}, 'orders');

modelMiddleware.use('after', 'update', async (ctx) => {
    const before = ctx.state.previous;
    if (before?.status !== (ctx.result as any).status) {
        await notifyStatusChange(ctx.result);
    }
    return ctx;
}, 'orders');
```

## Common Patterns

### Auto-Timestamps

```typescript
// Set createdAt on create (all models)
modelMiddleware.use('before', 'create', async (ctx) => {
    ctx.data = {
        ...ctx.data,
        createdAt: new Date(),
        createdBy: ctx.user?.id,
    };
    return ctx;
});

// Set updatedAt on update (all models)
modelMiddleware.use('before', 'update', async (ctx) => {
    ctx.data = {
        ...ctx.data,
        updatedAt: new Date(),
        updatedBy: ctx.user?.id,
    };
    return ctx;
});
```

### Soft Delete

Convert delete operations into updates that set a `deletedAt` timestamp:

```typescript
// Soft delete for posts
modelMiddleware.use('before', 'delete', async (ctx) => {
    ctx.softDelete = true;
    ctx.data = {
        deletedAt: new Date(),
        deletedBy: ctx.user?.id,
    };
    return ctx;
}, 'posts');
```

When `ctx.softDelete = true` and `ctx.data` is set, the Model performs an `update` instead of a `delete`. The ACL `getDeleteFilter` is still applied.

### Filter Soft-Deleted Records

The access rule is the place to hide them. It applies to lists, single records, counts and
wherever a post is a relation of something else:

```typescript
// src/config/acl.ts
posts: {
    getAccessFilter: () => ({ deletedAt: null }),
},
```

To hide them from lists only, add the condition to `ctx.where`. Leave `ctx.query` alone: it is the client's
filter, as text.

```typescript
modelMiddleware.use('before', 'getMany', async (ctx) => {
    ctx.where = { ...ctx.where, deletedAt: null };
    return ctx;
}, 'posts');
```

### Computed Fields

Add fields to the response that don't exist in the database:

```typescript
// Add fullName to user responses
modelMiddleware.use('after', 'get', async (ctx) => {
    const user = ctx.result as Record<string, unknown> | undefined;
    if (user?.firstName && user?.lastName) {
        user.fullName = `${user.firstName} ${user.lastName}`;
    }
    return ctx;
}, 'users');

// Add fullName to list responses too
modelMiddleware.use('after', 'getMany', async (ctx) => {
    const result = ctx.result as { data: Record<string, unknown>[] };
    if (result?.data) {
        for (const user of result.data) {
            if (user.firstName && user.lastName) {
                user.fullName = `${user.firstName} ${user.lastName}`;
            }
        }
    }
    return ctx;
}, 'users');
```

### Validation

Abort operations that don't meet business rules:

```typescript
// Require email for user creation
modelMiddleware.use('before', 'create', async (ctx) => {
    if (!ctx.data?.email) {
        ctx.abort = true;
        ctx.result = null; // Or throw an error
        // Better: throw an ErrorResponse (import { ErrorResponse } from '../core/errors')
        throw new ErrorResponse(400, 'missing_required_field', { field: 'email' });
    }
    return ctx;
}, 'users');
```

### Audit Logging

Log all write operations:

```typescript
modelMiddleware.use('after', 'create', async (ctx) => {
    console.log(`[Audit] ${ctx.user?.id} created ${ctx.model.name} record`);
    // Or write to an audit table, send to a logging service, etc.
    return ctx;
});

modelMiddleware.use('after', 'update', async (ctx) => {
    console.log(`[Audit] ${ctx.user?.id} updated ${ctx.model.name} #${ctx.id}`);
    return ctx;
});

modelMiddleware.use('after', 'delete', async (ctx) => {
    console.log(`[Audit] ${ctx.user?.id} deleted ${ctx.model.name} #${ctx.id}`);
    return ctx;
});
```

### Modify Include/Fields

Override what relations or fields are loaded:

```typescript
// Always include profile when fetching users
modelMiddleware.use('before', 'get', async (ctx) => {
    if (!ctx.include || ctx.include === '') {
        ctx.include = 'profile';
    }
    return ctx;
}, 'users');

// Clear fields selection for specific models (use full response)
modelMiddleware.use('before', 'getMany', async (ctx) => {
    ctx.fields = null; // Ignore ?fields= parameter
    return ctx;
}, 'sensitiveModel');
```

### Password Hashing

Hash passwords before storing. The `src/config/acl.ts` that `rapidd build` writes keeps the user
table's password out of `getWritableFields` — allow it there, and limit `getUpdateFilter` to the
rows a user may change (their own), or any user can set any user's password:

```typescript
import { Auth } from '../auth/Auth';
const auth = new Auth();

modelMiddleware.use('before', 'create', async (ctx) => {
    if (ctx.data?.password) {
        ctx.data.password = await auth.hashPassword(ctx.data.password as string);
    }
    return ctx;
}, 'users');

modelMiddleware.use('before', 'update', async (ctx) => {
    if (ctx.data?.password) {
        ctx.data.password = await auth.hashPassword(ctx.data.password as string);
    }
    return ctx;
}, 'users');
```

### Short-Circuit with Custom Result

Return a cached or computed result without hitting the database:

```typescript
modelMiddleware.use('before', 'get', async (ctx) => {
    const cached = cache.get(`${ctx.model.name}:${ctx.id}`);
    if (cached) {
        ctx.abort = true;
        ctx.result = cached;
    }
    return ctx;
}, 'products');
```

## Execution Order

1. **Global middleware** (model = `'*'`) runs first
2. **Model-specific middleware** runs second
3. Within each group, middleware runs in registration order
4. If any middleware sets `ctx.abort = true`, the chain stops

```typescript
// This runs first (global)
modelMiddleware.use('before', 'create', timestamps);

// This runs second (model-specific)
modelMiddleware.use('before', 'create', slugify, 'posts');
```

## Removing Middleware

```typescript
// Remove a specific middleware function
modelMiddleware.remove('before', 'create', myMiddlewareFn);

// Remove a model-specific middleware
modelMiddleware.remove('before', 'create', myMiddlewareFn, 'posts');

// Clear all middleware for a specific hook/operation/model
modelMiddleware.clear('before', 'create', 'posts');

// Clear ALL middleware
modelMiddleware.clear();
```

## Middleware in the Request Lifecycle

Here's the complete flow for a `create` operation:

```
1. ACL: canCreate() check
2. Middleware: before:create (global, then model-specific)
   ↓ (if ctx.abort, skip to step 6)
3. QueryBuilder: validate and transform data
4. Prisma: execute create query
5. Middleware: after:create (global, then model-specific)
6. Return result
```

For `getMany`:

```
1. Middleware: before:getMany (can modify query, include, pagination, fields)
   ↓ (if ctx.abort, return ctx.result)
2. QueryBuilder: buildFieldSelection, filter, sort
3. ACL: getAccessFilter merged into where clause
4. Prisma: execute findMany + count (in transaction)
5. Middleware: after:getMany (can transform results)
6. Return result
```

## Limitations

- **Middleware is synchronous-safe** - Async middleware is supported, but long-running operations block the request
- **No built-in error recovery** - If middleware throws, the error propagates. Use try/catch in your middleware if you need graceful degradation
- **Context is a shallow copy** - The middleware receives a shallow copy of the context. Nested objects (like `data`) should be spread when modifying to avoid mutating the original

## What Hooks See — and Where They Run

- **`ctx.data` is what the client may write.** Fields `getWritableFields` doesn't list, and fields
  `getOmitFields` hides, are gone before the before-hooks run. What a hook sets is the server's
  and is written as it is — `createdBy`, timestamps, a hashed password.
- **Hooks run for the model of the request.** A nested write (`POST /posts` with `comments`)
  runs the hooks of `posts`, not those of `comments`: the nested rows are written in the same
  Prisma call. Validate nested data in the parent's hook, or write the children through their
  own route. Access control (`canCreate`, the rules) still applies to every nested row.
- **An after-hook runs once the row is written.** A hook that throws answers the client with an
  error, but the write stays — make after-hooks that must not fail idempotent, or check in a
  before-hook.

## Best Practices

1. **Always return `ctx`** - Even if you didn't modify it. Returning `undefined` works but is less explicit
2. **Spread when modifying** - Use `ctx.data = { ...ctx.data, field: value }` instead of `ctx.data.field = value` to avoid mutation issues
3. **Keep middleware fast** - It runs on every request. Avoid expensive operations in `getMany` hooks
4. **Use model-specific middleware** - Don't check `ctx.model.name` in global middleware; use the model parameter instead
5. **Use `abort` for cache hits** - Not for error cases. Throw `ErrorResponse` for errors so they get proper HTTP status codes
6. **Import the hooks in scripts** - `main.ts` and the tests load `src/middleware/model.ts`; a script of yours has to import it

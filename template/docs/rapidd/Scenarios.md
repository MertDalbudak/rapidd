# Scenarios

What do you need to change for a project like yours? Usually a few lines. Find the closest match,
and combine them freely.

- [A database that has grown for years](#a-database-that-has-grown-for-years)
- [An internal tool with company accounts](#an-internal-tool-with-company-accounts)
- [One product, many customers](#one-product-many-customers)
- [Customers who bring their own sign-in](#customers-who-bring-their-own-sign-in)
- [Public data, no accounts](#public-data-no-accounts)
- [A public page next to a private API](#a-public-page-next-to-a-private-api)
- [A web or mobile app](#a-web-or-mobile-app)
- [Other programs as clients](#other-programs-as-clients)
- [Talking to other systems](#talking-to-other-systems)
- [Jobs and scripts](#jobs-and-scripts)
- [From one server to many](#from-one-server-to-many)

---

## A database that has grown for years

Connect it on the [setup page](Setup.md) and choose *Read from the database*. Your tables stay as they are.

- Keys can have any name and type. A key of several columns is written `a~b~c` in the URL.
- A table without a primary key needs a unique column or combination. Tables without one are left out.
- Relation names come from the table names. Rename them on the setup page if they read badly.
- Columns that hold passwords, tokens or keys are hidden from responses in the generated `acl.ts`. Look
  through the list once, because it goes by column names.

New tables stay closed until you write a rule for them if you set this:

```env
ACL_DEFAULT=deny
```

## An internal tool with company accounts

People sign in with the account they already have. Active Directory or another LDAP server:

```bash
npm install ldapts
```

```env
AUTH_PROVIDERS=ldap
LDAP_URL=ldaps://dc1.corp.example.com
LDAP_BIND_DN=CN=svc-api,OU=Service,DC=corp,DC=example,DC=com
LDAP_BIND_PASSWORD=...
LDAP_SEARCH_BASE=DC=corp,DC=example,DC=com
```

Or single sign-on through Entra ID, Keycloak, Okta and others:

```env
AUTH_PROVIDERS=oidc
OIDC_ISSUER=https://login.microsoftonline.com/<tenant>/v2.0
OIDC_CLIENT_ID=...
OIDC_CLIENT_SECRET=...
PUBLIC_URL=https://api.example.com
```

You don't need a user table. Without one, `user.groups` and `user.roles` are what the directory says:

```typescript
const isEditor = (user: RapiddUser) => (user.roles as string[] | undefined)?.includes('editor') ?? false;

posts: {
    getUpdateFilter: (user) => isEditor(user),
},
```

With a user table, people are matched to it by email. [Authentication](Authentication.md)

## One product, many customers

Every customer sees only their own data. Give the tables a `tenant_id`, and the user table too:

```typescript
// src/config/acl.ts
import { fieldsExcept } from '../core/dmmf';

orders: {
    getAccessFilter: (user) => ({ tenant_id: user.tenant_id }),
    getUpdateFilter: (user) => ({ tenant_id: user.tenant_id }),
    getDeleteFilter: (user) => ({ tenant_id: user.tenant_id }),
    // The customer is set by the hook, never by the client
    getWritableFields: () => fieldsExcept('orders', 'tenant_id'),
},
```

```typescript
// src/middleware/model.ts
modelMiddleware.use('before', 'create', async (ctx) => {
    ctx.data = { ...ctx.data, tenant_id: ctx.user?.tenant_id };
    return ctx;
}, 'orders');
```

`fieldsExcept` leaves out `tenant` together with `tenant_id`, because both write the same column.
`getWritableFields` matters here. The filters decide which records a user reaches, not what they write
into them. Without it, a client could move an order to another customer.

**Do the same for `users`.** The generated rule lets every user change every user, `tenant_id` included.

On PostgreSQL, the database can enforce it as well, so that a mistake in your code can't leak anything.
The setup page proposes the rules for all tables from your schema:
[Set it up in four steps](Row-Level-Security.md#set-it-up-in-four-steps).

## Customers who bring their own sign-in

Each customer gets a provider with its own name:

```typescript
// src/config/auth.ts
const auth: AuthConfig = {
    providers: [
        { type: 'oidc', name: 'acme', issuer: 'https://login.acme.example', clientId: '...', clientSecret: process.env.ACME_SECRET },
        { type: 'saml', name: 'globex', idpMetadataUrl: 'https://sso.globex.example/metadata' },
        { type: 'local' },
    ],
    // An identity provider vouches for its own customer's people only
    resolveUser: (identity, { findUser }) =>
        identity.email ? findUser({ email: identity.email, tenant: { slug: identity.provider } }) : null,
};
```

Their people sign in at `/auth/acme/login` and `/auth/globex/login`. SAML needs one more package:
`npm install @node-saml/node-saml`.

**Keep `resolveUser`.** By default, people are matched by email alone. With several identity providers,
each of them could then sign in as anybody by claiming their address. The example only accepts Acme's
answer for Acme's users.

## Public data, no accounts

```env
AUTH_PROVIDERS=none
```

There is no login, and everyone is the same visitor. Your rules say what a visitor may do:

```typescript
posts: {
    canCreate: () => false,
    getAccessFilter: () => ({ status: 'published' }),
    getUpdateFilter: () => false,
    getDeleteFilter: () => false,
},
```

Set `ACL_DEFAULT=deny` too, so that every other table stays closed.

## A public page next to a private API

Generated endpoints need a signed-in user. For the parts that don't, add a route of your own and use the
model as a visitor, `{ id: null }`:

```typescript
// routes/public/posts.ts → GET /public/posts
const publicPosts: FastifyPluginAsync = async (fastify) => {
    fastify.get('/', async (request, reply) => {
        const { data, meta } = await new Posts({ user: { id: null } }).getMany(request.parseListQuery());
        return reply.sendList(data, meta);
    });
};

export default publicPosts;
```

```typescript
// src/config/acl.ts
getAccessFilter: (user) => (user.id ? { OR: [{ author_id: user.id }, { status: 'published' }] } : { status: 'published' }),
```

Filters, sorting and paging work there as everywhere else.

## A web or mobile app

**Mobile apps** and most frontends use the tokens that `POST /auth/login` returns, and exchange the refresh
token at `POST /auth/refresh`. Nothing to set up.

**In the browser**, cookies are the safer place, because scripts can't read them:

```env
AUTH_STRATEGIES=cookie
COOKIE_SECRET=...                    # 32+ random characters
ALLOWED_ORIGINS=app.example.com
```

The login then sets the cookies and returns only the user. This works as it is when app and API share a
domain, such as `app.example.com` and `api.example.com`. For anything else, see
[Strategies and cookies](Authentication.md#strategies-and-cookies).

## Other programs as clients

Programs can sign in with Basic authentication, for some paths only if you like:

```env
AUTH_STRATEGIES=bearer
```

```json
{
    "endpointAuthStrategy": { "/api/v1/imports": ["basic", "bearer"] }
}
```

Failed attempts have [a limit of their own](Rate-Limiting.md#failed-authentication--the-401-rule). If you run an identity provider, its
access tokens are accepted as well. [OpenID Connect](Authentication.md#openid-connect--oauth2)

## Talking to other systems

Describe the system once, in `config/app.json` or on the setup page, where you can also test it. Secrets stay
in the environment:

```json
{
    "services": {
        "Billing": {
            "hostname": "api.billing.example",
            "authorization": { "type": "bearer", "token": "${BILLING_TOKEN}" },
            "endpoints": { "createInvoice": { "path": "/invoices", "method": "POST", "retry": false } }
        }
    }
}
```

```typescript
modelMiddleware.use('after', 'create', async (ctx) => {
    await ApiClient.call('Billing', 'createInvoice', { body: { order: ctx.result } });
    return ctx;
}, 'orders');
```

`"retry": false` is for calls that must not run twice. If the other system fails here, the client gets an
error although the order is saved. Catch the error if that isn't what you want. [ApiClient](ApiClient.md)

## Jobs and scripts

The models work without HTTP. Load the schema first and close the connection at the end:

```typescript
// scripts/drafts.ts — run it with: npx tsx scripts/drafts.ts
import 'dotenv/config';
import { initializeDMMF, disconnectAll } from '../src/core/prisma';
import { createSystemUser } from '../src/core/user';
import { Posts } from '../src/models/Posts';

async function main() {
    await initializeDMMF();
    const posts = new Posts({ user: createSystemUser() }); // full access
    const { data } = await posts.getMany({ q: 'status=draft,published_at=#NULL', limit: 100 });
    console.log(`${data.length} drafts`);
    await disconnectAll();
}

main();
```

Hooks run here too, if the script imports `src/middleware/model`. With row-level security, such a script
sees no rows, because nobody is signed in: query with `authPrisma` instead of the models there.

## From one server to many

One instance needs nothing but the database. When you add a second one, add Redis, so that sessions and
rate limits are shared:

```env
REDIS_URL=rediss://cache.example.com
```

`/health/ready` tells your load balancer when an instance is ready. Docker, Kubernetes, nginx and
Cloudflare are covered in [Deployment](Deployment.md).

---

Something missing? [Make It Yours](Make-It-Yours.md) shows every place you can change, and
[an issue](https://github.com/MertDalbudak/rapidd/issues) is welcome.

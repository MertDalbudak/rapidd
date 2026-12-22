# Authentication

People sign in with the accounts they already have: in your user table, in the company directory, or
with an identity provider. For most projects this is a setting, not code. Without a user table and
without a provider there is no sign-in to set up.

Rapidd authenticates users against **identity providers** and keeps them signed in with **sessions**:

- **Providers** decide *who* someone is: your own user table (`local`), **LDAP / Active Directory**, **OpenID Connect / OAuth2** (Entra ID, Keycloak, Okta, Auth0, Google, ADFS, or your own OAuth server), **SAML 2.0** (Entra ID, ADFS, Okta, Keycloak, Shibboleth, Google Workspace), **WebDAV**, or your own.
- **Identity mapping** turns an external identity into an app user: link it to a user-table row, create the row on first login, or build the user from IdP claims.
- **Sessions** are server-side (Redis or memory) and carried by short-lived access tokens plus rotating refresh tokens, so they can be revoked at any time.
- **Strategies** decide *where* a request carries its credentials: `Authorization: Bearer`, `Authorization: Basic`, a cookie, or a custom header.

Out of the box nothing needs configuring: when your schema has a user table, password login against it is enabled. Everything else is opt-in, usually with env vars alone.

---

## Contents

- [Quick start](#quick-start)
- [No sign-in](#no-sign-in)
- [Providers](#providers): [local](#local-user-table) · [LDAP / Active Directory](#ldap--active-directory) · [OpenID Connect / OAuth2](#openid-connect--oauth2) · [SAML 2.0](#saml-20) · [WebDAV](#webdav) · [custom](#custom-providers) · [several at once](#combining-providers)
- [From identity to user](#from-identity-to-user)
- [Hooks: validateUser and onLogin](#hooks)
- [Routes](#routes)
- [Sessions, tokens and revocation](#sessions-tokens-and-revocation)
- [Strategies and cookies](#strategies-and-cookies)
- [Protecting routes](#protecting-routes)
- [Security notes](#security-notes)
- [Upgrading from 2.x](#upgrading-from-2x)

---

## Quick start

With a user table in your Prisma schema, auth is enabled automatically:

```bash
curl -X POST localhost:3000/auth/login -H 'content-type: application/json' \
     -d '{"user":"alice@example.com","password":"secret123"}'
# → { "user": {...}, "accessToken": "...", "refreshToken": "..." }

curl localhost:3000/api/v1/posts -H "Authorization: Bearer <accessToken>"
```

Rapidd auto-detects the user model (`users`, `user`, `accounts`), the password field (`password`, `hash`, `passwordHash`, ...) and the login identifier fields (unique string columns such as `email`, `username`). Override with `DB_USER_TABLE`, `DB_USER_PASSWORD_FIELD`, `DB_USER_IDENTIFIER_FIELDS`.

Without a user table, auth stays disabled unless you configure an external provider; then users come from the provider's claims.

---

## No sign-in

```env
AUTH_PROVIDERS=none
```

turns sign-in off — for an API behind a gateway that authenticates already, an internal
service, or public data. There are no `/auth` routes, no tokens or sessions, and no JWT secrets
to set. Every request runs as the **anonymous user**: `{ id: null }`, or the default user of
`src/config/user.ts` when your app defines one.

The anonymous user is not a system user — [access control](Access-Control.md) applies:

- `src/config/acl.ts` decides what any caller may do. Its id is `null`: an ownership filter on
  `user.id` would match rows whose owner IS NULL — return `false` instead.
- **Models without an entry are open to everyone** with `ACL_DEFAULT=allow` (the default). Close
  them with `ACL_DEFAULT=deny` and allow what should be public — a hook that is missing allows
  everything, so deny the rest explicitly:

```typescript
// src/config/acl.ts
const deny = () => false;
const acl: AclConfig = {
    model: {
        product: { getAccessFilter: () => true, canCreate: deny, getUpdateFilter: deny, getDeleteFilter: deny },
        order:   { canCreate: () => true, getAccessFilter: deny, getUpdateFilter: deny, getDeleteFilter: deny },
    },
};
```

Generated routes serve anonymous requests (they need a user, and every request has one);
`fastify.requireAuth` still answers `401 authentication_not_available`. With
[row-level security](Row-Level-Security.md), `user.*` variables come from the anonymous user
(`user.id` is not set).

`none` stands alone — it cannot be combined with providers. In `src/config/auth.ts`,
`providers: []` does the same. (A project without a user table and without `AUTH_PROVIDERS=none`
keeps auth disabled *without* an anonymous user: its routes refuse requests, as before.)

---

## Providers

Choose providers with `AUTH_PROVIDERS` (default `local`; `none` for [no sign-in](#no-sign-in)). Password logins try them **in the listed order**; the first that accepts the credentials wins.

```env
AUTH_PROVIDERS=ldap,local
```

For several providers of one kind (two IdPs), per-provider linking, or code, use `src/config/auth.ts`. It takes precedence over the env vars:

```typescript
// src/config/auth.ts
import type { AuthConfig } from '../types';

const auth: AuthConfig = {
    providers: [
        { type: 'ldap', url: 'ldaps://dc1.corp.example.com', bindDN: '...', bindPassword: process.env.LDAP_BIND_PASSWORD, searchBase: 'DC=corp,DC=example,DC=com' },
        { type: 'oidc', name: 'entra', issuer: 'https://login.microsoftonline.com/<tenant>/v2.0', clientId: '...', clientSecret: process.env.ENTRA_SECRET },
        { type: 'local' },
    ],
};

export default auth;
```

`GET /auth/providers` lists the enabled providers so a login page can render the right form and buttons.

### Local (user table)

Username or email plus password, checked against the bcrypt hash in your user table. This is the default and needs no configuration.

A login for an unknown user still costs one bcrypt comparison, so response timing doesn't reveal which accounts exist.

### LDAP / Active Directory

Requires the [`ldapts`](https://www.npmjs.com/package/ldapts) package (`npm install ldapts`); it's only loaded when an LDAP provider is configured.

**Search-then-bind** (recommended). A service account looks the user up, so people can log in with their sAMAccountName, UPN, uid or email. The user's own DN is then bound with the password:

```env
AUTH_PROVIDERS=ldap
LDAP_URL=ldaps://dc1.corp.example.com,ldaps://dc2.corp.example.com
LDAP_BIND_DN=CN=svc-api,OU=Service Accounts,DC=corp,DC=example,DC=com
LDAP_BIND_PASSWORD=...
LDAP_SEARCH_BASE=DC=corp,DC=example,DC=com
LDAP_NESTED_GROUPS=true          # Active Directory: include nested group membership
```

**Direct bind**: no service account. The DN or UPN is built from the username:

```env
LDAP_BIND_TEMPLATE={{username}}@corp.example.com                      # Active Directory UPN
# LDAP_BIND_TEMPLATE=uid={{username}},ou=people,dc=example,dc=com     # OpenLDAP
```

| Option | Env | Default |
|---|---|---|
| `url` (one or more, tried in order) | `LDAP_URL` | required |
| `bindDN` / `bindPassword` | `LDAP_BIND_DN` / `LDAP_BIND_PASSWORD` | |
| `searchBase` | `LDAP_SEARCH_BASE` | required for search-then-bind |
| `searchFilter` | `LDAP_SEARCH_FILTER` | `(\|(sAMAccountName={{username}})(userPrincipalName={{username}})(uid={{username}})(mail={{username}}))` |
| `bindTemplate` | `LDAP_BIND_TEMPLATE` | |
| `nestedGroups` (AD only) | `LDAP_NESTED_GROUPS` | `false` |
| `groupSearchBase` / `groupSearchFilter` (servers without `memberOf`) | `LDAP_GROUP_SEARCH_BASE` / `..._FILTER` | `(\|(member={{dn}})(uniqueMember={{dn}})(memberUid={{username}}))` |
| `startTLS` | `LDAP_STARTTLS` | `false` |
| `tlsOptions` | `LDAP_TLS_CA_FILE`, `LDAP_TLS_REJECT_UNAUTHORIZED` | |
| `timeout` (ms) | `LDAP_TIMEOUT` | `5000` |

The identity carries `username` (sAMAccountName or uid), `email` (`mail`), `name` (displayName or cn) and `groups`, the group **DNs** from `memberOf` or the group search. They are full DNs, not bare CNs, because a group called "Domain Admins" can exist in any OU or trusted domain. The stable `subject` is the AD `objectGUID`, the OpenLDAP `entryUUID`, or the DN.

**Deactivation reaches sessions.** With a service account (search-then-bind), every token refresh re-checks the directory entry. If it was deleted, disabled (AD `ACCOUNTDISABLE`, 389-DS/FreeIPA `nsAccountLock`) or locked (OpenLDAP ppolicy), the session ends with 403 `account_inactive`. If the directory can't be reached, the session continues.

Built in:

- **Empty passwords are rejected** before contacting the server, because an LDAP bind with an empty password is an *unauthenticated* bind that many directories accept.
- **Escaping.** Usernames are escaped for filters (RFC 4515) and DNs (RFC 4514), so `*)(uid=*` matches nothing.
- **Ambiguity.** A login that matches several directory entries is rejected.
- **Account state stays hidden.** Disabled, locked and expired AD accounts answer like a wrong password.
- **Outages aren't wrong passwords.** An unreachable directory, or a failed service-account bind, answers **503 `auth_provider_unavailable`**, not 401. Other servers in `url` are tried first.
- **Plain `ldap://` warning.** In production, `ldap://` without `startTLS` logs a warning.

### OpenID Connect / OAuth2

One provider covers two independent uses.

**1. Bearer tokens (resource server).** Your SPA or a backend service obtains a token from the IdP (MSAL, keycloak-js, oidc-client, a client-credentials grant, ...) and calls the API with it. Rapidd validates it against the IdP's published keys:

```env
AUTH_PROVIDERS=oidc,local
OIDC_ISSUER=https://login.microsoftonline.com/<tenant-id>/v2.0
OIDC_CLIENT_ID=<application id>
OIDC_AUDIENCE=api://my-api          # the "aud" your access tokens carry (default: OIDC_CLIENT_ID)
OIDC_REQUIRED_SCOPES=orders.read    # optional
```

What's checked on every token:

- the signature, against the IdP's JWKS (discovered from `<issuer>/.well-known/openid-configuration`, cached, refetched on key rotation);
- the algorithm: asymmetric only, so `none` and `HS*` are rejected;
- `iss`, `aud`, `exp`/`nbf` (30 s clock tolerance), and optionally the scopes.

The token → user mapping is cached for up to 60 s (never beyond the token's expiry). Opaque, non-JWT tokens can be validated with RFC 7662 introspection (`OIDC_INTROSPECTION=true`, needs a client secret).

**2. Browser login (authorization code + PKCE).** With a `clientId`, every OIDC provider gets login routes:

```
GET /auth/<name>/login?redirect=https://app.example.com/after-login
  → 302 to the IdP → user signs in → 302 to /auth/<name>/callback
  → 302 to https://app.example.com/after-login?auth_ticket=…
POST /auth/exchange { "ticket": "…" } → { user, accessToken, refreshToken }
```

Register `<PUBLIC_URL>/auth/<name>/callback` as a redirect URI at the IdP (or set `redirectUri` / `OIDC_REDIRECT_URI`). **In production `PUBLIC_URL` (or `redirectUri`) is required.** The Host header is client-controlled, so a callback URL derived from it could steer authorization codes elsewhere if the IdP's redirect-URI policy is lax. In development the callback is derived from the request.

How tokens reach the browser:

- **Never in a URL.** The callback redirects with a **single-use, 60-second ticket** that the SPA exchanges via `POST /auth/exchange`.
- **Cookie strategy.** When `cookie` is among `AUTH_STRATEGIES`, the callback also sets the session cookies. With `AUTH_STRATEGIES=cookie` alone, no ticket is issued at all: a classic BFF setup.
- **Validated redirects.** `redirect` must be a relative path, the API's own origin, the origin of `AUTH_LOGIN_REDIRECT`, or an `ALLOWED_ORIGINS` entry (`*` does **not** count), which prevents open redirects.
  - Targets with control characters or whitespace are rejected (browsers strip a TAB, so `/<TAB>/evil.com` would become `//evil.com`).
  - In production, absolute targets must use https.
  - An `ALLOWED_ORIGINS` entry with a scheme or port (`https://app.example.com:8443`) requires exactly that scheme and port.
  - Without a valid `redirect`, logins land on `AUTH_LOGIN_REDIRECT`. Failed logins land there with `?auth_error=<key>`.

How the login is protected:

- **PKCE (S256), `state` and `nonce`.** `state` is bound to the browser with a short-lived cookie, which protects against login CSRF, and is single-use.
- **Full `id_token` validation.** Signature, issuer, audience, expiry, nonce, and `azp` when there are several audiences.
- **Consistent roles.** Roles that only appear in the access token (e.g. Keycloak realm roles) are merged into the identity's `roles`, so a user has the same roles via browser login and via bearer token.
- **Token types are checked.** Tokens marked as id_tokens (Keycloak `typ: ID`, Cognito `token_use: id`) are refused as bearer tokens. Introspected tokens without an `aud` are accepted only if they were issued to one of your own client ids.

**Plain OAuth2 servers without OpenID Connect** (e.g. GitHub) work with explicit endpoints. The identity then comes from the userinfo endpoint:

```typescript
{ type: 'oidc', name: 'github', clientId: '…', clientSecret: '…', scopes: ['read:user', 'user:email'], subjectClaim: 'id',
  endpoints: { authorization: 'https://github.com/login/oauth/authorize', token: 'https://github.com/login/oauth/access_token', userinfo: 'https://api.github.com/user' } }
```

| Option | Env | Default |
|---|---|---|
| `issuer` | `OIDC_ISSUER` | required (unless `endpoints`) |
| `clientId` / `clientSecret` | `OIDC_CLIENT_ID` / `OIDC_CLIENT_SECRET` | |
| `audience` | `OIDC_AUDIENCE` | `clientId` |
| `scopes` | `OIDC_SCOPES` | `openid profile email` |
| `requiredScopes` | `OIDC_REQUIRED_SCOPES` | |
| `redirectUri` | `OIDC_REDIRECT_URI` | `<PUBLIC_URL>/auth/<name>/callback` |
| `subjectClaim` | `OIDC_SUBJECT_CLAIM` | `sub` (Entra ID: use `oid`) |
| `acceptBearer` / `login` | `OIDC_ACCEPT_BEARER` / `OIDC_LOGIN` | `true` / `true` |
| `introspection` | `OIDC_INTROSPECTION` | `false` |
| `userinfo`, `authorizationParams`, `algorithms`, `clockTolerance`, `timeout`, `endpoints` | config file | |

**IdP notes**

- **Entra ID (Azure AD).** Use the tenant-specific v2.0 issuer. For bearer tokens set the API app's manifest `accessTokenAcceptedVersion` to `2`, otherwise tokens carry the v1 issuer. Expose an API scope and use its App ID URI as `OIDC_AUDIENCE`. `subjectClaim: 'oid'` is stable across apps. Configure the `email` optional claim if you link by email. App roles arrive in `roles`, groups in `groups`.
- **Keycloak.** The issuer is `https://<host>/realms/<realm>`. Add an *audience* mapper to the client so access tokens carry its client id. Realm and client roles are read from `realm_access` / `resource_access`.
- **An OAuth server you run yourself** (for example a "Sign in with <your app>" built on another Rapidd app). Browser login works against any spec-compliant issuer. If its access tokens are opaque rather than JWTs, bearer use needs RFC 7662 introspection.

### SAML 2.0

Browser single sign-on through a SAML identity provider. Requires the
[`@node-saml/node-saml`](https://www.npmjs.com/package/@node-saml/node-saml) package
(`npm install @node-saml/node-saml`); it's only loaded when a SAML provider is configured.

```env
AUTH_PROVIDERS=saml,local
PUBLIC_URL=https://api.example.com
# The identity provider's metadata — a URL, read again daily …
SAML_IDP_METADATA_URL=https://login.microsoftonline.com/<tenant-id>/federationmetadata/2007-06/federationmetadata.xml?appid=<app-id>
# … or a file (the setup wizard saves an upload here)
SAML_IDP_METADATA_FILE=config/saml-idp-metadata.xml
```

At the identity provider, register this API: its **entity id** `<PUBLIC_URL>/auth/saml/metadata`
(Entra ID: *Identifier*) and its **assertion consumer URL** `<PUBLIC_URL>/auth/saml/callback`
(Entra ID: *Reply URL*). An identity provider that reads metadata takes
`GET /auth/saml/metadata` instead. The setup wizard's *Sign-in* page shows these values, takes
the IdP's metadata as an upload, and tests it.

```
GET /auth/saml/login?redirect=https://app.example.com/after-login
  → 302 to the IdP with an authentication request → user signs in
  → the IdP's page POSTs the signed response to /auth/saml/callback
  → 303 to GET /auth/saml/callback → 302 to https://app.example.com/after-login?auth_ticket=…
POST /auth/exchange { "ticket": "…" } → { user, accessToken, refreshToken }
```

Tickets, cookies, `redirect` validation and `AUTH_LOGIN_REDIRECT` work as for
[OpenID Connect](#openid-connect--oauth2).

What a response must be to sign someone in:

- **Signed by the identity provider** with a certificate from its metadata — the response or the
  assertion, or both. `SAML_WANT_ASSERTIONS_SIGNED` / `SAML_WANT_RESPONSE_SIGNED` require a
  specific one. Only the signed content is read, and a response with several assertions is refused.
- **An answer to a request this API sent**: `InResponseTo` names a request id the API issued,
  and each is accepted once — a replayed response fails. Logins the IdP starts on its own
  (unsolicited, *IdP-initiated*) are refused. The ids live in the session store, so with Redis
  every instance accepts the answer to a request another one sent.
- **Bound to the browser that started the sign-in** — the answer to another browser's request
  (one an attacker obtained for their own account) does not sign anyone in.
- **For this API** (audience = its entity id), **from this IdP** (issuer = the IdP's entity id),
  **within its validity period** (30 s clock tolerance).

The IdP's form POST is cross-site, so the browser sends no SameSite cookie with it, and it comes
from the IdP's origin. The callback therefore accepts any origin, validates the response there,
and answers with a 303 to the GET callback — which the browser sends with the state cookie that
binds the login to it.

**The identity.** The NameID is the identity's `subject` — the user's id when there is no
user-table row (`saml:<NameID>`), so it should be stable: ask for a persistent NameID
(`SAML_NAMEID_FORMAT=urn:oasis:names:tc:SAML:2.0:nameid-format:persistent`) when the IdP sends a
transient one. `email`, `name`, `username`, `groups` and `roles` come from the assertion's
attributes, found under the names Entra ID, ADFS, Okta, Keycloak, Shibboleth and Google use
(`email`, `mail`, `http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress`,
`urn:oid:0.9.2342.19200300.100.1.3`, …); set `SAML_ATTRIBUTE_*` when yours differ. An attribute
sent several times keeps every value. Without a name attribute, given name and surname are
joined; with an `emailAddress` NameID and no email attribute, the NameID is the email. All
attributes are in the identity's `claims.attributes`.

**Signed requests and encrypted assertions.** With `SAML_SP_PRIVATE_KEY_FILE` and
`SAML_SP_CERT_FILE` (PEM), authentication requests are signed (RSA-SHA256), encrypted assertions
are decrypted, and the certificate is published in `GET /auth/saml/metadata`. No particular way
of signing in is requested (`RequestedAuthnContext`), so MFA and Windows sign-in work at Entra ID
and ADFS. Decryption (node-saml's `xml-encryption`) takes the key transport RSA-OAEP-MGF1P
(`http://www.w3.org/2001/04/xmlenc#rsa-oaep-mgf1p`, SHA-1 digest) or RSA 1.5 — not xmlenc 1.1
`rsa-oaep` with a SHA-256 digest, which some IdPs use by default (Keycloak 26 among them): set
the IdP's key transport accordingly. A response that can't be decrypted is logged with the
reason at `LOG_LEVEL=fine`.

| Option | Env | Default |
|---|---|---|
| `idpMetadataUrl` | `SAML_IDP_METADATA_URL` | — (https; read again daily) |
| `idpMetadataFile` | `SAML_IDP_METADATA_FILE` | `config/saml-idp-metadata.xml` (read again when it changes) |
| `idpMetadata` | config file | the XML itself |
| `idpEntityId` | `SAML_IDP_ENTITY_ID` | — (picks one IdP of a federation's metadata) |
| `entryPoint`, `idpCert`, `idpIssuer` | config file | instead of metadata |
| `spEntityId` | `SAML_SP_ENTITY_ID` | `<PUBLIC_URL>/auth/<name>/metadata` |
| `callbackUrl` | `SAML_CALLBACK_URL` | `<PUBLIC_URL>/auth/<name>/callback` |
| `nameIdFormat` | `SAML_NAMEID_FORMAT` | `urn:oasis:names:tc:SAML:1.1:nameid-format:unspecified` |
| `attributes` | `SAML_ATTRIBUTE_EMAIL`, `_NAME`, `_USERNAME`, `_GROUPS`, `_ROLES` | common names |
| `wantAssertionsSigned` / `wantResponseSigned` | `SAML_WANT_ASSERTIONS_SIGNED` / `SAML_WANT_RESPONSE_SIGNED` | `false` / `false` (one of them is always required) |
| `privateKey` / `cert` | `SAML_SP_PRIVATE_KEY_FILE` / `SAML_SP_CERT_FILE` | — |
| `clockTolerance`, `timeout` | config file | 30 s, 5000 ms |

**IdP notes**

- **Entra ID.** Create an *Enterprise application* → *Single sign-on* → SAML. The metadata URL
  is the *App Federation Metadata Url*. Add group or role claims under *Attributes & Claims* if
  `src/config/acl.ts` needs them.
- **ADFS.** Add a relying party trust from `GET /auth/saml/metadata`, and claim rules for email
  (and a persistent NameID for users without a user-table row).
- **Keycloak.** The metadata URL is `https://<host>/realms/<realm>/protocol/saml/descriptor`.
  Keycloak asks for signed requests by default: set a key and certificate, or turn *Client
  signature required* off for the client. Add mappers for the email and name attributes. Roles
  arrive as `Role` attributes — **every role in the client's scope, client roles of other
  clients included, under their bare names**: another app's `admin` role would read as `admin`
  here. Turn *Full scope allowed* off for the client (*Client scopes → Dedicated scope → Scope*)
  and add only the roles `src/config/acl.ts` checks. For encrypted assertions, set the client's
  key transport to `rsa-oaep-mgf1p` with a SHA-1 digest (see above).

Single logout (SAML SLO) is not supported: `POST /auth/logout` ends the API's session, not the
one at the identity provider.

### WebDAV

Logins are checked with an authenticated `PROPFIND` against a WebDAV server: Nextcloud, ownCloud, SharePoint, or any server with Basic auth.

```env
AUTH_PROVIDERS=webdav
WEBDAV_URL=https://cloud.example.com/remote.php/dav/files/{{username}}/
```

2xx means valid, 401/403/404 means invalid, and anything else (or no answer) means 503. With `{{username}}` in the URL (URL-encoded), the credentials must also own that path.

The identity is the account the server says it authenticated (RFC 5397 `current-user-principal`), not the typed login. Servers accept aliases such as an email address, which another account could claim. When a server reports no principal **and** the URL has no `{{username}}`, logins are rejected, because there is no way to confirm whose credentials they were.

### Custom providers

Any object implementing part of the `AuthProvider` interface can sit in `providers`:

```typescript
import type { AuthProvider } from '../types';

const partnerSso: AuthProvider = {
    name: 'partner',
    type: 'custom',
    async authenticate(username, password) {
        const ok = await partnerApi.verify(username, password); // throw ErrorResponse(503) when unreachable
        return ok ? { provider: 'partner', subject: username, username, groups: [], roles: [], claims: {} } : null;
    },
};
```

Capabilities are all optional:

- `authenticate` for password checks;
- `ownsToken` + `verifyToken` for bearer tokens;
- `beginLogin` + `completeLogin` for redirect login;
- `initialize` / `close` for lifecycle.

### Combining providers

Example: `AUTH_PROVIDERS=ldap,local`. Domain users log in with their AD password, and service or break-glass accounts stay local.

- **Order.** Password logins try the providers in order. A client may name one explicitly: `{ "user": "...", "password": "...", "provider": "ldap" }`.
- **401 vs 503.** If no provider accepts and one of them was unreachable, the answer is **503** rather than "invalid credentials", so an LDAP outage isn't reported as a wrong password.
- **Token routing.** Bearer tokens go to the provider whose issuer they carry. Everything else is treated as a Rapidd session token.

---

## From identity to user

Providers produce an `ExternalIdentity`: `provider`, `subject`, `username`, `email`, `name`, `groups`, `roles`, and the raw `claims`. It becomes the app user (`request.user`) like this:

1. **Link.** If you have a user table, find the row whose `link.field` equals the identity's `link.from`. The default is `{ field: 'email', from: 'email' }`. `request.user` is then your row — your access control reads whatever it needs from it.

   The comparison is exact apart from letter case. The database only proposes candidates: neither PostgreSQL's `ILIKE` wildcards (`a_ice@` would match `alice@`) nor MySQL's accent- and padding-insensitive collations can link an identity to someone else's row.

   ```env
   AUTH_LINK=email                  # or username, subject, <userField>:<identityAttribute>, false
   ```

   An identity that matches several rows is rejected. One that matches none gets 401 `account_not_linked`, unless provisioning is on.

2. **Provision** (optional). Create the row on first login:

   ```typescript
   const auth: AuthConfig = {
       provision: (identity) => ({ email: identity.email, name: identity.name }),
   };
   ```

3. **Claims-only users.** No user table, or `link: false`: `request.user` is built from the identity, `{ id: '<provider>:<subject>', email, name, username, groups, roles, provider }`. The id is namespaced because subjects are only unique per IdP, and a bare `"1"` could collide with a real user-table id in ACL filters or RLS. The same person signing in through two providers (`oidc:3650d42c…` and `saml:alice`) is two users then — rows owned by one aren't the other's. Link both to a user table (`AUTH_LINK=email`) or map them in `resolveUser` when people use more than one way in. `groups` and `roles` are exactly what the directory or identity provider asserts — [`src/config/acl.ts`](Access-Control.md#the-user-your-hooks-receive) decides what they allow:

   ```typescript
   // An LDAP group, by its full DN — compare exactly
   const isAdmin = (user: RapiddUser) => (user.groups as string[] | undefined)?.includes('CN=App Admins,OU=Groups,DC=corp,DC=example,DC=com') ?? false;
   ```

   Match exactly, on something only administrators assign: a full LDAP DN (as the directory returns it) or an identity-provider role (`user.roles`). A bare group name like `admin` could be a group any user created.

4. **Full control.** `resolveUser(identity, { findUser, createUser })` replaces all of the above. Return `null` to reject.

`link` (and `name`) can also be set per provider.

---

## Hooks

```typescript
const auth: AuthConfig = {
    // Runs at login, at every token refresh, and the first time an external bearer token is seen.
    // Throw an ErrorResponse — or return false for 403 account_inactive. A rejected refresh
    // also revokes the session, so deactivated users lose access at their next refresh.
    // At refresh the user is re-read: user-table rows from the database, resolveUser users by
    // re-running resolveUser. Claims-only users have no source to re-read — for them, rely on
    // the provider's revalidation (LDAP) or AUTH_SESSION_MAX_AGE.
    validateUser: (user, { event, provider }) => {
        if (user.status === 'invited') throw new ErrorResponse(403, 'account_not_activated');
        return user.status === 'active';
    },

    // After every successful login (audit, last-login timestamps). Errors are logged, never fail the login.
    onLogin: async (user, { provider }) => {
        await prisma.user.update({ where: { id: user.id }, data: { last_login: new Date() } });
    },
};
```

---

## Routes

| Route | Purpose |
|---|---|
| `POST /auth/login` | `{ user, password, provider? }` → `{ user, accessToken, refreshToken }` (`{ user }` in cookie-only mode); with redirect sign-in only (OIDC, SAML): `400 auth_provider_not_found` |
| `POST /auth/refresh` | `{ refreshToken }` or the refresh cookie → new token pair |
| `POST /auth/logout` | Revokes the current session (any strategy), or the one a `refreshToken` in the body or cookie belongs to; clears cookies |
| `GET /auth/me` | The current user |
| `GET /auth/providers` | Enabled providers: `[{ name, type, password, redirect, loginUrl? }]` |
| `GET /auth/:provider/login` | Starts a redirect login (`?redirect=` target). Each sign-in gets a state cookie of its own (`rapidd_auth_state_<id>`, path `/auth/<provider>/callback`, 10 minutes) — tabs may sign in at the same time |
| `GET /auth/:provider/callback` | IdP callback |
| `POST /auth/:provider/callback` | SAML: the IdP's form POST — validated, then a 303 to the GET callback |
| `GET /auth/:provider/metadata` | SAML: this API's metadata for the IdP |
| `POST /auth/exchange` | `{ ticket }` → `{ user, accessToken, refreshToken }` |

The `user` these routes return — and the one inside the access token — is what the user model's
access control lets the user read of a user row: `getOmitFields` of that model in
`src/config/acl.ts` applies, and the password column is always removed. The server-side
session keeps the whole row for your hooks. `user.id` is the row's key, whatever its column is
called (a composite key as `"a~b"`).

Errors carry the usual `{ status_code, message, key, data }` shape. Notable keys:

- `invalid_credentials` (401)
- `account_not_linked` (401)
- `account_inactive` (403)
- `auth_provider_unavailable` (503)
- `auth_provider_not_found` (400/404)
- `auth_login_failed` (400/401)
- `invalid_refresh_token`, `session_expired` (401)
- `invalid_login_ticket` (400)

---

## Sessions, tokens and revocation

Every login creates a server-side session:

- **Access token.** An HS256 JWT (`AUTH_ACCESS_TOKEN_EXPIRY`, default `1d`; shorter is better) bound to the session. Each request looks the session up, so a revoked session stops working immediately. The session expires after `AUTH_SESSION_TTL` seconds of inactivity (sliding).
- **Refresh token.** Lifetime `AUTH_REFRESH_TOKEN_EXPIRY`. It **rotates on every use**:
  - Each refresh returns a new pair, and the user is re-read from the database, so changes to the row take effect.
  - **Reuse is detected.** Presenting an already-rotated refresh token is treated as theft and revokes the whole session.
  - Concurrent refreshes of the same token, e.g. two browser tabs within 30 seconds, are recognized and get the same new pair.
- **Absolute lifetime.** `AUTH_SESSION_MAX_AGE` (seconds, default unlimited) forces re-authentication after a fixed time, regardless of activity. It's checked at refresh, so it takes effect within one access-token lifetime.

Revocation from code, e.g. a model middleware on deactivation or a password change:

```typescript
import { getAuth } from './src/auth/Auth';

await getAuth()?.revokeUserSessions(user.id);   // all sessions + refresh chains of the user — and every
                                                // non-session token issued before now (legacy refresh tokens,
                                                // tokens minted without a session, IdP bearer tokens)
await getAuth()?.revokeSession(sessionId);      // one session (request.authSessionId)
```

**Session storage.** Redis when `REDIS_URL` or `REDIS_HOST` is set, memory otherwise. Override with `AUTH_SESSION_STORAGE=redis|memory`.

- **Redis.** Revocation uses a per-user index, so no keyspace scans. Hot-path reads take a single round trip.
- **Fallback.** If Redis becomes unavailable, sessions fall back to memory and switch back when it recovers. Readiness reports this as `degraded` rather than failing.
- **Production.** Use Redis there. Memory sessions don't survive restarts and aren't shared between instances, and Rapidd warns about it at startup.

Custom stores implement `ISessionStore` (`create`/`get`/`delete`, optionally `touch`, `take`, `deleteByUser`) and are installed with `auth.setSessionStore(store)`.

---

## Strategies and cookies

`AUTH_STRATEGIES` (default `bearer`) lists where credentials are read from, checked in order:

| Strategy | Reads |
|---|---|
| `bearer` | `Authorization: Bearer <token>`: Rapidd session tokens or IdP access tokens |
| `basic` | `Authorization: Basic …`: username/password through the password providers (no session) |
| `cookie` | The signed `AUTH_COOKIE_NAME` cookie (default `token`) |
| `header` | `AUTH_CUSTOM_HEADER` (default `X-Auth-Token`) |

With `cookie` enabled:

- **Two cookies.** Login, refresh and SSO callbacks set an httpOnly access cookie (path `/`) and a refresh cookie `<name>_refresh` scoped to `/auth`.
- **Refresh and logout.** `/auth/refresh` reads the refresh cookie. Logout revokes the session behind the cookie and clears both cookies with their path and domain.
- **Cookie-only mode.** `AUTH_STRATEGIES=cookie` alone means tokens never appear in response bodies.
- **Signing.** Cookies are signed when `COOKIE_SECRET` is set.

Cookie flags come from `AUTH_COOKIE_SECURE` (default: production), `AUTH_COOKIE_SAME_SITE` (default `strict`; use `lax` when users arrive via cross-site links), and `AUTH_COOKIE_DOMAIN` (e.g. `.example.com`).

**Per route**: `{ config: { auth: { strategies: ['basic'] } } }`, or `strategies: []` to skip authentication for a route entirely. **Per path prefix**: `endpointAuthStrategy` in `config/app.json`.

---

## Protecting routes

```typescript
fastify.get('/api/profile', async (request) => {
    fastify.requireAuth(request);            // 401 when not authenticated
    return request.user;
});

// Your own guard — whatever describes access in your data
const requireAdmin = async (request: FastifyRequest) => {
    fastify.requireAuth(request);
    if (!isAdmin(request.user!)) throw new ErrorResponse(403, 'insufficient_permissions');
};
fastify.get('/api/admin', { preHandler: requireAdmin }, handler);
```

`request.user` is `null` for anonymous requests. Generated routes reject those with 401 before touching a model.

---

## Security notes

- **Secrets.** Set `JWT_SECRET` and `JWT_REFRESH_SECRET` (32+ random bytes) in production; the server refuses to start without them. Generate with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.
- **Token lifetimes.** Keep access tokens short (15 min to 1 h). Refresh tokens rotate and detect reuse.
- **Brute force.** Rate limiting runs before authentication, so throttled requests never reach a password check. The shipped `config/rate-limit.json` allows 10 failed `/auth/login` attempts per 15 minutes per IP (successes don't count) and 60 requests per minute on the other `/auth` routes. Failed Basic authentication and every other 401 have [a limit of their own](Rate-Limiting.md#failed-authentication--the-401-rule): 100 per 15 minutes per client, on any path. Rate limiting runs with `NODE_ENV=production` only — not during `npm run dev` (see [Rate Limiting](Rate-Limiting.md)).
- **Linking by email.** It is only as trustworthy as the IdP's email claim. Rapidd ignores addresses an IdP marks unverified (`email_verified: false` or `"false"`). Entra ID sends no such claim, so use a tenant-specific issuer, and for multi-tenant setups prefer `subject` linking.
- **Log redaction.** At `LOG_LEVEL=finest`, request and response bodies are logged with passwords, tokens, secrets and auth headers redacted.

## Programmatic API

```typescript
const auth = getAuth();                                   // the app's Auth instance
await auth.login({ user, password });                     // → { user, accessToken, refreshToken }
await auth.createSession(user, { provider: 'local' });    // issue tokens for an already-verified user
await auth.authenticateToken(token);                      // → { user, sessionId } | null
await auth.hashPassword('secret');                        // bcrypt, AUTH_SALT_ROUNDS
await auth.comparePassword('secret', hash);
```

## Upgrading from 2.x

What changes when you take these changes:

- **Refresh tokens are bound to their session and rotate.** A logged-out session's refresh token no longer works, and a replayed old refresh token revokes the session. A refresh token issued by 2.x can be exchanged **once** for a session-bound pair, and not at all after a `revokeUserSessions` of its user. Clients must store the **new** refresh token from every `/auth/refresh` response, which most already do.
- **Logout revokes sessions for every strategy.** Before, only `Authorization: Bearer` logouts revoked the server-side session; cookie logouts merely cleared the cookie.
- **Cookie mode gained a refresh cookie** (`<name>_refresh`, path `/auth`). Cookie-only clients can finally refresh.
- **`AUTH_SESSION_STORAGE` defaults to memory unless Redis is configured.** It used to default to `redis` and fall back to memory with connection errors in the logs.
- **Without a user table**, auth is enabled when an external provider is configured.

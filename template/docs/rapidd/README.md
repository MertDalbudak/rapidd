# Rapidd

Rapidd turns your database into a REST API, in a TypeScript project you own. Everything it generates
is yours to change. These pages show you how.

**New here?** [Getting Started](Getting-Started.md) takes you from an empty folder to a running API.

## What do you want to do?

| I want to… | Read |
|---|---|
| set up a project | [Getting Started](Getting-Started.md), [Setup Wizard](Setup.md) |
| see how it fits a project like mine | [Scenarios](Scenarios.md) |
| change or add something | [Make It Yours](Make-It-Yours.md) |
| run my own code when records change | [Model Middleware](Model-Middleware.md) |
| let people sign in | [Authentication](Authentication.md) |
| decide who sees and changes what | [Access Control](Access-Control.md), and in PostgreSQL itself: [Row-Level Security](Row-Level-Security.md) |
| filter, sort and load related records | [Query API](Query-API.md) |
| accept files | [File Uploads](File-Uploads.md) |
| call another system | [ApiClient](ApiClient.md) |
| answer in the user's language | [Internationalization](Internationalization.md) |
| limit how often clients may call | [Rate Limiting](Rate-Limiting.md) |
| test my API | [Getting Started: Tests](Getting-Started.md#tests) |
| look up a setting | [Configuration](Configuration.md) |
| go live | [Deployment & Production](Deployment.md) |

Almost everything works on PostgreSQL, MySQL and MariaDB. The exception is row-level security, which only
PostgreSQL has.

## Where things are

The files marked ● are the ones you'll work in. The rest is the framework: there to read, and to change
if you ever need to.

```
your-project/
  prisma/
    schema.prisma        ● # Your database schema (source of truth)
  src/
    config/
      acl.ts             ● # Access control rules
      auth.ts            ● # Identity providers & mapping (optional — env vars cover most setups)
      rls.ts             ● # Row-level security context
    middleware/
      model.ts           ● # Before/after CRUD hooks
    models/              ● # Your models (schema-types.ts: the schema as types, generated)
    orm/
      Model.ts             # Base model with ACL + middleware
      QueryBuilder.ts      # REST -> Prisma query translation
    plugins/
      auth.ts              # Authentication plugin
      language.ts          # Language resolution plugin
      rateLimit.ts         # Rate limiting plugin
      request.ts           # Request decorators (model, parseListQuery)
      response.ts          # Reply decorators (sendList, sendError, handleError, sendResponse)
      rls.ts               # RLS context plugin
      security.ts          # Security headers plugin
      upload.ts            # File upload plugin
    core/
      env.ts               # Environment variable management
      errors.ts            # Error classes (ErrorResponse, ErrorBasicResponse)
      i18n.ts              # LanguageDict translation system
      prisma.ts            # Prisma client setup, RLS, adapters
      dmmf.ts              # Schema introspection
    auth/
      Auth.ts              # Sessions, tokens, provider orchestration
      providers/           # local, LDAP, OIDC, SAML, WebDAV
      stores/              # Redis / memory session stores
    utils/
      ApiClient.ts         # HTTP client for external APIs
      Logger.ts            # Logging (text / JSON, request ids, redaction)
    app.ts                 # Fastify app factory (plugin registration)
    server.ts              # startServer(): listen + graceful shutdown
  routes/
    api/v1/              ● # Your endpoints
  locales/               ● # Translation JSON files
  config/
    app.json             ● # Services, auth strategies per path, languages
    rate-limit.json      ● # Per-path rate limit config
  .env                   ● # Environment configuration
  test/                  ● # Your tests, with four that every project starts with
  docs/rapidd/             # This documentation
  AGENTS.md              ● # The project, explained to AI assistants
  main.ts                ● # Entry point: plugins, hooks
```

# Lulika API

Standalone Fastify/TypeScript application with its own Git repository and Vercel project. Dependencies, migrations, tests, and docs live inside this folder.

Git origin: https://github.com/Lulika-Studio/api.

```sh
nvm use
npm ci
cp .env.example .env
npm run dev
```

API: http://127.0.0.1:4000. Checks: `npm run typecheck`, `npm test`, and `npm run build`. Build checks types; Vercel compiles the native Fastify entry point itself. `npm start` runs locally with tsx.

## Vercel

Import this repository into a separate Vercel project. Root Directory: `.`; Framework: Fastify; Node: 24.x; install: `npm ci`. No output-directory override or catch-all rewrite is needed. Entry point: src/server.ts; the testable factory lives in src/build-app.ts.

Configure on the API project only:

- DATABASE_URL: Supabase pooler URL with SSL. Use transaction pooling for requests or session pooling for both requests and migrations.
- SUPABASE_URL: https://gdrlmajikahbmtsxgrnu.supabase.co.
- SUPABASE_SECRET_KEY: backend-only secret.
- CORS_ORIGINS: comma-separated store/admin HTTPS origins.
- NODE_ENV: production.

The API runs in Singapore near Supabase. Database connections attach to Vercel's pool lifecycle. Rate limiting is per instance for now; shared limits are required before accepting orders across instances. Future receipt uploads should use authorized signed uploads directly to private Supabase Storage.

Native Fastify deployment: https://vercel.com/docs/frameworks/backend/fastify.

## Endpoints

- GET /health: process liveness.
- GET /ready: 503 until credentials and schema are available.
- GET /v1/catalog: active products, search, categories, pagination.
- GET /v1/admin/me: verifies Supabase session and admin membership.

## Database

Project: Lulika Store, Lulika organization, Free plan, Singapore. See docs/SUPABASE_SETUP.md. Apply migrations explicitly with `npm run db:migrate`, using a session pooler DATABASE_URL with SSL. Do not run migrations during Vercel builds. The runner tracks checksums and locks the migration session.

Tests use local PGlite Auth/Storage fixture schemas; live Supabase Auth/Storage and full commerce flows require separate validation.

Scope: docs/PROJECT_CONTEXT.md. Progress: docs/STATUS.md. Runtime contracts: src/contracts/index.ts.

# Implementation status

## Foundation

- Created standalone store, dashboard, and api projects. Each has its own Git repository (main), dependencies, lockfile, tsconfig, environment example, and Vercel configuration. The admin folder/package was renamed to dashboard at the user's request.
- Removed the parent npm workspace and shared package. Canonical API contracts stay inside the API repo; frontends use local HTTP types.
- Added a Next.js catalog shell and React/Vite dashboard session shell.
- Both frontends use Tailwind CSS 4 and local shadcn/ui Button, Input, and Label components, with separate components.json and theme tokens.
- Added Fastify health/readiness, validated paginated catalog, and verified-admin identity endpoints.
- Added a versioned PostgreSQL migration inside api/supabase with ten business tables, RLS and server-only grants, plus public product/private receipt buckets.
- Added transaction-based migration runner with checksum tracking and session locking.
- Added API boundary and PostgreSQL constraint tests.

## Supabase check

- Chrome: Lunika Store exists, Healthy, Singapore, Lunika Free organization.
- No Supabase MCP tools are exposed in this chat. Plugin search found Supabase available but not installed. No Supabase server entry was found in the inspected local Codex MCP configuration.
- Applied 202612050001_initial.sql through the Chrome SQL Editor in a transaction; recorded its canonical checksum in lulika_internal.migrations.
- Live checks confirmed all ten public business tables have RLS enabled, and anon/authenticated roles have no SELECT/INSERT privileges on them.
- Live Storage metadata confirmed products is public (20 MiB/file) and payment-proofs is private (3 MiB/file, JPEG/PNG/WebP).
- API database/secret credentials and admin publishable credentials have not been populated locally. Live Auth, signed uploads/downloads, and end-to-end connectivity remain unverified.

## Remaining milestones

Product/category/variant management, media uploads, shop settings UI, product detail/3D, cart, checkout, private payment proof upload, shipping quotes, payment review, order state transitions, expiry cleanup, and deployment are not implemented yet. The existing UI explicitly identifies unfinished capabilities; it cannot accept orders.

## Validation

- Store: standalone production Next.js build passed using Webpack, including TypeScript checks.
- Dashboard: standalone TypeScript checks and Vite production build passed, including the folder/package rename.
- API: standalone TypeScript build and all 12 API/PostgreSQL tests passed.
- Root folder contains only store/, dashboard/, and api/. Each is an independent main-branch Git repository, paired with its corresponding Lunika-Studio GitHub origin. No initial commit or push has been made.
- Environment files, node_modules, build outputs, and .vercel are ignored separately in all three repos.
- Browser checks and their scope are recorded in each frontend's docs/VERIFICATION.md.
- User-supplied logos and generated ICO/PNG/Apple favicons are installed in store and dashboard. Both header images load at 320px without horizontal overflow, and favicon links are present in the rendered head.

## Bareksa structure alignment (2026-12-05)

- dashboard follows Bareksa bareksa-sabo (development branch); store follows Bareksa itsukushima (pages router, `.page.tsx` routes, `api/get` transport).
- Added CLAUDE.md, AGENTS.md, `.claude/` (rules, skills, agents, commands, templates, memory, launch.json) and `.agents/skills` to store and dashboard, adapted to Lunika's stack (Tailwind 4 + shadcn/ui, Supabase auth, Lunika API). api got CLAUDE.md plus commit/merge-request skills.
- dashboard `src/types/api.ts` renamed to `api.d.ts`. Removed stale App Router `.next` cache in store.
- Store and dashboard typecheck/build and API typecheck/12 tests pass. Admin login is still unverified: Supabase keys and `admin_users` row are not set locally.

## Produk dan foto (admin)

- Admin: `GET/POST /v1/admin/products`, `GET/PATCH/DELETE /v1/admin/products/:id`; foto: `POST .../photos/upload-url` (token unggah Storage), `POST .../photos` (daftarkan file terunggah), `PATCH .../photos/:photoId` (alt), `PUT .../photos/order`, `DELETE .../photos/:photoId`. Maksimal 10 foto per produk; path foto hanya yang dibuat API untuk produk itu. Menghapus produk/foto juga menghapus file di Storage (gagal hapus file tidak menggagalkan permintaan).
- Local: typecheck dan 66 tes lulus dengan Storage tiruan. NOT VERIFIED terhadap Supabase Storage sungguhan (upload bertanda tangan, `exists`, `remove`).

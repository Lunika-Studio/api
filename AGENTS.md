# Lulika development conventions

Read docs/PROJECT_CONTEXT.md before changing scope.

- Keep store (Next.js), dashboard (React/Vite), and api (Fastify) standalone projects, each with its own Git repository and Vercel project. Parent lulika/ holds only these folders.
- Use TypeScript and Node 24. Canonical API contracts live in src/contracts; coordinate frontend HTTP types without filesystem dependencies.
- Customer-facing copy is Indonesian; currency is integer IDR, never floating-point amounts.
- Business mutations go through api. Never trust client prices, totals, roles, or payment status.
- Use versioned SQL in supabase/migrations. Apply migrations with npm run db:migrate; never silently edit production tables.
- Enable RLS and revoke anon/authenticated access to business tables. The API owns authorization.
- Keep Supabase secret keys and DATABASE_URL in api/.env. Only publishable keys may enter frontend environments.
- Guest order access requires a high-entropy bearer token; store only its hash. Never log tokens, addresses, receipts, credentials, or authorization headers.
- Keep payment proofs private; grant download URLs only after order/admin authorization. Never put production STL/3MF files in public storage.
- No fake products, customer reviews, prices, banking details, or business metrics. Use honest empty states.
- Use transactions for checkout, inventory changes, and order status transitions. Add tests for authorization and transaction invariants.
- Run npm run typecheck, npm test, and npm run build from this folder before reporting a change verified. Distinguish local checks from live Supabase/Vercel checks.
- Antislop mode for this chat is During, explicitly selected by the user. Apply it while building UI.
- Do not deploy publicly, spend money, send customer messages, or add paid services without explicit authorization.

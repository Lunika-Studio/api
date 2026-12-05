# Lulika Studio

## Approved product scope

Lulika Studio sells physical 3D-printed products, original designs, toys, and collectibles. The brand name is inspired by Aluna and Alika. Intended domain: lulikastudio.com.

Build a mobile-first commerce app, centered on desktop with a maximum store width of 700px. Use Indonesian customer copy and IDR. Product detail supports GLB previews with rotation, zoom, and variants. Load the viewer on demand; catalog cards use static images.

Customers browse without login and use a persistent cart and guest checkout. Shipping is quoted by the admin before payment. The customer pays by manual bank transfer, uploads a receipt inside the order page, and can communicate through WhatsApp. Receipt upload means waiting for verification, never automatic payment confirmation.

Admin features: authenticated product/category/variant management, photo and GLB uploads, stock or made-to-order configuration, order management, shipping quotes, manual payment verification, and tracking numbers.

## Approved architecture

- store/: Next.js Pages Router (`.page.tsx`, Bareksa itsukushima structure), React, TypeScript, Tailwind CSS 4, shadcn/ui; port 3000.
- dashboard/: React, Vite, TypeScript, Tailwind CSS 4, shadcn/ui; port 5173. Renamed from admin/ at the user's request.
- api/: Fastify, TypeScript; port 4000. Shared business API for both frontends.
- Each folder has its own Git repository, package.json, package-lock.json, tsconfig, environment examples, and Vercel project. Parent lulika/ contains only store/, dashboard/, and api/.
- API runtime contracts live in api/src/contracts/. Each frontend keeps its own HTTP response types. No parent or sibling build-time dependencies.
- All three apps deploy independently to Vercel. Each repository uses Root Directory `.`. API/server functions use Singapore near Supabase.
- Supabase PostgreSQL, Auth for admins, Storage for product media and receipts.
- No mandatory customer accounts, payment gateway, automated courier integration, loyalty system, or marketplace sellers in MVP.

## Data and authorization

Business tables: categories, products, product_variants, product_assets, orders, order_items, payment_proofs, order_status_history, admin_users, shop_settings.

API computes prices from active products/variants. Order items keep names and prices as immutable snapshots. Inventory is reserved at checkout and restored on cancellation; abandoned orders will need an expiry job before public launch. Admin payment verification is recorded in history. All business table access is server-only.

Order states: pending_shipping, awaiting_payment, payment_verification, paid, in_production, ready_to_ship, shipped, completed, cancelled. Rejected proof returns an order to awaiting_payment with a reason.

Bucket products is public and contains WebP/JPEG/PNG and GLB previews. Bucket payment-proofs is private, allows JPEG/PNG/WebP up to 3 MiB, and has no anonymous listing/read policy. Keep STL/3MF manufacturing assets outside public buckets.

Guest order tokens are 32 random bytes; only a SHA-256 hash is stored. Frontends must avoid third-party content on order pages and send tokens to the API in headers, not API URLs. Rate-limit order creation and proof requests.

## Routes planned

Store: /, /produk, /produk/[slug], /keranjang, /checkout, /pesanan/[token].

Admin: /login, /produk, /kategori, /pesanan, /pesanan/:id, /pengaturan.

## Milestones

1. Three standalone Git projects, local API contracts, versioned database and storage setup, health/readiness endpoints, catalog API, store catalog shell, admin login shell, independent Vercel configurations.
2. Admin category/product/variant/media management and shop settings.
3. Store product detail, on-demand 3D, variant selection, persistent cart.
4. Atomic guest checkout, order access, shipping quote, private proof upload.
5. Admin payment verification, production/shipping workflow and tracking.
6. End-to-end security/flow checks and deployment after hosting decisions.

No real product assets, bank account, or admin credentials have been provided. Do not invent them. Track observed progress and limitations in docs/STATUS.md.

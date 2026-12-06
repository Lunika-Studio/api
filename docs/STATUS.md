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

## Ongkir (RajaOngkir/Komerce) dengan cache

- `GET /v1/shipping/destinations?search=` (pencarian kecamatan/kota, cache 30 hari) dan `POST /v1/shipping/rates` (`destinationId` + `items[{slug, quantity}]`). Berat dihitung server dari `products.weight_gram` (produk tanpa berat ditolak 422 `WEIGHT_MISSING`), dibulatkan ke atas per kg; tarif di-cache di tabel `shipping_cache` per asal, tujuan, kelas kg, dan daftar kurir, disegarkan bila lebih tua dari `SHIPPING_CACHE_HOURS` (24); provider gagal memakai cache lama (`stale: true`), tanpa cache 503 `SHIPPING_UNAVAILABLE`; panggilan serempak untuk kunci yang sama digabung. Hasil kosong tidak disimpan.
- Konfigurasi di `api/.env`: `RAJAONGKIR_API_KEY`, `SHIPPING_ORIGIN_ID` (ID lokasi asal dari pencarian tujuan), `SHIPPING_CACHE_HOURS`. Migrasi `202612060003_shipping_cache.sql` (belum dijalankan di database live saat catatan ini ditulis).
- Local: typecheck dan 81 tes lulus dengan gateway tiruan dan `fetch` tiruan. NOT VERIFIED terhadap API RajaOngkir sungguhan: format `courier` dengan banyak kurir, nama layanan, kuota (Starter 100 hit per hari, gratis), dan syarat layanan soal menyimpan hasil.

### Ongkir: uji dengan API RajaOngkir asli (kunci di `api/.env`)

- Asal toko: ID 6546 (JATISARI, JATIASIH, BEKASI, JAWA BARAT, 17426), sudah diisi di `SHIPPING_ORIGIN_ID` lokal. Format beberapa kurir dipisah titik dua terbukti: satu hit `calculate/domestic-cost` untuk `jne:jnt:sicepat:anteraja:lion:ninja` mengembalikan 20 tarif (Ninja tidak muncul di rute uji). Respons memuat layanan kargo (JNE Trucking sampai Rp 550.000, AnterAja Cargo/Mini Cargo/Document, Lion BigPack, SiCepat Gokil) yang tidak cocok untuk paket kecil; `komerceShippingGateway` menyaringnya (tes 82 lulus), menyisakan 11 opsi untuk rute uji Bekasi → Jakarta Pusat 1 kg (Rp 7.100–60.000). Pencarian lokasi kini minimal 4 huruf (setiap pencarian unik = 1 hit).
- Pemakaian kuota saat uji: 4 hit (2 pencarian, 2 hitung ongkir) dari 100 per hari. NOT VERIFIED: alur penuh `/v1/shipping/*` terhadap database live (migrasi `202612060003` belum dijalankan, dan produk belum punya berat), dan perilaku saat kuota 100 hit habis.

### Ekspedisi diatur dari dashboard

- Daftar kurir pindah dari env ke tabel `shipping_couriers` (migrasi `202612060004_shipping_couriers.sql`, belum dijalankan di database live): 13 kode dari halaman "Courier Availability" RajaOngkir plus `anteraja` (tidak ada di daftar itu tetapi terbukti menjawab di API). Aktif sejak awal: jne, jnt, sicepat, anteraja, lion, ninja; sisanya mati, Sentral Cargo (kargo besar) sengaja mati. Env `SHIPPING_COURIERS` dihapus.
- Admin: `GET /v1/admin/shipping/couriers` dan `PATCH /v1/admin/shipping/couriers/:code` (`{ active }`). `POST /v1/shipping/rates` membaca kurir aktif tiap permintaan dan memakainya sebagai bagian kunci cache, jadi perubahan langsung berlaku; tanpa kurir aktif jawabannya 503 `NO_COURIER_ENABLED`.
- Local: typecheck dan 88 tes lulus. NOT VERIFIED terhadap database live.

### Pesanan, pengamanan checkout, email (2026-12-06)

- Rute pesanan tamu (`POST /v1/orders`, `GET /v1/orders/:nomor`, unggah bukti `payment-proof/upload-url` dan `payment-submission`, baca bukti `payment-proof`) dan admin (daftar, detail, ubah status, bukti, `checkout-settings`). Harga, berat, ongkir, dan kustomisasi dihitung ulang server; kode unik 1–99 per total aktif; kedaluwarsa 1 jam; stok dicadangkan. Migrasi `0005`–`0008` sudah diterapkan di database live: pesanan/QRIS, email pembeli, rate limit + `orders.client_hash`, bucket `order-previews`.
- Anti-abuse: penghitung `rate_limits` di DB, kunci klien dari IP asli (hanya dipercaya dengan `PROXY_SHARED_SECRET`), batas pesanan menunggu 3/email, 3/WhatsApp, 5/jaringan dengan advisory lock, anggaran RajaOngkir harian dipisah (pencarian vs tarif), Turnstile (`TURNSTILE_SECRET_KEY`, kosong = dilewati), nama dibatasi karakter, email pembeli maksimal 12 per alamat per hari.
- Email (SMTP via nodemailer, `SMTP_*`, `MAIL_FROM`; `STORE_URL`, `DASHBOARD_URL`, `EMAIL_LOGO_URL`): HTML bermerek dengan kartu barang dan teks cadangan, semua teks pembeli di-escape, penerima BCC, tanpa token akses. Snapshot desain divalidasi dari byte awal (maks 150 KB) dan disimpan di bucket publik `order-previews`.
- Local: typecheck, build, dan 123 tes lulus (gateway, captcha, mailer, dan storage tiruan; PGlite). `npm audit --omit=dev`: 0 kerentanan. Alur nyata terhadap Supabase dan SMTP Hostinger: PASS untuk pesanan, unggah bukti, snapshot, dan email masuk ke inbox admin dan pembeli.
- NOT VERIFIED: kunci advisory lock di Postgres asli di bawah beban serempak (PGlite memproses transaksi berurutan), kunci Turnstile asli, kemampuan email lolos spam (SPF/DKIM/DMARC), dan pengaturan Supabase live (signup, RLS, kebijakan bucket). Lihat `SECURITY.md` di folder induk.

## Pembaruan konteks verifikasi — 2026-12-06

Catatan NOT VERIFIED sebelumnya untuk Turnstile asli, kesamaan proxy secret, Supabase live, dan DNS telah ditindaklanjuti (lihat `../../SECURITY.md` dari folder dokumen ini). Pemilik mengonfirmasi Turnstile dev; proxy secret cocok; signup publik dimatikan, password minimum 10, RLS 15/15, bucket bukti privat, Redirect URLs tanpa wildcard; SPF/DKIM tersedia, DMARC masih p=none. Uji beban advisory lock di Postgres asli, pengaturan Production, retensi, dan kelolosan spam penuh tetap belum selesai. 123 tes adalah hasil verifikasi terakhir Claude, bukan uji ulang saat pembaruan docs.

## Ringkasan beranda admin — 2026-12-06 (lokal, belum commit/push)

- `GET /v1/admin/dashboard?days=7|30` memakai guard admin, satu snapshot query untuk tanggal WIB, nol pada hari tanpa transaksi, jumlah pesanan periode, pendapatan barang terkonfirmasi berdasarkan paid_at, antrean lintas periode dan lima pesanan terakhir. Tidak mengembalikan token, alamat, email atau bukti bayar. Tidak memutasi status expired.
- Pendapatan tidak menyertakan ongkir/kode unik dan tidak menghitung pesanan cancelled; antrean awaiting_payment mengabaikan batas bayar yang sudah lewat. Endpoint tidak memerlukan migrasi baru.
- PASS: typecheck, build, 126 tes API. Tiga tes baru mencakup 401/403/period invalid, toko kosong 7/30 hari, batas awal periode WIB, zero fill, revenue vs ongkir/kode unik, pembatalan, antrean sepanjang waktu dan expired tanpa mutasi. PGlite/gateway tiruan, bukan uji beban production.
- PASS Chrome: admin asli membaca data dev melalui API lokal untuk beranda; tidak membuat atau mengubah pesanan dalam pemeriksaan ini. Endpoint belum tersedia di deployment sampai perubahan API didorong atas permintaan pemilik.

## Sinkronisasi handoff setelah push — 2026-12-06

Perubahan sesi ini sudah didorong ke development: API e89dc25, dashboard cac45a1, store 1c33718. Keterangan “belum commit/push” pada log sebelumnya adalah riwayat saat pengujian. Pemeriksaan sebelum push: typecheck/build ketiga repo dan 126 tes API lulus. Deployment dev terpicu, tetapi kesiapan deployment terakhir belum diperiksa. Dokumen keamanan gabungan ada di [SECURITY.md](../../SECURITY.md); checklist belum semuanya selesai. Pembaruan dokumen ini belum commit/push.

## Domain store baru — 2026-12-06

- Vercel store: dev.lunikastudio.com terhubung ke Preview branch development; lunikastudio.com terhubung ke Production tanpa redirect ke www. Kedua domain berstatus Valid Configuration dan HTTPS publik 200.
- Hostinger DNS: CNAME dev ke ccc6cbe5f0c2cb0c.vercel-dns-017.com (TTL 300), A @ diubah dari 2.57.91.91 ke 216.198.79.1 (TTL 300), sesuai target project Vercel. MX, SPF, DKIM, DMARC dan record lain dipertahankan.
- API env Vercel: STORE_URL Preview=https://dev.lunikastudio.com, Production=https://lunikastudio.com. API Preview e89dc25 di-redeploy dengan env terbaru, deployment EwuJAtHgH2AQ43SC9Tdakqg4NF7d Ready dan memakai alias dev-api. Env Production tersimpan untuk deployment berikutnya; tidak merilis aplikasi terbaru ke Production.
- PASS Chrome: domain dev baru menampilkan katalog. Apex menampilkan deployment produksi lama (masih bertuliskan Lulika, katalog error), sehingga HTTPS 200 tidak berarti siap go-live. Domain store.lunikastudio.com tidak ditemukan pada daftar domain project. Domain dev-store lama masih alias untuk mempertahankan tautan/cookie pesanan lama selama transisi; belum dilepas.
- Default STORE_URL pada source API, contoh env dan tes email disesuaikan; typecheck/build dan 126 tes lulus. Perubahan source/docs lokal belum commit/push. MAINTENANCE_MODE juga masih lokal, belum dipasang ke deployment.

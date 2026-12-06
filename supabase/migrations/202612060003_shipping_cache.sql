-- Cache hasil API ongkir (pencarian tujuan dan tarif) supaya kuota hit harian provider tidak habis.
-- Kunci memuat asal, tujuan, dan kelas berat; baris disegarkan bila lebih tua dari TTL saat ada yang membutuhkannya.
create table public.shipping_cache (
  key text primary key check (length(key) between 1 and 300),
  payload jsonb not null,
  fetched_at timestamptz not null default now()
);

alter table public.shipping_cache enable row level security;
revoke all on table public.shipping_cache from public, anon, authenticated;
grant select, insert, update, delete on table public.shipping_cache to service_role;

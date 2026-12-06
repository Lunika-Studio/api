-- Penghitung batas pemakaian (rate limit, anggaran harian provider) yang tahan cold start dan berlaku lintas instance.
create table public.rate_limits (
  key text not null,
  window_start timestamptz not null,
  count integer not null check (count >= 0),
  primary key (key, window_start)
);
create index rate_limits_window_idx on public.rate_limits(window_start);

alter table public.rate_limits enable row level security;
revoke all on table public.rate_limits from public, anon, authenticated;
grant select, insert, update, delete on table public.rate_limits to service_role;

-- Hash IP pembeli (bukan IP mentah) untuk membatasi pesanan yang menunggu pembayaran per perangkat/jaringan.
alter table public.orders add column client_hash text;
create index orders_pending_email_idx on public.orders (lower(email)) where status = 'awaiting_payment';
create index orders_pending_whatsapp_idx on public.orders (whatsapp) where status = 'awaiting_payment';
create index orders_pending_client_idx on public.orders (client_hash) where status = 'awaiting_payment';

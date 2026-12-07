-- Token akses tambahan untuk halaman pesanan pembeli: tautan di email dan tautan dari admin, selain token bawaan saat checkout.
-- Hanya hash yang disimpan (seperti token bawaan); token asli ikut di tautan dan tidak pernah disimpan. Maksimal beberapa token per pesanan (lihat orders.ts).
create table public.order_access_tokens (
  token_hash text primary key check (token_hash ~ '^[a-f0-9]{64}$'),
  order_id uuid not null references public.orders(id) on delete cascade,
  created_at timestamptz not null default now()
);
create index order_access_tokens_order_idx on public.order_access_tokens (order_id, created_at desc);
alter table public.order_access_tokens enable row level security;
revoke all on public.order_access_tokens from anon, authenticated;

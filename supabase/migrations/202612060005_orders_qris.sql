-- Total adalah kolom turunan; nilai pokok dan ongkir tetap utuh saat rumus ditambah kode unik.
alter table public.orders
  drop constraint orders_status_check,
  add constraint orders_status_check check (status in (
    'pending_shipping', 'awaiting_payment', 'payment_verification', 'paid',
    'in_production', 'ready_to_ship', 'shipped', 'completed', 'cancelled', 'expired'
  )),
  alter column expires_at set default now() + interval '1 hour',
  add column request_hash text check (request_hash ~ '^[a-f0-9]{64}$'),
  add column shipping_destination jsonb,
  add column shipping_location jsonb,
  add column shipping_service text,
  add column payment_unique_code smallint not null default 0 check (payment_unique_code between 0 and 99),
  add column qris_image_path text not null default '/payment/qris.png',
  add column payment_submitted_at timestamptz;
alter table public.orders drop column total;
alter table public.orders add column total bigint generated always as (subtotal + coalesce(shipping_cost, 0) + payment_unique_code) stored;
create unique index orders_active_total_unique on public.orders(total)
  where status in ('awaiting_payment', 'payment_verification') and request_hash is not null;

alter table public.order_items
  add column product_id uuid references public.products(id) on delete set null,
  add column product_slug text not null default '',
  add column customization jsonb,
  add column options jsonb not null default '[]'::jsonb,
  add column image_url text;

create table public.order_daily_sequences (
  order_date date primary key,
  last_number integer not null check (last_number > 0)
);
alter table public.order_daily_sequences enable row level security;
revoke all on public.order_daily_sequences from public, anon, authenticated;
grant select, insert, update, delete on public.order_daily_sequences to service_role;

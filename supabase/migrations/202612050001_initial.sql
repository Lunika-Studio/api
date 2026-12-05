create table public.admin_users (
  user_id uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

create table public.categories (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(name) between 1 and 100),
  slug text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  created_at timestamptz not null default now()
);

create table public.products (
  id uuid primary key default gen_random_uuid(),
  category_id uuid references public.categories(id) on delete set null,
  name text not null check (length(name) between 1 and 150),
  slug text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  description text not null default '',
  material text not null default '',
  dimensions text not null default '',
  production_days integer not null default 3 check (production_days between 0 and 365),
  active boolean not null default false,
  featured boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.product_variants (
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null references public.products(id) on delete cascade,
  sku text not null unique,
  color text not null default '',
  color_hex text check (color_hex ~ '^#[0-9A-Fa-f]{6}$'),
  size text not null default '',
  price integer not null check (price between 1 and 100000000),
  stock integer not null default 0 check (stock >= 0),
  made_to_order boolean not null default false,
  active boolean not null default true,
  unique (product_id, color, size)
);

create table public.product_assets (
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null references public.products(id) on delete cascade,
  kind text not null check (kind in ('image', 'model')),
  storage_path text not null unique,
  alt_text text not null default '',
  sort_order integer not null default 0 check (sort_order >= 0),
  created_at timestamptz not null default now(),
  check ((kind = 'image' and storage_path ~* '\.(webp|png|jpe?g)$') or (kind = 'model' and storage_path ~* '\.glb$'))
);

create table public.shop_settings (
  id boolean primary key default true check (id),
  bank_name text not null default '',
  bank_account_number text not null default '',
  bank_account_name text not null default '',
  whatsapp_number text not null default '',
  checkout_enabled boolean not null default false,
  updated_at timestamptz not null default now()
);
insert into public.shop_settings (id) values (true);

create table public.orders (
  id uuid primary key default gen_random_uuid(),
  order_number text not null unique,
  token_hash text not null unique check (token_hash ~ '^[a-f0-9]{64}$'),
  idempotency_key uuid not null unique,
  customer_name text not null check (length(customer_name) between 2 and 100),
  whatsapp text not null check (whatsapp ~ '^\+?[0-9]{9,15}$'),
  shipping_address text not null check (length(shipping_address) between 15 and 1000),
  notes text not null default '' check (length(notes) <= 1000),
  status text not null default 'pending_shipping' check (status in (
    'pending_shipping', 'awaiting_payment', 'payment_verification', 'paid',
    'in_production', 'ready_to_ship', 'shipped', 'completed', 'cancelled'
  )),
  subtotal bigint not null check (subtotal > 0),
  shipping_cost integer check (shipping_cost >= 0),
  total bigint generated always as (subtotal + coalesce(shipping_cost, 0)) stored,
  courier text,
  tracking_number text,
  expires_at timestamptz not null default now() + interval '3 days',
  paid_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (status in ('pending_shipping', 'cancelled') or shipping_cost is not null),
  check (status not in ('paid', 'in_production', 'ready_to_ship', 'shipped', 'completed') or paid_at is not null),
  check (status not in ('shipped', 'completed') or (length(trim(courier)) > 0 and length(trim(tracking_number)) > 0 and courier is not null and tracking_number is not null))
);

create table public.order_items (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete cascade,
  variant_id uuid references public.product_variants(id) on delete set null,
  product_name text not null,
  sku text not null,
  variant_label text not null,
  unit_price integer not null check (unit_price between 1 and 100000000),
  quantity integer not null check (quantity between 1 and 99),
  reserved_stock boolean not null,
  line_total bigint generated always as (unit_price::bigint * quantity) stored
);

create table public.payment_proofs (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete cascade,
  storage_path text not null unique,
  mime_type text not null check (mime_type in ('image/jpeg', 'image/png', 'image/webp')),
  size_bytes integer not null check (size_bytes between 1 and 3145728),
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  review_note text,
  reviewed_by uuid references auth.users(id) on delete set null,
  reviewed_at timestamptz,
  created_at timestamptz not null default now(),
  check (status = 'pending' or reviewed_at is not null)
);

create table public.order_status_history (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete cascade,
  from_status text,
  to_status text not null,
  note text not null default '',
  changed_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

create index products_category_idx on public.products(category_id);
create index products_catalog_idx on public.products(active, created_at desc);
create index product_variants_product_idx on public.product_variants(product_id);
create index product_assets_product_idx on public.product_assets(product_id, sort_order);
create index orders_status_idx on public.orders(status, created_at desc);
create index orders_expiry_idx on public.orders(expires_at) where status in ('pending_shipping', 'awaiting_payment');
create index order_items_order_idx on public.order_items(order_id);
create index order_items_variant_idx on public.order_items(variant_id);
create index payment_proofs_order_idx on public.payment_proofs(order_id);
create index order_history_order_idx on public.order_status_history(order_id, created_at);

create function public.set_updated_at() returns trigger language plpgsql
set search_path = '' as $$
begin
  new.updated_at = now();
  return new;
end;
$$;
revoke all on function public.set_updated_at() from public, anon, authenticated;

create trigger products_updated_at before update on public.products for each row execute function public.set_updated_at();
create trigger orders_updated_at before update on public.orders for each row execute function public.set_updated_at();
create trigger shop_settings_updated_at before update on public.shop_settings for each row execute function public.set_updated_at();

-- Browser roles use Auth and Storage only; business authorization belongs to Fastify.
do $$
declare table_name text;
begin
  foreach table_name in array array[
    'admin_users', 'categories', 'products', 'product_variants', 'product_assets',
    'shop_settings', 'orders', 'order_items', 'payment_proofs', 'order_status_history'
  ] loop
    execute format('alter table public.%I enable row level security', table_name);
    execute format('revoke all on table public.%I from public, anon, authenticated', table_name);
    execute format('grant select, insert, update, delete on table public.%I to service_role', table_name);
  end loop;
end;
$$;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  ('products', 'products', true, 20971520, array['image/jpeg', 'image/png', 'image/webp', 'model/gltf-binary']),
  ('payment-proofs', 'payment-proofs', false, 3145728, array['image/jpeg', 'image/png', 'image/webp']);

-- No browser upload/list/read policies: only the API can authorize private file operations.

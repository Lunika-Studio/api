-- Produk: harga satu per produk, flag stok, SEO title, dan kustomisasi.
-- Harga sebelumnya per varian; sekarang semua varian satu harga, jadi harga pindah ke products.

alter table public.products
  add column seo_title text not null default '' check (length(seo_title) <= 150),
  add column price integer check (price between 1 and 100000000),
  add column weight_gram integer check (weight_gram between 1 and 100000),
  -- false: selalu tersedia (made-to-order), stok tidak dicek. true: stok varian dipakai.
  add column track_stock boolean not null default false,
  add column has_customization boolean not null default false,
  -- Konfigurasi per jenis produk custom (mis. {"pricePerExtraCharacter": 5000}); bentuknya divalidasi API.
  add column customization jsonb not null default '{}'::jsonb check (jsonb_typeof(customization) = 'object');

-- Data lama: harga terendah varian, stok dilacak bila tidak ada varian made-to-order.
update public.products p set
  price = v.min_price,
  track_stock = not v.any_made_to_order
from (
  select product_id, min(price) as min_price, bool_or(made_to_order) as any_made_to_order
  from public.product_variants group by product_id
) v
where v.product_id = p.id;

-- Produk tanpa harga tidak boleh tayang.
update public.products set active = false where price is null;
alter table public.products add constraint products_active_requires_price check (not active or price is not null);

alter table public.product_variants drop column price, drop column made_to_order;

-- Desain yang dibagikan pembeli lewat tautan pendek (/d/<id>) beserta gambar tampilan 3D-nya untuk pratinjau tautan.
-- Hanya parameter desain (teks, font, warna) dan nama berkas gambar; tidak ada data pribadi. Dihapus otomatis setelah 30 hari oleh job maintenance.
create table public.shared_designs (
  id text primary key check (id ~ '^[A-Za-z0-9]{8}$'),
  product_slug text not null check (product_slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and length(product_slug) <= 100),
  design jsonb not null check (jsonb_typeof(design) = 'object' and length(design::text) <= 1000),
  image_path text check (image_path is null or length(image_path) <= 200),
  created_at timestamptz not null default now()
);
create index shared_designs_created_idx on public.shared_designs (created_at);
alter table public.shared_designs enable row level security;
revoke all on public.shared_designs from anon, authenticated;

-- Publik karena crawler (WhatsApp, Telegram) harus bisa memuat gambar; nama berkas acak dan isinya hanya gambar tampilan desain.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('share-previews', 'share-previews', true, 307200, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;

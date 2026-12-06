-- Filament yang tersedia (warna + jenis). Pilihan warna di toko diambil dari sini.
create table public.filaments (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(name) between 1 and 60),
  color_hex text not null check (color_hex ~ '^#[0-9a-f]{6}$'),
  material text not null check (length(material) between 1 and 30),
  active boolean not null default true,
  sort_order integer not null default 0 check (sort_order >= 0),
  created_at timestamptz not null default now()
);
create unique index filaments_name_material_idx on public.filaments (lower(name), material);
create index filaments_active_idx on public.filaments (active, sort_order, name);

alter table public.filaments enable row level security;
revoke all on table public.filaments from public, anon, authenticated;
grant select, insert, update, delete on table public.filaments to service_role;

-- Warna awal sama dengan pilihan di pratinjau clicker sebelum tabel ini ada; admin bisa mengubahnya di dashboard.
insert into public.filaments (name, color_hex, material, sort_order) values
  ('Putih', '#f4f1ea', 'PLA', 1),
  ('Kuning', '#f7d84a', 'PLA', 2),
  ('Biru muda', '#9ad0ee', 'PLA', 3),
  ('Biru', '#3aa6cf', 'PLA', 4),
  ('Ungu', '#a688d6', 'PLA', 5),
  ('Merah', '#e03a3a', 'PLA', 6),
  ('Oranye', '#f08a1c', 'PLA', 7),
  ('Pink', '#ff7aa8', 'PLA', 8),
  ('Hijau', '#3fae7a', 'PLA', 9),
  ('Biru tua', '#25365f', 'PLA', 10),
  ('Hitam', '#2b2d31', 'PLA', 11);

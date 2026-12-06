-- Kurir yang dipakai toko saat menghitung ongkir; admin menyalakan dan mematikannya dari dashboard.
-- Kode mengikuti parameter `courier` RajaOngkir/Komerce. Tarif yang di-cache memakai daftar kurir aktif sebagai bagian kunci.
create table public.shipping_couriers (
  code text primary key check (code ~ '^[a-z0-9]{2,20}$'),
  name text not null check (length(name) between 1 and 60),
  active boolean not null default false,
  sort_order integer not null default 0 check (sort_order >= 0)
);

alter table public.shipping_couriers enable row level security;
revoke all on table public.shipping_couriers from public, anon, authenticated;
grant select, insert, update, delete on table public.shipping_couriers to service_role;

-- Kurir populer aktif sejak awal; sisanya mati sampai admin menyalakannya. Sentral Cargo khusus kargo besar, jadi mati.
insert into public.shipping_couriers (code, name, active, sort_order) values
  ('jne', 'JNE', true, 1),
  ('jnt', 'J&T Express', true, 2),
  ('sicepat', 'SiCepat', true, 3),
  ('anteraja', 'AnterAja', true, 4),
  ('lion', 'Lion Parcel', true, 5),
  ('ninja', 'Ninja Xpress', true, 6),
  ('spx', 'SPX', false, 7),
  ('ide', 'IDExpress', false, 8),
  ('sap', 'SAP Express', false, 9),
  ('pos', 'POS Indonesia', false, 10),
  ('tiki', 'TIKI', false, 11),
  ('wahana', 'Wahana Express', false, 12),
  ('rex', 'Royal Express Asia', false, 13),
  ('sentral', 'Sentral Cargo', false, 14);

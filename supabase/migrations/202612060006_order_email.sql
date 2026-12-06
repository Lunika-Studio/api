-- Email pembeli untuk kabar progres pesanan. Pesanan lama tidak punya email, jadi kolomnya boleh kosong.
alter table public.orders
  add column email text check (email is null or email ~* '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$');

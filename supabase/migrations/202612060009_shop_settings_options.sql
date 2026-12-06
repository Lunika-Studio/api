-- Pengaturan toko yang bisa diubah owner dari dashboard: mode maintenance, batas waktu pembayaran, dan rentang kode unik.
alter table public.shop_settings
  add column maintenance_mode boolean not null default false,
  add column payment_window_minutes integer not null default 60 check (payment_window_minutes between 15 and 1440),
  add column unique_code_max smallint not null default 99 check (unique_code_max in (99, 999));

-- Rentang kode unik bisa 1-999, jadi batas kolom pada pesanan ikut dilonggarkan (pesanan lama tetap valid).
alter table public.orders
  drop constraint orders_payment_unique_code_check,
  add constraint orders_payment_unique_code_check check (payment_unique_code between 0 and 999);

-- Snapshot desain pelanggan (thumbnail 3D) untuk kartu barang di email, dashboard, dan halaman pesanan.
-- Publik karena klien email harus bisa memuatnya; nama berkas acak (UUID) dan isinya hanya gambar tampilan desain.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('order-previews', 'order-previews', true, 204800, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;

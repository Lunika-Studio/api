# Template email Supabase Auth

Format mengikuti `bbb-api` (`resources/views/emails/template.blade.php`): kartu 640px, logo di atas, judul, paragraf, catatan, satu tombol aksi, footer otomatis. Warna memakai palet Lunika.

Supabase tidak membaca file ini otomatis. Tempel isinya di Supabase → Authentication → Emails → Templates, lalu isi subject:

| Template Supabase | File | Subject |
| --- | --- | --- |
| Invite user | `invite.html` | Kamu diundang menjadi admin Lunika Studio |
| Reset password | `reset-password.html` | Atur ulang password admin Lunika Studio |

- Tombol memakai `{{ .ConfirmationURL }}` (variabel Supabase).
- Logo diambil dari `https://dev-dashboard.lunikastudio.com/brand/lunika-horizontal-header.png`. Ganti ke domain dashboard produksi saat sudah ada.
- Custom SMTP Supabase sudah aktif lewat mailbox Hostinger `no-reply@lunikastudio.com` (smtp.hostinger.com:465), jadi email tidak lagi terbatas ke anggota tim Supabase. Template di Supabase ditempel dari file ini (lewat editor Templates).

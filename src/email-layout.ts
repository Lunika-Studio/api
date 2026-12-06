export interface EmailLinks { store: string; dashboard: string; logo: string }
export interface EmailBadge { label: string; color: string; background: string }
export interface EmailItem {
  name: string;
  quantity: number;
  unitPrice: string;
  total: string;
  summary: string;
  options: { label: string; value: string; color?: string }[];
  image: string | null;
}
export interface EmailContent {
  preheader: string;
  title: string;
  badge?: EmailBadge;
  paragraphs: string[];
  rows?: [string, string][];
  items?: EmailItem[];
  action?: { label: string; url: string };
  note?: string;
}

/** Semua teks dari pengguna (nama, ringkasan item) wajib lewat sini sebelum masuk HTML. */
export const esc = (value: string) => value
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

const HEX = /^#[0-9a-fA-F]{3,8}$/;

// Kartu barang: foto produk (atau kotak inisial bila belum ada foto), nama, jumlah x harga, ringkasan, pilihan warna, dan subtotal barang.
const itemCard = (item: EmailItem) => {
  const picture = item.image
    ? `<img src="${esc(item.image)}" width="84" height="112" alt="${esc(item.name)}" style="display:block;width:84px;height:112px;border-radius:8px;border:1px solid #e3d6c4;object-fit:cover;background:#fffaf2;">`
    : `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td width="84" height="112" align="center" valign="middle" style="width:84px;height:112px;border-radius:8px;border:1px solid #e3d6c4;background:#ece0cf;font-size:26px;font-weight:700;color:#9d3f27;">${esc(item.name.trim().charAt(0).toUpperCase() || '·')}</td></tr></table>`;
  const options = item.options.map(option => {
    const swatch = option.color && HEX.test(option.color)
      ? `<span style="display:inline-block;width:10px;height:10px;border-radius:50%;background:${option.color};border:1px solid #cbbba8;margin-right:6px;vertical-align:middle;"></span>`
      : '';
    return `<div style="margin-top:3px;font-size:13px;line-height:1.45;color:#655447;">${swatch}${esc(option.label)}: ${esc(option.value)}</div>`;
  }).join('');
  return `
        <tr><td style="padding-bottom:10px;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;background:#f6ecde;border:1px solid #e3d6c4;border-radius:10px;">
            <tr>
              <td width="108" valign="top" style="width:108px;padding:12px;">${picture}</td>
              <td valign="top" style="padding:12px 12px 12px 0;">
                <div style="font-size:16px;line-height:1.35;font-weight:700;color:#36291f;">${esc(item.name)}</div>
                <div style="margin-top:4px;font-size:13px;line-height:1.45;color:#655447;white-space:nowrap;">${item.quantity} × ${esc(item.unitPrice)}</div>
                <div style="margin-top:2px;font-size:16px;line-height:1.4;font-weight:700;color:#9d3f27;white-space:nowrap;">${esc(item.total)}</div>
                ${item.summary ? `<div style="margin-top:6px;font-size:14px;line-height:1.45;color:#4a3a2d;">${esc(item.summary)}</div>` : ''}
                ${options}
              </td>
            </tr>
          </table>
        </td></tr>`;
};

// Gaya mengikuti email reset password (supabase/email-templates): krem, kartu putih tulang, tombol terakota. Tabel dan gaya inline agar aman di klien email.
export function renderEmail(content: EmailContent, links: EmailLinks): string {
  const badge = content.badge
    ? `<span style="display:inline-block;padding:5px 12px;border-radius:999px;font-size:13px;font-weight:700;line-height:1.2;color:${content.badge.color};background:${content.badge.background};">${esc(content.badge.label)}</span>`
    : '';
  const paragraphs = content.paragraphs.map(text => `<p style="margin:0 0 16px;font-size:16px;line-height:1.65;color:#4a3a2d;">${esc(text)}</p>`).join('');
  const rows = content.rows?.length
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;margin:8px 0 18px;border-top:1px solid #e3d6c4;">${content.rows.map(([label, value]) => `
        <tr>
          <td style="padding:11px 0;border-bottom:1px solid #e3d6c4;font-size:14px;line-height:1.5;color:#655447;">${esc(label)}</td>
          <td align="right" style="padding:11px 0;border-bottom:1px solid #e3d6c4;font-size:15px;line-height:1.5;font-weight:700;color:#36291f;">${esc(value)}</td>
        </tr>`).join('')}</table>`
    : '';
  const items = content.items?.length
    ? `<p style="margin:6px 0 10px;font-size:13px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;color:#655447;">Barang</p>
       <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;margin-bottom:12px;">${content.items.map(itemCard).join('')}</table>`
    : '';
  const action = content.action
    ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin-top:8px;">
        <tr><td bgcolor="#9d3f27" style="border-radius:7px;"><a href="${esc(content.action.url)}" style="display:inline-block;padding:13px 24px;font-size:16px;line-height:20px;font-weight:700;color:#ffffff;text-decoration:none;border-radius:7px;">${esc(content.action.label)}</a></td></tr>
       </table>`
    : '';
  const note = content.note ? `<p style="margin:18px 0 0;font-size:14px;line-height:1.6;color:#655447;">${esc(content.note)}</p>` : '';
  return `<!doctype html>
<html lang="id">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="x-apple-disable-message-reformatting">
<title>${esc(content.title)}</title>
<style>@media only screen and (max-width: 640px) { .email-shell { padding: 16px !important; } .email-card { padding: 24px !important; } }</style>
</head>
<body style="margin:0;padding:0;background:#f1e5d5;color:#36291f;font-family:Arial,Helvetica,sans-serif;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;">${esc(content.preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;background:#f1e5d5;">
  <tr>
    <td class="email-shell" align="center" style="padding:32px 20px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:640px;background:#fffaf2;border:1px solid #cbbba8;border-radius:10px;">
        <tr>
          <td class="email-card" style="padding:32px;">
            <img src="${esc(links.logo)}" width="240" alt="Lunika Studio" style="display:block;width:240px;max-width:100%;height:auto;margin:0 auto;border:0;">
            <div style="margin:24px 0 14px;">${badge}</div>
            <h1 style="margin:0 0 14px;font-size:24px;line-height:1.3;font-weight:700;color:#36291f;">${esc(content.title)}</h1>
            ${paragraphs}${rows}${items}${action}${note}
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;margin-top:32px;border-top:1px solid #cbbba8;">
              <tr><td style="padding-top:20px;font-size:13px;line-height:1.55;color:#655447;">Email ini dikirim otomatis oleh sistem Lunika Studio. Butuh bantuan? Balas email ini.</td></tr>
            </table>
          </td>
        </tr>
      </table>
    </td>
  </tr>
</table>
</body>
</html>`;
}

import type { OrderDetail } from './contracts/orders.js';
import type { MailMessage } from './mailer.js';

export type OrderMailEvent = 'created' | 'proof' | 'in_production' | 'shipped' | 'completed' | 'cancelled';

const rupiah = (value: number) => `Rp ${new Intl.NumberFormat('id-ID').format(value)}`;
const wib = (iso: string) => `${new Intl.DateTimeFormat('id-ID', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Jakarta' }).format(new Date(iso))} WIB`;
const itemLines = (order: OrderDetail) => order.items.map(item => `- ${item.name} × ${item.quantity}${item.summary ? ` (${item.summary})` : ''}`).join('\n');
const signature = '\nTerima kasih,\nLunika Studio';

/** Email untuk pembeli. Nomor pesanan saja; tautan berisi token akses tidak pernah dikirim lewat email. */
export function buyerMail(event: OrderMailEvent, order: OrderDetail): Omit<MailMessage, 'to'> {
  const head = `Halo ${order.customerName},\n\n`;
  const ref = `Nomor pesanan: ${order.number}`;
  if (event === 'created') {
    return {
      subject: `Pesanan ${order.number} dibuat, silakan bayar`,
      text: `${head}Pesananmu sudah kami terima.\n\n${ref}\nTotal pembayaran: ${rupiah(order.total)} (sudah termasuk kode unik ${rupiah(order.uniqueCode)})\nBayar sebelum: ${wib(order.expiresAt)}\n\n${itemLines(order)}\n\nBayar lewat QRIS di halaman pesananmu, lalu unggah bukti transfer. Bayar sesuai total, jangan dibulatkan.${signature}`,
    };
  }
  if (event === 'proof') {
    return { subject: `Pesanan ${order.number} diterima, pembayaran diperiksa`, text: `${head}Pesanan dan bukti pembayaranmu sudah kami terima. Admin sedang memeriksa pembayaran; kami kabari lagi setelah dikonfirmasi.\n\n${ref}\nTotal pembayaran: ${rupiah(order.total)}\n\n${itemLines(order)}${signature}` };
  }
  if (event === 'in_production') {
    return { subject: `Pembayaran ${order.number} dikonfirmasi, pesananmu dikerjakan`, text: `${head}Pembayaran sudah dikonfirmasi. Pesananmu masuk proses pengerjaan.\n\n${ref}\n\n${itemLines(order)}${signature}` };
  }
  if (event === 'shipped') {
    return { subject: `Pesanan ${order.number} sudah dikirim`, text: `${head}Pesananmu sudah dikirim.\n\n${ref}\nEkspedisi: ${order.courier.toUpperCase()} ${order.service}\nNomor resi: ${order.trackingNumber ?? '-'}${signature}` };
  }
  if (event === 'completed') {
    return { subject: `Pesanan ${order.number} selesai`, text: `${head}Pesananmu sudah selesai. Terima kasih sudah memesan di Lunika Studio.\n\n${ref}${signature}` };
  }
  return { subject: `Pesanan ${order.number} dibatalkan`, text: `${head}Pesananmu dibatalkan. Jika kamu sudah membayar atau merasa ini keliru, balas email ini atau hubungi admin.\n\n${ref}${signature}` };
}

/** Email untuk admin: ada pesanan baru atau bukti bayar yang perlu diperiksa. */
export function adminMail(event: 'created' | 'proof', order: OrderDetail): Omit<MailMessage, 'to'> {
  const detail = `Nomor pesanan: ${order.number}\nPembeli: ${order.customerName}\nTotal: ${rupiah(order.total)}\n\n${itemLines(order)}`;
  if (event === 'created') return { subject: `Pesanan baru ${order.number}`, text: `Ada pesanan baru yang menunggu pembayaran.\n\n${detail}` };
  return { subject: `Bukti bayar masuk: ${order.number}`, text: `Pembeli sudah mengunggah bukti bayar. Periksa di dashboard lalu setujui atau batalkan.\n\n${detail}` };
}

import type { OrderDetail } from './contracts/orders.js';
import type { MailMessage } from './mailer.js';
import { renderEmail, type EmailBadge, type EmailContent, type EmailItem, type EmailLinks } from './email-layout.js';

export type OrderMailEvent = 'created' | 'proof' | 'in_production' | 'shipped' | 'completed' | 'cancelled';
export type BuyerMailEvent = Exclude<OrderMailEvent, 'created'>;
type Mail = Omit<MailMessage, 'to'>;

const rupiah = (value: number) => `Rp ${new Intl.NumberFormat('id-ID').format(value)}`;
const toItem = (item: OrderDetail['items'][number]): EmailItem => ({
  name: item.name, quantity: item.quantity, unitPrice: rupiah(item.unitPrice), total: rupiah(item.unitPrice * item.quantity),
  summary: item.summary, options: item.options, image: item.image,
});
const itemText = (item: EmailItem) => `${item.name} × ${item.quantity}${item.summary ? ` (${item.summary})` : ''}, ${item.total}`;

const WAITING: EmailBadge = { label: 'Menunggu pemeriksaan', color: '#7a4f00', background: '#fbe9c6' };
const BADGES: Record<OrderMailEvent, EmailBadge> = {
  created: { label: 'Pesanan baru', color: '#7a4f00', background: '#fbe9c6' },
  proof: WAITING,
  in_production: { label: 'Sedang dikerjakan', color: '#1f6b3a', background: '#dcefe0' },
  shipped: { label: 'Dikirim', color: '#1d4f91', background: '#dbe8f8' },
  completed: { label: 'Selesai', color: '#1f6b3a', background: '#dcefe0' },
  cancelled: { label: 'Dibatalkan', color: '#8c2a1b', background: '#f6dcd6' },
};

/** Versi teks biasa dari isi yang sama dengan HTML, untuk klien email tanpa HTML. */
const toText = (content: EmailContent, action?: string) => [
  content.title,
  '',
  ...content.paragraphs.flatMap(text => [text, '']),
  ...(content.rows?.map(([label, value]) => `${label}: ${value}`) ?? []),
  ...(content.rows?.length ? [''] : []),
  ...(content.items?.map(item => `- ${itemText(item)}`) ?? []),
  ...(content.items?.length ? [''] : []),
  ...(action ? [action, ''] : []),
  ...(content.note ? [content.note, ''] : []),
  'Terima kasih,',
  'Lunika Studio',
].join('\n');

const build = (subject: string, content: EmailContent, links: EmailLinks): Mail => ({
  subject,
  text: toText(content, content.action ? `${content.action.label}: ${content.action.url}` : undefined),
  html: renderEmail(content, links),
});

/** Email untuk pembeli. `token` = token akses baru khusus tautan di email ini (bukan token bawaan checkout, yang tidak pernah dikirim); dengan itu tombol membuka pesanan di perangkat mana pun. */
export function buyerMail(event: BuyerMailEvent, order: OrderDetail, links: EmailLinks, token?: string): Mail {
  const hello = `Halo ${order.customerName},`;
  const ref: [string, string] = ['Nomor pesanan', order.number];
  const view = { label: 'Lihat pesanan', url: `${links.store}/pesanan/${order.number}${token ? `#${token}` : ''}` };
  const sameDevice = token
    ? 'Tombol ini membuka pesananmu di perangkat mana pun. Tautannya pribadi: jangan dibagikan ke orang lain.'
    : 'Tombol hanya terbuka di browser dan perangkat yang kamu pakai untuk memesan.';
  if (event === 'proof') {
    return build(`Pesanan ${order.number} diterima, pembayaran diperiksa`, {
      preheader: 'Bukti pembayaranmu sudah kami terima dan sedang diperiksa admin.',
      title: 'Pembayaranmu sedang diperiksa', badge: BADGES.proof,
      paragraphs: [hello, 'Pesanan dan bukti pembayaranmu sudah kami terima. Admin sedang memeriksa pembayaran; kami kabari lagi setelah dikonfirmasi.'],
      rows: [ref, ['Total pembayaran', rupiah(order.total)]], items: order.items.map(toItem), action: view, note: sameDevice,
    }, links);
  }
  if (event === 'in_production') {
    return build(`Pembayaran ${order.number} dikonfirmasi, pesananmu dikerjakan`, {
      preheader: 'Pembayaran dikonfirmasi. Pesananmu masuk proses pengerjaan.',
      title: 'Pesananmu mulai dikerjakan', badge: BADGES.in_production,
      paragraphs: [hello, 'Pembayaran sudah dikonfirmasi. Pesananmu masuk proses pengerjaan, dan kami kabari lagi saat dikirim.'],
      rows: [ref], items: order.items.map(toItem), action: view, note: sameDevice,
    }, links);
  }
  if (event === 'shipped') {
    return build(`Pesanan ${order.number} sudah dikirim`, {
      preheader: `Pesananmu dikirim${order.trackingNumber ? `, nomor resi ${order.trackingNumber}` : ''}.`,
      title: 'Pesananmu sudah dikirim', badge: BADGES.shipped,
      paragraphs: [hello, 'Pesananmu sudah diserahkan ke ekspedisi. Pakai nomor resi di bawah untuk melacak paketnya.'],
      rows: [ref, ['Ekspedisi', `${order.courier.toUpperCase()} ${order.service}`], ['Nomor resi', order.trackingNumber ?? '-']], action: view, note: sameDevice,
    }, links);
  }
  if (event === 'completed') {
    return build(`Pesanan ${order.number} selesai`, {
      preheader: 'Pesananmu sudah selesai. Terima kasih sudah memesan di Lunika Studio.',
      title: 'Pesananmu selesai', badge: BADGES.completed,
      paragraphs: [hello, 'Pesananmu sudah selesai. Terima kasih sudah memesan di Lunika Studio, kami senang bisa membuatnya untukmu.'],
      rows: [ref],
    }, links);
  }
  return build(`Pesanan ${order.number} dibatalkan`, {
    preheader: 'Pesananmu dibatalkan.',
    title: 'Pesananmu dibatalkan', badge: BADGES.cancelled,
    paragraphs: [hello, 'Pesananmu dibatalkan. Jika kamu sudah membayar atau merasa ini keliru, balas email ini atau hubungi admin.'],
    rows: [ref],
  }, links);
}

/** Email untuk admin: ada pesanan baru atau bukti bayar yang perlu diperiksa. */
export function adminMail(event: 'created' | 'proof', order: OrderDetail, links: EmailLinks): Mail {
  const rows: [string, string][] = [['Nomor pesanan', order.number], ['Pembeli', order.customerName], ['Total', rupiah(order.total)]];
  const action = { label: 'Buka di dashboard', url: `${links.dashboard}/pesanan/${order.number}` };
  if (event === 'created') {
    return build(`Pesanan baru ${order.number}`, {
      preheader: `Pesanan baru dari ${order.customerName}, menunggu pembayaran.`,
      title: 'Ada pesanan baru', badge: BADGES.created,
      paragraphs: ['Ada pesanan baru yang menunggu pembayaran.'], rows, items: order.items.map(toItem), action,
    }, links);
  }
  return build(`Bukti bayar masuk: ${order.number}`, {
    preheader: `${order.customerName} sudah mengunggah bukti bayar.`,
    title: 'Bukti bayar perlu diperiksa', badge: WAITING,
    paragraphs: ['Pembeli sudah mengunggah bukti bayar. Periksa di dashboard lalu setujui atau batalkan.'], rows, items: order.items.map(toItem), action,
  }, links);
}

export interface DailyRecap {
  date: string; created: number; paid: number; revenue: number; expired: number;
  monthCreated: number; monthPaid: number; monthRevenue: number;
  queue: { awaitingPayment: number; paymentVerification: number; staleVerification: number; inProduction: number; shipped: number };
}

/** Rekap harian untuk admin: angka kemarin (WIB), bulan berjalan, dan antrean saat ini. Tanpa data pembeli. */
export function recapMail(recap: DailyRecap, links: EmailLinks): Mail {
  const { queue } = recap;
  const rows: [string, string][] = [
    ['Pesanan baru', String(recap.created)], ['Pesanan dibayar', String(recap.paid)], ['Omzet barang', rupiah(recap.revenue)], ['Kedaluwarsa', String(recap.expired)],
    ['Bulan ini, pesanan baru', String(recap.monthCreated)], ['Bulan ini, dibayar', String(recap.monthPaid)], ['Bulan ini, omzet barang', rupiah(recap.monthRevenue)],
    ['Menunggu pembayaran', String(queue.awaitingPayment)], ['Menunggu verifikasi', String(queue.paymentVerification)], ['Sedang dikerjakan', String(queue.inProduction)], ['Dikirim', String(queue.shipped)],
  ];
  const paragraphs = [`Ringkasan toko untuk tanggal ${recap.date}.`];
  if (queue.staleVerification > 0) paragraphs.push(`${queue.staleVerification} pesanan sudah lebih dari 12 jam menunggu verifikasi pembayaran. Periksa di dashboard.`);
  return build(`Rekap harian Lunika, ${recap.date}`, {
    preheader: `${recap.created} pesanan baru, ${recap.paid} dibayar, omzet barang ${rupiah(recap.revenue)}.`,
    title: 'Rekap harian', badge: { label: recap.date, color: '#1d4f91', background: '#dbe8f8' },
    paragraphs, rows, action: { label: 'Buka dashboard', url: links.dashboard },
    note: 'Omzet dihitung dari harga barang tanpa ongkir, hanya untuk pesanan yang sudah dibayar.',
  }, links);
}

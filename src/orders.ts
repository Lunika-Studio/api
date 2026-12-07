import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Database, Queryable } from './database.js';
import type { AuthGateway } from './auth-gateway.js';
import type { ShippingRatesInput, ShippingRateList, ShippingDestination } from './contracts/index.js';
import { createOrderSchema, orderNumberSchema, adminOrderTransitionSchema, paymentProofUploadSchema, paymentSubmissionSchema, paymentProofTypes, MAX_PAYMENT_PROOF_BYTES, type OrderDetail, type CustomerOrderStatus } from './contracts/orders.js';
import { priceOrderItem, type OrderProduct, type OrderFilament } from './order-pricing.js';
import { HttpError } from './errors.js';
import { createAdminGuard } from './admin-auth.js';
import { publicProductUrl } from './products.js';
import { adminMail, buyerMail, type OrderMailEvent } from './order-emails.js';
import type { EmailLinks } from './email-layout.js';
import type { MailGateway } from './mailer.js';
import { consume } from './abuse.js';
import type { CaptchaVerifier } from './captcha.js';
import { ORDER_PREVIEW_BUCKET, PAYMENT_PROOF_BUCKET, StorageGatewayError, type StorageGateway } from './storage-gateway.js';

const MAX_ACCESS_TOKENS = 20;
const sha = (value: string) => createHash('sha256').update(value).digest('hex');
const iso = (value: string | Date) => new Date(value).toISOString();
const limits = (max: number) => ({ config: { rateLimit: { max, timeWindow: '1 minute' } } });
const tokenHash = (request: FastifyRequest) => {
  const token = request.headers['x-order-token'];
  if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) throw new HttpError(401, 'ORDER_ACCESS_REQUIRED', 'Akses pesanan tidak tersedia di perangkat ini.');
  return sha(token);
};
// Batas pesanan yang masih menunggu pembayaran (belum kedaluwarsa): mencegah bot menguras kode unik dan mengunci stok.
const STALE_RATE_MAX_MS = 7 * 24 * 60 * 60 * 1000;
const PENDING_LIMITS = { email: 3, whatsapp: 3, client: 5 };
const tooMany = () => new HttpError(429, 'TOO_MANY_PENDING_ORDERS', 'Masih ada beberapa pesananmu yang menunggu pembayaran. Selesaikan atau tunggu batas bayarnya habis sebelum membuat pesanan baru.');
const notFound = () => new HttpError(404, 'ORDER_NOT_FOUND', 'Pesanan tidak ditemukan atau aksesnya tidak sesuai.');

interface OrderRow {
  id: string; order_number: string; token_hash: string; request_hash: string; status: CustomerOrderStatus;
  customer_name: string; whatsapp: string; email: string | null; shipping_address: string; shipping_destination: OrderDetail['destination']; shipping_location: OrderDetail['location'];
  courier: string; shipping_service: string; tracking_number: string | null; subtotal: string; shipping_cost: number; payment_unique_code: number; total: string;
  has_proof?: boolean; created_at: string | Date; expires_at: string | Date; paid_at: string | Date | null; payment_submitted_at: string | Date | null; qris_image_path: string;
}

async function releaseStock(tx: Queryable, id: string) {
  await tx.query(`update public.product_variants v set stock = v.stock + r.quantity from
    (select variant_id, sum(quantity)::integer quantity from public.order_items where order_id = $1 and reserved_stock group by variant_id) r
    where v.id = r.variant_id`, [id]);
  await tx.query('update public.order_items set reserved_stock = false where order_id = $1 and reserved_stock', [id]);
}

export async function expireOrders(database: Database) {
  await database.transaction(async tx => {
    const { rows } = await tx.query<{ id: string }>(`select id from public.orders where status = 'awaiting_payment' and expires_at <= clock_timestamp() order by id for update skip locked`);
    for (const row of rows) {
      await releaseStock(tx, row.id);
      await tx.query("update public.orders set status = 'expired' where id = $1", [row.id]);
      await tx.query("insert into public.order_status_history (order_id, from_status, to_status, note) values ($1, 'awaiting_payment', 'expired', 'Batas waktu pembayaran telah lewat.')", [row.id]);
    }
  });
}

/** Alamat email semua admin; dipakai untuk pemberitahuan pesanan dan rekap harian. */
export async function adminEmails(database: Database) {
  const { rows } = await database.query<{ email: string }>('select distinct u.email from public.admin_users a join auth.users u on u.id = a.user_id where u.email is not null');
  return rows.map(row => row.email);
}

async function detail(tx: Queryable, row: OrderRow, admin = false): Promise<OrderDetail> {
  const { rows: items } = await tx.query<{ id: string; product_slug: string; product_name: string; variant_label: string; options: OrderDetail['items'][number]['options']; customization: OrderDetail['items'][number]['customization']; unit_price: number; quantity: number; image_url: string | null }>(
    'select * from public.order_items where order_id = $1 order by id', [row.id]);
  const { rows: proofs } = await tx.query('select 1 from public.payment_proofs where order_id = $1 limit 1', [row.id]);
  const { rows: history } = await tx.query<{ to_status: CustomerOrderStatus; created_at: string | Date; note: string }>('select to_status, created_at, note from public.order_status_history where order_id = $1 order by created_at, id', [row.id]);
  return {
    number: row.order_number, status: row.status, customerName: row.customer_name, whatsapp: row.whatsapp, email: row.email, shippingAddress: row.shipping_address,
    destination: row.shipping_destination, location: row.shipping_location, courier: row.courier, service: row.shipping_service, trackingNumber: row.tracking_number,
    subtotal: Number(row.subtotal), shippingCost: row.shipping_cost, uniqueCode: row.payment_unique_code, total: Number(row.total),
    qrisImagePath: row.qris_image_path, hasPaymentProof: proofs.length > 0, createdAt: iso(row.created_at), expiresAt: iso(row.expires_at), serverTime: new Date().toISOString(),
    paidAt: row.paid_at ? iso(row.paid_at) : null, paymentSubmittedAt: row.payment_submitted_at ? iso(row.payment_submitted_at) : null,
    items: items.map(item => ({ id: item.id, productSlug: item.product_slug, name: item.product_name, summary: item.variant_label, options: item.options, customization: item.customization, unitPrice: item.unit_price, quantity: item.quantity, image: item.image_url })),
    history: history.map(item => ({ status: item.to_status, createdAt: iso(item.created_at), note: admin ? item.note : '' })),
  };
}

export function registerOrderRoutes(app: FastifyInstance, deps: { database?: Database; auth?: AuthGateway; storage?: StorageGateway; mailer?: MailGateway; clientKey: (request: FastifyRequest) => string; clientIp: (request: FastifyRequest) => string; captcha?: CaptchaVerifier; emailLinks: EmailLinks; supabaseUrl?: string; quoteRates: (input: ShippingRatesInput) => Promise<ShippingRateList> }) {
  const requireAdmin = createAdminGuard(deps);
  const db = () => {
    if (!deps.database) throw new HttpError(503, 'ORDER_UNAVAILABLE', 'Pesanan belum tersedia. Coba lagi sebentar.');
    return deps.database;
  };
  const storage = () => {
    if (!deps.storage) throw new HttpError(503, 'STORAGE_UNAVAILABLE', 'Penyimpanan bukti bayar belum bisa dihubungi. Coba lagi sebentar.');
    return deps.storage;
  };
  const guarded = async <T>(work: () => Promise<T>) => {
    try { return await work(); } catch (error) { throw error instanceof StorageGatewayError ? new HttpError(503, 'STORAGE_UNAVAILABLE', 'Penyimpanan bukti bayar belum bisa dihubungi. Coba lagi sebentar.') : error; }
  };
  // Email bersifat tambahan: gagal kirim tidak boleh menggagalkan pesanan, dan alamat tidak pernah ditulis ke log.
  const sendMail = async (to: string[], mail: { subject: string; text: string; html?: string }, request: FastifyRequest) => {
    if (!deps.mailer || to.length === 0) return;
    try {
      await Promise.race([deps.mailer.send({ to, ...mail }), new Promise<never>((_, reject) => setTimeout(() => reject(new Error('mail timeout')), 9000).unref())]);
    } catch {
      request.log.warn({ requestId: request.id }, 'Order email was not sent');
    }
  };
  // Token akses tambahan untuk satu tautan (email ke pembeli, tombol admin). Hanya hash yang disimpan; yang lama dipangkas supaya tidak menumpuk.
  const issueAccessToken = async (database: Database, number: string) => {
    const { rows } = await database.query<{ id: string }>('select id from public.orders where order_number = $1', [number]);
    if (!rows[0]) throw notFound();
    const token = randomBytes(32).toString('hex');
    await database.transaction(async tx => {
      await tx.query('insert into public.order_access_tokens (token_hash, order_id) values ($1, $2)', [sha(token), rows[0].id]);
      await tx.query('delete from public.order_access_tokens where order_id = $1 and token_hash not in (select token_hash from public.order_access_tokens where order_id = $1 order by created_at desc limit $2)', [rows[0].id, MAX_ACCESS_TOKENS]);
    });
    return token;
  };
  const notify = async (event: OrderMailEvent, order: OrderDetail, request: FastifyRequest, database: Database) => {
    if (!deps.mailer) return;
    // Pembeli baru diberi email setelah ada bukti bayar: pesanan tanpa bukti tidak memicu email ke alamat yang diketik orang.
    if (order.email && event !== 'created') {
      // Satu alamat hanya boleh menerima beberapa email per hari dari toko, walau banyak pesanan memakai alamat itu.
      const { allowed } = await consume(database, `mail-buyer:${sha(order.email.toLowerCase())}`, 12, 86400).catch(() => ({ allowed: false }));
      if (allowed) await sendMail([order.email], buyerMail(event, order, deps.emailLinks, await issueAccessToken(database, order.number).catch(() => undefined)), request);
    }
    if (event !== 'created' && event !== 'proof') return;
    // Batas email ke admin per jam supaya inbox tidak banjir saat ada serangan.
    const { allowed } = await consume(database, `mail-admin:${event}`, 30, 3600).catch(() => ({ allowed: false }));
    if (allowed) await sendMail(await adminEmails(database).catch(() => []), adminMail(event, order, deps.emailLinks), request);
  };
  const access = async (tx: Queryable, number: string, hash: string) => {
    const { rows } = await tx.query<OrderRow>('select * from public.orders where order_number = $1 and (token_hash = $2 or exists (select 1 from public.order_access_tokens t where t.order_id = orders.id and t.token_hash = $2)) for update', [number, hash]);
    if (!rows[0]) throw notFound();
    return rows[0];
  };
  const previous = async (tx: Queryable, key: string, hash: string, requestHash: string) => {
    const { rows } = await tx.query<OrderRow>('select * from public.orders where idempotency_key = $1 for update', [key]);
    if (!rows[0]) return null;
    if (rows[0].token_hash !== hash || rows[0].request_hash !== requestHash) throw new HttpError(409, 'IDEMPOTENCY_CONFLICT', 'Permintaan pesanan berubah. Coba ulang checkout.');
    return detail(tx, rows[0]);
  };

  // Dibaca toko tiap kali beranda atau checkout dibuka; hanya berisi pengaturan yang memang untuk publik.
  app.get('/v1/checkout-settings', async () => {
    const { rows } = await db().query<{ checkout_enabled: boolean; maintenance_mode: boolean; payment_window_minutes: number; unique_code_max: number }>('select checkout_enabled, maintenance_mode, payment_window_minutes, unique_code_max from public.shop_settings where id');
    const row = rows[0];
    return { enabled: row?.checkout_enabled ?? false, maintenance: row?.maintenance_mode ?? false, paymentMethod: 'qris', paymentWindowSeconds: (row?.payment_window_minutes ?? 60) * 60, uniqueCodeMax: row?.unique_code_max ?? 99 };
  });

  // Snapshot desain dari browser: hanya PNG/JPEG/WebP asli (dicek dari byte awal) dan maksimal 150 KB. Gagal = pakai foto produk, pesanan tetap jalan.
  const storePreviews = async (images: (string | undefined)[]): Promise<(string | null)[]> => Promise.all(images.map(async image => {
    if (!image || !deps.storage || !deps.supabaseUrl) return null;
    try {
      const [, type, data] = /^data:image\/(png|jpeg|webp);base64,(.+)$/.exec(image) ?? [];
      if (!type) return null;
      const bytes = Buffer.from(data, 'base64');
      const real = bytes.length > 12 && bytes.length <= 150_000 && (
        (type === 'png' && bytes.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))) ||
        (type === 'jpeg' && bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) ||
        (type === 'webp' && bytes.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WEBP'));
      if (!real) return null;
      const path = `${new Date().toISOString().slice(0, 7)}/${randomUUID()}.${type === 'jpeg' ? 'jpg' : type}`;
      await deps.storage.upload(path, bytes, `image/${type}`, ORDER_PREVIEW_BUCKET);
      return `${deps.supabaseUrl.replace(/\/$/, '')}/storage/v1/object/public/${ORDER_PREVIEW_BUCKET}/${path}`;
    } catch {
      return null;
    }
  }));

  app.post('/v1/orders', { ...limits(6), bodyLimit: 1_500_000 }, async (request, reply) => {
    const input = createOrderSchema.parse(request.body);
    const key = z.uuid().parse(request.headers['idempotency-key']);
    const hash = tokenHash(request);
    const requestHash = sha(JSON.stringify(input));
    const database = db();
    const client = deps.clientKey(request);
    if (!(await consume(database, `order-create:${client}`, 10, 600)).allowed) throw new HttpError(429, 'RATE_LIMITED', 'Terlalu banyak percobaan membuat pesanan. Tunggu beberapa menit lalu coba lagi.');
    await expireOrders(database);
    const existing = await database.transaction(tx => previous(tx, key, hash, requestHash));
    if (existing) return { order: existing };
    const { rows: settings } = await database.query<{ checkout_enabled: boolean }>('select checkout_enabled from public.shop_settings where id');
    if (!settings[0]?.checkout_enabled) throw new HttpError(503, 'CHECKOUT_CLOSED', 'Checkout belum dibuka. Silakan coba lagi nanti.');
    // Token Turnstile hanya dipakai sekali, jadi pengulangan permintaan yang sama (idempotent) sudah dijawab di atas tanpa token baru.
    if (deps.captcha) {
      const captcha = request.headers['x-turnstile-token'];
      const result = await deps.captcha.verify(typeof captcha === 'string' ? captcha : undefined, deps.clientIp(request));
      if (result === 'unavailable') throw new HttpError(503, 'CAPTCHA_UNAVAILABLE', 'Verifikasi keamanan belum bisa dilakukan. Coba lagi sebentar.');
      if (result === 'failed') throw new HttpError(403, 'CAPTCHA_FAILED', 'Verifikasi keamanan gagal atau kedaluwarsa. Muat ulang halaman lalu coba lagi.');
    }
    const { rows: destinations } = await database.query<{ payload: ShippingDestination[] }>(`select payload from public.shipping_cache
      where key like 'dest:%' and payload @> $1::jsonb and fetched_at > now() - interval '30 days' order by fetched_at desc limit 1`, [JSON.stringify([{ id: input.address.destination.id }])]);
    const destination = destinations[0]?.payload.find(item => item.id === input.address.destination.id);
    if (!destination) throw new HttpError(422, 'DESTINATION_REQUIRED', 'Lokasi pengiriman perlu diperbarui. Ubah alamat dan pilih kembali kecamatan dari hasil pencarian.');
    const quote = await deps.quoteRates({ destinationId: input.address.destination.id, items: input.items.map(item => ({ slug: item.slug, quantity: item.quantity })) });
    // Tarif lama yang masih muda boleh dipakai saat provider atau anggaran harian tidak tersedia; yang terlalu tua ditolak.
    if (quote.stale && Date.now() - Date.parse(quote.updatedAt) > STALE_RATE_MAX_MS) throw new HttpError(503, 'SHIPPING_STALE', 'Tarif ekspedisi perlu diperbarui. Coba lagi sebentar.');
    const rate = quote.rates.find(item => item.courierCode === input.shipping.courierCode && item.service === input.shipping.service);
    if (!rate) throw new HttpError(422, 'SHIPPING_CHANGED', 'Layanan ekspedisi sudah berubah. Pilih ulang ekspedisi.');

    const previewUrls = await storePreviews(input.items.map(item => item.previewImage));
    for (let attempt = 0; attempt < 4; attempt++) {
      let fresh = false;
      try {
        const order = await database.transaction(async tx => {
          const replay = await previous(tx, key, hash, requestHash);
          if (replay) return replay;
          // Kunci per email, WhatsApp, dan klien (urutan tetap agar tidak saling mengunci) supaya permintaan serempak tidak melewati batas.
          for (const lock of [`email:${input.address.email}`, `wa:${input.address.whatsapp}`, `client:${client}`].sort()) {
            await tx.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [lock]);
          }
          const { rows: pending } = await tx.query<{ by_email: string; by_whatsapp: string; by_client: string }>(`select
              count(*) filter (where lower(email) = $1) by_email, count(*) filter (where whatsapp = $2) by_whatsapp, count(*) filter (where client_hash = $3) by_client
            from public.orders where status = 'awaiting_payment' and expires_at > clock_timestamp() and request_hash is not null`,
          [input.address.email, input.address.whatsapp, client]);
          if (Number(pending[0].by_email) >= PENDING_LIMITS.email || Number(pending[0].by_whatsapp) >= PENDING_LIMITS.whatsapp || Number(pending[0].by_client) >= PENDING_LIMITS.client) throw tooMany();
          fresh = true;
          const { rows: enabled } = await tx.query<{ checkout_enabled: boolean; payment_window_minutes: number; unique_code_max: number }>('select checkout_enabled, payment_window_minutes, unique_code_max from public.shop_settings where id for share');
          if (!enabled[0]?.checkout_enabled) throw new HttpError(503, 'CHECKOUT_CLOSED', 'Checkout belum dibuka.');
          const { payment_window_minutes: windowMinutes, unique_code_max: codeMax } = enabled[0];
          const { rows: courier } = await tx.query('select code from public.shipping_couriers where code = $1 and active for share', [rate.courierCode]);
          if (!courier.length) throw new HttpError(422, 'SHIPPING_CHANGED', 'Ekspedisi sudah dinonaktifkan. Pilih ulang ekspedisi.');
          const { rows: products } = await tx.query<OrderProduct>(`select p.*, (select storage_path from public.product_assets where product_id = p.id and kind = 'image' order by sort_order, created_at limit 1) image_path
            from public.products p where slug = any($1::text[]) order by p.id for update`, [[...new Set(input.items.map(item => item.slug))]]);
          const { rows: filaments } = await tx.query<OrderFilament>('select id, name, material, color_hex from public.filaments where active order by id for share');
          const bySlug = new Map(products.map(item => [item.slug, item]));
          const byFilament = new Map(filaments.map(item => [item.id, item]));
          let subtotal = 0;
          let weight = 0;
          const lines = input.items.map((item, index) => {
            const product = bySlug.get(item.slug);
            if (!product) throw new HttpError(422, 'PRODUCT_UNAVAILABLE', 'Ada produk yang sudah tidak tersedia.');
            if (product.weight_gram === null) throw new HttpError(422, 'WEIGHT_MISSING', 'Berat produk belum diisi.');
            const priced = priceOrderItem(product, item.customization, byFilament);
            subtotal += priced.unitPrice * item.quantity;
            weight += product.weight_gram * item.quantity;
            return { ...item, previewUrl: previewUrls[index], product, ...priced };
          });
          if (Math.max(1, Math.ceil(weight / 1000)) * 1000 !== quote.weightGram || subtotal + rate.price !== input.expectedTotal) {
            throw new HttpError(409, 'PRICE_CHANGED', 'Harga atau berat produk berubah. Muat ulang keranjang dan pilih kembali ekspedisi.');
          }
          // Hanya total aktif yang harus unik; pembayaran yang sedang diverifikasi tetap memegang kode uniknya.
          const { rows: codes } = await tx.query<{ code: number }>(`select code from generate_series(1, $2::int) code where not exists
            (select 1 from public.orders where total = $1::bigint + code and status in ('awaiting_payment', 'payment_verification') and request_hash is not null)
            order by random() limit 1`, [subtotal + rate.price, codeMax]);
          if (!codes[0]) throw new HttpError(503, 'PAYMENT_CODE_BUSY', 'Kode pembayaran sedang penuh. Coba lagi sebentar.');
          const { rows: sequence } = await tx.query<{ date_code: string; last_number: number }>(`insert into public.order_daily_sequences (order_date, last_number)
            values ((clock_timestamp() at time zone 'Asia/Jakarta')::date, 1)
            on conflict (order_date) do update set last_number = public.order_daily_sequences.last_number + 1
            returning to_char(order_date, 'YYMMDD') date_code, last_number`);
          const randomCode = String(randomInt(0, 100)).padStart(2, '0');
          const number = `LN${randomCode}${sequence[0].date_code}${String(sequence[0].last_number).padStart(3, '0')}`;
          const address = [input.address.street, destination.label].join(', ');
          const { rows: inserted } = await tx.query<OrderRow>(`insert into public.orders
            (order_number, token_hash, idempotency_key, request_hash, customer_name, whatsapp, email, client_hash, shipping_address, shipping_destination, shipping_location,
             status, subtotal, shipping_cost, courier, shipping_service, payment_unique_code, expires_at)
            values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11::jsonb,'awaiting_payment',$12,$13,$14,$15,$16,clock_timestamp() + make_interval(mins => $17::int)) returning *`,
          [number, hash, key, requestHash, input.address.name, input.address.whatsapp, input.address.email, client, address, JSON.stringify(destination), JSON.stringify(input.address.location ?? null), subtotal, rate.price, rate.courierCode, rate.service, codes[0].code, windowMinutes]);
          // Urutan kunci stok konsisten, termasuk bila varian yang sama dipilih dalam beberapa desain.
          const variants = new Map<string, { stock: number; product_id: string; sku: string }>();
          const ids = [...new Set(lines.flatMap(line => line.variantId ? [line.variantId] : []))].sort();
          if (ids.length) {
            const { rows } = await tx.query<{ id: string; stock: number; product_id: string; sku: string }>('select id, stock, product_id, sku from public.product_variants where id = any($1::uuid[]) and active order by id for update', [ids]);
            for (const row of rows) variants.set(row.id, row);
          }
          for (const line of lines) {
            const variant = line.variantId ? variants.get(line.variantId) : undefined;
            if ((line.variantId && (!variant || variant.product_id !== line.product.id)) || (line.product.track_stock && !variant)) throw new HttpError(422, 'VARIANT_REQUIRED', 'Varian produk perlu dipilih ulang.');
            if (line.product.track_stock && variant) {
              if (variant.stock < line.quantity) throw new HttpError(422, 'OUT_OF_STOCK', `Stok ${line.product.name} tidak cukup.`);
              variant.stock -= line.quantity;
              await tx.query('update public.product_variants set stock = stock - $2 where id = $1', [line.variantId, line.quantity]);
            }
            await tx.query(`insert into public.order_items (order_id, variant_id, product_id, product_slug, product_name, sku, variant_label, unit_price, quantity, reserved_stock, customization, options, image_url)
              values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12::jsonb,$13)`,
            [inserted[0].id, line.variantId ?? null, line.product.id, line.product.slug, line.product.name, variant?.sku ?? line.product.slug, line.summary, line.unitPrice, line.quantity, line.product.track_stock, JSON.stringify(line.customization), JSON.stringify(line.options), line.previewUrl ?? (line.product.image_path && deps.supabaseUrl ? publicProductUrl(deps.supabaseUrl, line.product.image_path) : null)]);
          }
          await tx.query("insert into public.order_status_history (order_id, to_status) values ($1, 'awaiting_payment')", [inserted[0].id]);
          return detail(tx, inserted[0]);
        });
        reply.code(201);
        if (fresh) await notify('created', order, request, database);
        return { order };
      } catch (error) {
        if (error && typeof error === 'object' && 'code' in error && error.code === '23505' && attempt < 3) continue;
        throw error;
      }
    }
  });

  app.get('/v1/orders/:number', limits(60), async request => {
    const { number } = orderNumberSchema.parse(request.params);
    const hash = tokenHash(request);
    const database = db();
    // Cek otorisasi sebelum membaca atau mengubah pesanan lain.
    await database.transaction(tx => access(tx, number, hash));
    await expireOrders(database);
    return { order: await database.transaction(async tx => detail(tx, await access(tx, number, hash))) };
  });

  // Langkah 1: pembeli meminta tempat unggah bukti bayar (hanya selama menunggu pembayaran).
  app.post('/v1/orders/:number/payment-proof/upload-url', limits(10), async request => {
    const { number } = orderNumberSchema.parse(request.params);
    const { contentType } = paymentProofUploadSchema.parse(request.body);
    const hash = tokenHash(request);
    const database = db();
    await database.transaction(tx => access(tx, number, hash));
    await expireOrders(database);
    const row = await database.transaction(tx => access(tx, number, hash));
    if (row.status !== 'awaiting_payment') throw new HttpError(409, 'INVALID_ORDER_STATUS', row.status === 'expired' ? 'Pesanan sudah kedaluwarsa.' : 'Pesanan ini tidak menerima bukti bayar.');
    const path = `${row.id}/${randomUUID()}.${paymentProofTypes[contentType]}`;
    return guarded(async () => {
      const token = await storage().createUploadToken(path, PAYMENT_PROOF_BUCKET);
      const uploadUrl = deps.supabaseUrl ? `${deps.supabaseUrl.replace(/\/$/, '')}/storage/v1/object/upload/sign/${PAYMENT_PROOF_BUCKET}/${path}?token=${encodeURIComponent(token)}` : null;
      return { path, token, uploadUrl };
    });
  });

  // Langkah 2: daftarkan bukti yang sudah terunggah; status baru berubah ke verifikasi setelah ini.
  app.post('/v1/orders/:number/payment-submission', limits(10), async request => {
    const { number } = orderNumberSchema.parse(request.params);
    const input = paymentSubmissionSchema.parse(request.body);
    const hash = tokenHash(request);
    const database = db();
    await database.transaction(tx => access(tx, number, hash));
    await expireOrders(database);
    const pre = await database.transaction(tx => access(tx, number, hash));
    if (pre.status === 'payment_verification') return database.transaction(async tx => ({ order: await detail(tx, await access(tx, number, hash)) }));
    if (pre.status !== 'awaiting_payment') throw new HttpError(409, 'INVALID_ORDER_STATUS', pre.status === 'expired' ? 'Pesanan sudah kedaluwarsa.' : 'Status pesanan tidak menerima bukti pembayaran.');
    const match = new RegExp(`^${pre.id}/[0-9a-f-]{36}\\.(jpg|png|webp)$`).exec(input.path);
    if (!match) throw new HttpError(400, 'INVALID_PATH', 'Lokasi bukti bayar tidak valid.');
    const size = await guarded(() => storage().size(input.path, PAYMENT_PROOF_BUCKET));
    if (size === null) throw new HttpError(400, 'PROOF_NOT_UPLOADED', 'Bukti bayar belum terunggah. Coba unggah lagi.');
    if (size < 1 || size > MAX_PAYMENT_PROOF_BYTES) throw new HttpError(400, 'PROOF_TOO_LARGE', 'Ukuran bukti bayar maksimal 3 MB.');
    const mime = match[1] === 'jpg' ? 'image/jpeg' : `image/${match[1]}`;
    let fresh = false;
    const result = await database.transaction(async tx => {
      const row = await access(tx, number, hash);
      if (row.status === 'payment_verification') return { order: await detail(tx, row) };
      if (row.status !== 'awaiting_payment') throw new HttpError(409, 'INVALID_ORDER_STATUS', row.status === 'expired' ? 'Pesanan sudah kedaluwarsa.' : 'Status pesanan tidak menerima bukti pembayaran.');
      // clock_timestamp, bukan waktu browser maupun awal transaksi, menentukan batas bayar.
      const { rows } = await tx.query<OrderRow>(`update public.orders set status = 'payment_verification', payment_submitted_at = clock_timestamp()
        where id = $1 and expires_at > clock_timestamp() returning *`, [row.id]);
      if (!rows[0]) throw new HttpError(409, 'ORDER_EXPIRED', 'Waktu pembayaran sudah habis. Muat ulang pesanan.');
      await tx.query('insert into public.payment_proofs (order_id, storage_path, mime_type, size_bytes) values ($1,$2,$3,$4)', [row.id, input.path, mime, size]);
      await tx.query("insert into public.order_status_history (order_id, from_status, to_status, note) values ($1, 'awaiting_payment', 'payment_verification', 'Pembeli mengunggah bukti bayar; menunggu pemeriksaan admin.')", [row.id]);
      fresh = true;
      return { order: await detail(tx, rows[0]) };
    });
    if (fresh) await notify('proof', result.order, request, database);
    return result;
  });

  app.get('/v1/orders/:number/payment-proof', limits(30), async request => {
    const { number } = orderNumberSchema.parse(request.params);
    const hash = tokenHash(request);
    const { rows } = await db().query<{ storage_path: string }>(`select p.storage_path from public.payment_proofs p join public.orders o on o.id = p.order_id
      where o.order_number = $1 and (o.token_hash = $2 or exists (select 1 from public.order_access_tokens t where t.order_id = o.id and t.token_hash = $2)) order by p.created_at desc limit 1`, [number, hash]);
    if (!rows[0]) throw new HttpError(404, 'PROOF_NOT_FOUND', 'Bukti bayar belum ada untuk pesanan ini.');
    return guarded(async () => ({ url: await storage().createReadUrl(rows[0].storage_path, PAYMENT_PROOF_BUCKET, 300) }));
  });

  app.get('/v1/admin/orders', async request => {
    const actor = await requireAdmin(request);
    const { page, status } = z.object({ page: z.coerce.number().int().min(1).max(10000).default(1), status: z.enum(['awaiting_payment','payment_verification','in_production','shipped','completed','expired','cancelled']).optional() }).parse(request.query);
    await expireOrders(actor.database);
    const { rows } = await actor.database.query<OrderRow>(`select * from public.orders where request_hash is not null and ($1::text is null or status = $1) order by created_at desc, id limit 21 offset $2`, [status ?? null, (page - 1) * 20]);
    return { orders: rows.slice(0, 20).map(row => ({ number: row.order_number, customerName: row.customer_name, status: row.status, total: Number(row.total), createdAt: iso(row.created_at) })), hasMore: rows.length > 20, page };
  });
  app.get('/v1/admin/orders/:number', async request => {
    const actor = await requireAdmin(request);
    const { number } = orderNumberSchema.parse(request.params);
    await expireOrders(actor.database);
    return actor.database.transaction(async tx => {
      const { rows } = await tx.query<OrderRow>('select * from public.orders where order_number = $1 for update', [number]);
      if (!rows[0]) throw notFound();
      return { order: await detail(tx, rows[0], true) };
    });
  });
  // Tautan pesanan pembeli untuk admin: token baru khusus tautan ini, bisa dibuka sendiri atau dikirim ke pembeli (mis. lewat WhatsApp). Token pembeli yang lama tetap berlaku.
  app.post('/v1/admin/orders/:number/access-link', limits(30), async request => {
    const actor = await requireAdmin(request);
    const { number } = orderNumberSchema.parse(request.params);
    const token = await issueAccessToken(actor.database, number);
    return { url: `${deps.emailLinks.store}/pesanan/${number}#${token}` };
  });
  app.get('/v1/admin/orders/:number/payment-proof', async request => {
    const actor = await requireAdmin(request);
    const { number } = orderNumberSchema.parse(request.params);
    const { rows } = await actor.database.query<{ storage_path: string; created_at: string | Date }>(`select p.storage_path, p.created_at from public.payment_proofs p
      join public.orders o on o.id = p.order_id where o.order_number = $1 order by p.created_at desc limit 1`, [number]);
    if (!rows[0]) throw new HttpError(404, 'PROOF_NOT_FOUND', 'Bukti bayar belum ada untuk pesanan ini.');
    return guarded(async () => ({ url: await storage().createReadUrl(rows[0].storage_path, PAYMENT_PROOF_BUCKET, 120), uploadedAt: iso(rows[0].created_at) }));
  });
  app.patch('/v1/admin/orders/:number/status', async request => {
    const actor = await requireAdmin(request);
    const { number } = orderNumberSchema.parse(request.params);
    const input = adminOrderTransitionSchema.parse(request.body);
    await expireOrders(actor.database);
    const result = await actor.database.transaction(async tx => {
      const { rows } = await tx.query<OrderRow>('select * from public.orders where order_number = $1 for update', [number]);
      const row = rows[0];
      if (!row) throw notFound();
      const allowed: Record<string, string[]> = { awaiting_payment: ['in_production', 'cancelled'], payment_verification: ['in_production', 'cancelled'], in_production: ['shipped', 'cancelled'], shipped: ['completed'] };
      if (!allowed[row.status]?.includes(input.status)) throw new HttpError(409, 'INVALID_ORDER_STATUS', 'Perubahan status ini tidak diizinkan. Muat ulang pesanan.');
      if (input.status === 'shipped' && !input.trackingNumber?.trim()) throw new HttpError(422, 'TRACKING_REQUIRED', 'Isi nomor resi sebelum menandai dikirim.');
      if (input.status === 'cancelled' && !input.note) throw new HttpError(422, 'REASON_REQUIRED', 'Isi alasan pembatalan.');
      if (input.status === 'cancelled') await releaseStock(tx, row.id);
      const { rows: updated } = await tx.query<OrderRow>(`update public.orders set status = $2,
        paid_at = case when $2 = 'in_production' then clock_timestamp() else paid_at end,
        tracking_number = case when $2 = 'shipped' then $3 else tracking_number end where id = $1 returning *`, [row.id, input.status, input.trackingNumber ?? null]);
      await tx.query('insert into public.order_status_history (order_id, from_status, to_status, note, changed_by) values ($1,$2,$3,$4,$5)', [row.id, row.status, input.status, input.note, actor.id]);
      return { order: await detail(tx, updated[0], true) };
    });
    await notify(input.status, { ...result.order, history: [] }, request, actor.database);
    return result;
  });
  type SettingsRow = { checkout_enabled: boolean; maintenance_mode: boolean; payment_window_minutes: number; unique_code_max: number };
  const toSettings = (row: SettingsRow) => ({ enabled: row.checkout_enabled, maintenance: row.maintenance_mode, paymentWindowMinutes: row.payment_window_minutes, uniqueCodeMax: row.unique_code_max });
  app.get('/v1/admin/checkout-settings', async request => {
    const actor = await requireAdmin(request);
    const { rows } = await actor.database.query<SettingsRow>('select checkout_enabled, maintenance_mode, payment_window_minutes, unique_code_max from public.shop_settings where id');
    return toSettings(rows[0]);
  });
  // Perubahan hanya berlaku untuk pesanan baru; pesanan yang sudah dibuat memegang batas waktu dan kode uniknya sendiri.
  app.patch('/v1/admin/checkout-settings', async request => {
    const actor = await requireAdmin(request, 'owner');
    const input = z.object({
      enabled: z.boolean().optional(), maintenance: z.boolean().optional(),
      paymentWindowMinutes: z.number().int().min(15).max(1440).optional(), uniqueCodeMax: z.union([z.literal(99), z.literal(999)]).optional(),
    }).strict().refine(value => Object.keys(value).length > 0).parse(request.body);
    const { rows } = await actor.database.query<SettingsRow>(`update public.shop_settings set checkout_enabled = coalesce($1, checkout_enabled), maintenance_mode = coalesce($2, maintenance_mode),
        payment_window_minutes = coalesce($3, payment_window_minutes), unique_code_max = coalesce($4, unique_code_max) where id
      returning checkout_enabled, maintenance_mode, payment_window_minutes, unique_code_max`,
    [input.enabled ?? null, input.maintenance ?? null, input.paymentWindowMinutes ?? null, input.uniqueCodeMax ?? null]);
    return toSettings(rows[0]);
  });
}

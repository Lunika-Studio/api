import type { FastifyInstance } from 'fastify';
import {
  shippingDestinationQuerySchema, shippingRatesBodySchema,
  type ShippingDestination, type ShippingDestinationList, type ShippingRate, type ShippingRateList, type ShippingRatesInput,
} from './contracts/index.js';
import type { Database } from './database.js';
import { HttpError } from './errors.js';
import { ShippingGatewayError, type ShippingGateway } from './shipping-gateway.js';
import { z } from 'zod';
import type { FastifyRequest } from 'fastify';
import { consume } from './abuse.js';

const DAY_MS = 24 * 60 * 60 * 1000;
// Lokasi tujuan hampir tidak pernah berubah, jadi hasil pencarian boleh disimpan lama.
const DESTINATION_TTL_MS = 30 * DAY_MS;
const rateLimit = (max: number) => ({ config: { rateLimit: { max, timeWindow: '1 minute' } } });

const rateListSchema = z.array(z.object({
  courierCode: z.string(), courierName: z.string(), service: z.string(), description: z.string(), price: z.number().int().min(0), etd: z.string(),
}));
const destinationListSchema = z.array(z.object({
  id: z.number().int(), label: z.string(), province: z.string(), city: z.string(), district: z.string(), subdistrict: z.string(), zipCode: z.string(),
}));

interface Cached<T> { payload: T; fetchedAt: Date; stale: boolean }

const unavailable = () => new HttpError(503, 'SHIPPING_UNAVAILABLE', 'Ongkir belum bisa dihitung sekarang. Coba lagi sebentar.');

export function registerShippingRoutes(app: FastifyInstance, deps: {
  database?: Database; gateway?: ShippingGateway; originId?: number; cacheMs: number; clientKey: (request: FastifyRequest) => string; dailyBudget: number;
}) {
  // Batas per pembeli (IP asli lewat proxy store) yang bertahan lintas instance: 40 per 10 menit untuk tiap jenis permintaan.
  const limitClient = async (database: Database, scope: string, request: FastifyRequest, max: number) => {
    const { allowed } = await consume(database, `${scope}:${deps.clientKey(request)}`, max, 600);
    if (!allowed) throw new HttpError(429, 'RATE_LIMITED', 'Terlalu banyak permintaan. Tunggu beberapa menit lalu coba lagi.');
  };
  // Satu panggilan ke provider per kunci pada satu waktu: pembeli yang membuka bersamaan berbagi hasilnya.
  const inflight = new Map<string, Promise<unknown>>();

  /**
   * Cache di database: hasil yang masih segar dipakai langsung. Yang kedaluwarsa diambil ulang dari provider; bila provider gagal
   * dan ada hasil lama, hasil lama dipakai dan ditandai `stale`; bila tidak ada sama sekali, galatnya diteruskan.
   */
  async function cached<T>(database: Database, key: string, ttlMs: number, schema: z.ZodType<T>, fetcher: () => Promise<T>): Promise<Cached<T>> {
    const { rows } = await database.query<{ payload: unknown; fetched_at: string | Date }>('select payload, fetched_at from public.shipping_cache where key = $1', [key]);
    const parsed = rows[0] ? schema.safeParse(rows[0].payload) : null;
    const previous = rows[0] && parsed?.success ? { payload: parsed.data, fetchedAt: new Date(rows[0].fetched_at) } : null;
    if (previous && Date.now() - previous.fetchedAt.getTime() < ttlMs) return { ...previous, stale: false };
    try {
      let pending = inflight.get(key);
      if (!pending) {
        // Anggaran harian (hari WIB) hanya dihitung untuk panggilan sungguhan ke provider, bukan untuk hasil cache.
        // Pencarian (terbuka untuk siapa saja) dan tarif checkout punya jatah sendiri, jadi pencarian acak tidak bisa menghabiskan jatah tarif.
        const searching = key.startsWith('dest:');
        const searchCap = Math.floor(deps.dailyBudget / 2);
        const budget = searching
          ? await consume(database, 'provider-hits:search', searchCap, 86400, 7 * 3600)
          : await consume(database, 'provider-hits:rates', deps.dailyBudget - searchCap, 86400, 7 * 3600);
        if (!budget.allowed) {
          if (previous) return { ...previous, stale: true };
          throw new HttpError(503, 'SHIPPING_BUDGET', 'Pencarian dan hitung ongkir sedang dibatasi hari ini. Coba lagi besok atau hubungi toko.');
        }
        pending = fetcher().finally(() => inflight.delete(key));
        inflight.set(key, pending);
      }
      const payload = await pending as T;
      // Hasil kosong tidak disimpan: bisa jadi gangguan sesaat di sisi provider.
      const empty = Array.isArray(payload) && payload.length === 0;
      if (!empty) await database.query(
        `insert into public.shipping_cache (key, payload, fetched_at) values ($1, $2::jsonb, now())
         on conflict (key) do update set payload = excluded.payload, fetched_at = excluded.fetched_at`, [key, JSON.stringify(payload)]);
      return { payload, fetchedAt: new Date(), stale: false };
    } catch (error) {
      if (!(error instanceof ShippingGatewayError)) throw error;
      if (previous) return { ...previous, stale: true };
      throw unavailable();
    }
  }

  app.get('/v1/shipping/destinations', rateLimit(30), async (request): Promise<ShippingDestinationList> => {
    const { search } = shippingDestinationQuerySchema.parse(request.query);
    if (!deps.database || !deps.gateway) throw unavailable();
    await limitClient(deps.database, 'search', request, 40);
    const gateway = deps.gateway;
    const key = `dest:${search.toLowerCase().replace(/\s+/g, ' ')}`;
    const result = await cached<ShippingDestination[]>(deps.database, key, DESTINATION_TTL_MS, destinationListSchema, () => gateway.searchDestinations(search));
    return { destinations: result.payload };
  });

  async function quoteRates(input: ShippingRatesInput): Promise<ShippingRateList> {
    if (!deps.database || !deps.gateway || !deps.originId) throw unavailable();
    const { gateway, originId } = { gateway: deps.gateway, originId: deps.originId };

    // Kurir yang dipakai diatur admin di dashboard; daftar aktif menjadi bagian kunci cache, jadi mengubahnya langsung berlaku.
    const { rows: active } = await deps.database.query<{ code: string }>('select code from public.shipping_couriers where active order by sort_order, code');
    if (active.length === 0) throw new HttpError(503, 'NO_COURIER_ENABLED', 'Belum ada ekspedisi yang diaktifkan. Hubungi toko.');
    const couriers = active.map(row => row.code).join(':');

    // Berat dihitung server dari data produk, bukan dari klien.
    const slugs = [...new Set(input.items.map(item => item.slug))];
    const { rows } = await deps.database.query<{ slug: string; name: string; weight_gram: number | null }>(
      'select slug, name, weight_gram from public.products where slug = any($1::text[]) and active', [slugs]);
    const bySlug = new Map(rows.map(row => [row.slug, row]));
    let totalGram = 0;
    for (const item of input.items) {
      const product = bySlug.get(item.slug);
      if (!product) throw new HttpError(400, 'PRODUCT_NOT_FOUND', 'Ada produk di keranjang yang sudah tidak tersedia. Muat ulang keranjang.');
      if (product.weight_gram === null) throw new HttpError(422, 'WEIGHT_MISSING', `Berat produk “${product.name}” belum diisi, jadi ongkir belum bisa dihitung.`);
      totalGram += product.weight_gram * item.quantity;
    }
    // Kurir membulatkan ke atas per kilogram (minimal 1 kg): semua pesanan di kelas berat yang sama berbagi satu cache.
    const kilograms = Math.max(1, Math.ceil(totalGram / 1000));
    const weightGram = kilograms * 1000;
    const key = `rate:${originId}:${input.destinationId}:${kilograms}:${couriers}`;
    const result = await cached<ShippingRate[]>(deps.database, key, deps.cacheMs, rateListSchema,
      () => gateway.calculate({ originId, destinationId: input.destinationId, weightGram, couriers }));
    const rates = [...result.payload].sort((a, b) => a.price - b.price || a.courierName.localeCompare(b.courierName));
    return { rates, weightGram, updatedAt: result.fetchedAt.toISOString(), stale: result.stale };
  }
  app.post('/v1/shipping/rates', rateLimit(20), async request => {
    const input = shippingRatesBodySchema.parse(request.body);
    if (deps.database) await limitClient(deps.database, 'rates', request, 40);
    return quoteRates(input);
  });
  return { quoteRates };
}

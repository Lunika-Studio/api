import { randomInt } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { consume } from './abuse.js';
import type { Database } from './database.js';
import { HttpError } from './errors.js';
import { SHARE_PREVIEW_BUCKET, type StorageGateway } from './storage-gateway.js';

const ID_ALPHABET = 'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const newId = () => Array.from({ length: 8 }, () => ID_ALPHABET[randomInt(ID_ALPHABET.length)]).join('');
const idSchema = z.string().regex(/^[A-Za-z0-9]{8}$/);

// Kunci desain yang dikenal toko (teks, font, warna, ukuran, karakter). Nilainya hanya diputar ulang di toko, yang membersihkannya lagi.
const DESIGN_KEYS = ['t', 'f', 'b', 'c', 'z', 'k', 'h', 'l', 'ch'];
const designSchema = z.record(z.string(), z.string().max(60).regex(/^[A-Za-z0-9 -]+$/))
  .refine(design => Object.keys(design).every(key => DESIGN_KEYS.includes(key)) && typeof design.t === 'string' && design.t.trim().length > 0, 'Desain tidak valid.');
const createSchema = z.object({
  productSlug: z.string().max(100).regex(/^[a-z0-9]+(-[a-z0-9]+)*$/),
  design: designSchema,
  image: z.string().max(450_000).optional(),
}).strict();

const IMAGE_LIMIT = 250_000;
const imageTypes = {
  png: (bytes: Buffer) => bytes.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])),
  jpeg: (bytes: Buffer) => bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])),
  webp: (bytes: Buffer) => bytes.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WEBP',
};

export function registerSharedDesignRoutes(app: FastifyInstance, deps: { database?: Database; storage?: StorageGateway; supabaseUrl?: string; clientKey: (request: FastifyRequest) => string }) {
  const db = () => {
    if (!deps.database) throw new HttpError(503, 'SHARE_UNAVAILABLE', 'Fitur bagikan belum tersedia. Coba lagi sebentar.');
    return deps.database;
  };
  const imageUrl = (path: string | null) => path && deps.supabaseUrl ? `${deps.supabaseUrl.replace(/\/$/, '')}/storage/v1/object/public/${SHARE_PREVIEW_BUCKET}/${path}` : null;

  app.post('/v1/shared-designs', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } }, bodyLimit: 600_000 }, async request => {
    const input = createSchema.parse(request.body);
    const database = db();
    const { allowed } = await consume(database, `share:${deps.clientKey(request)}`, 40, 3600);
    if (!allowed) throw new HttpError(429, 'RATE_LIMITED', 'Terlalu banyak tautan dibagikan. Coba lagi nanti.');
    const { rows: products } = await database.query('select 1 from public.products where slug = $1 and active and has_customization', [input.productSlug]);
    if (!products[0]) throw new HttpError(404, 'NOT_FOUND', 'Produk tidak ditemukan.');

    // Gambar bersifat tambahan: yang rusak atau gagal diunggah diabaikan, tautan tetap dibuat (pratinjau jatuh ke gambar buatan server).
    let imagePath: string | null = null;
    const [, type, data] = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/.exec(input.image ?? '') ?? [];
    if (type && data && deps.storage) {
      const bytes = Buffer.from(data, 'base64');
      if (bytes.length > 12 && bytes.length <= IMAGE_LIMIT && imageTypes[type as keyof typeof imageTypes](bytes)) {
        const path = `${new Date().toISOString().slice(0, 7)}/${newId()}${newId()}.${type === 'jpeg' ? 'jpg' : type}`;
        try {
          await deps.storage.upload(path, bytes, `image/${type}`, SHARE_PREVIEW_BUCKET);
          imagePath = path;
        } catch {
          request.log.warn({ requestId: request.id }, 'Shared design image was not stored');
        }
      }
    }
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const id = newId();
      const { rows } = await database.query<{ id: string }>('insert into public.shared_designs (id, product_slug, design, image_path) values ($1, $2, $3::jsonb, $4) on conflict (id) do nothing returning id', [id, input.productSlug, JSON.stringify(input.design), imagePath]);
      if (rows[0]) return { id, imageUrl: imageUrl(imagePath) };
    }
    throw new HttpError(503, 'SHARE_UNAVAILABLE', 'Fitur bagikan belum tersedia. Coba lagi sebentar.');
  });

  app.get('/v1/shared-designs/:id', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async request => {
    const id = idSchema.safeParse((request.params as { id?: string }).id);
    if (!id.success) throw new HttpError(404, 'NOT_FOUND', 'Desain tidak ditemukan.');
    const { rows } = await db().query<{ product_slug: string; design: Record<string, string>; image_path: string | null }>('select product_slug, design, image_path from public.shared_designs where id = $1', [id.data]);
    if (!rows[0]) throw new HttpError(404, 'NOT_FOUND', 'Desain tidak ditemukan.');
    return { id: id.data, productSlug: rows[0].product_slug, design: rows[0].design, imageUrl: imageUrl(rows[0].image_path) };
  });
}

import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { createAdminGuard } from './admin-auth.js';
import {
  MAX_PRODUCT_PHOTOS, photoParamsSchema, productParamsSchema, productPhotoTypes, registerPhotoSchema, reorderPhotosSchema, updatePhotoSchema, uploadUrlSchema,
  type AdminProduct, type AdminProductPhoto, type PhotoUploadTarget,
} from './contracts/index.js';
import type { AuthGateway } from './auth-gateway.js';
import type { Database, Queryable } from './database.js';
import { HttpError } from './errors.js';
import { findProduct } from './admin-products.js';
import { StorageGatewayError, type StorageGateway } from './storage-gateway.js';
import { publicProductUrl } from './products.js';

const writeLimit = { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } };
const productNotFound = () => new HttpError(404, 'PRODUCT_NOT_FOUND', 'Produk tidak ditemukan. Muat ulang daftar.');
const photoNotFound = () => new HttpError(404, 'PHOTO_NOT_FOUND', 'Foto tidak ditemukan. Muat ulang halaman.');
const tooMany = () => new HttpError(400, 'TOO_MANY_PHOTOS', `Maksimal ${MAX_PRODUCT_PHOTOS} foto per produk.`);
const storageDown = () => new HttpError(503, 'STORAGE_UNAVAILABLE', 'Penyimpanan foto belum bisa dihubungi. Coba lagi sebentar.');

async function requireProduct(db: Queryable, id: string) {
  const { rows } = await db.query<{ photo_count: number }>(
    "select (select count(*)::int from public.product_assets a where a.product_id = p.id and a.kind = 'image') as photo_count from public.products p where p.id = $1", [id]);
  if (!rows[0]) throw productNotFound();
  return rows[0].photo_count;
}

export function registerProductPhotoRoutes(app: FastifyInstance, deps: { database?: Database; auth?: AuthGateway; storage?: StorageGateway; supabaseUrl?: string }) {
  const requireAdmin = createAdminGuard(deps);
  const storage = () => {
    if (!deps.storage) throw storageDown();
    return deps.storage;
  };
  const guarded = async <T>(work: () => Promise<T>) => {
    try { return await work(); } catch (error) { throw error instanceof StorageGatewayError ? storageDown() : error; }
  };

  // Langkah 1: minta tempat unggah. Browser lalu mengunggah file langsung ke Storage dengan token ini.
  app.post('/v1/admin/products/:id/photos/upload-url', writeLimit, async (request): Promise<PhotoUploadTarget> => {
    const { database } = await requireAdmin(request);
    const { id } = productParamsSchema.parse(request.params);
    const { contentType } = uploadUrlSchema.parse(request.body);
    if (await requireProduct(database, id) >= MAX_PRODUCT_PHOTOS) throw tooMany();
    const path = `${id}/${randomUUID()}.${productPhotoTypes[contentType]}`;
    return guarded(async () => ({ path, token: await storage().createUploadToken(path) }));
  });

  // Langkah 2: daftarkan file yang sudah terunggah sebagai foto produk.
  app.post('/v1/admin/products/:id/photos', writeLimit, async (request, reply): Promise<AdminProductPhoto> => {
    const { database } = await requireAdmin(request);
    const { id } = productParamsSchema.parse(request.params);
    const input = registerPhotoSchema.parse(request.body);
    const count = await requireProduct(database, id);
    // Hanya path yang dibuat langkah 1 untuk produk ini yang diterima.
    if (!new RegExp(`^${id}/[0-9a-f-]{36}\\.(webp|png|jpg)$`).test(input.path)) throw new HttpError(400, 'INVALID_PATH', 'Lokasi foto tidak valid.');
    if (count >= MAX_PRODUCT_PHOTOS) throw tooMany();
    if (!await guarded(() => storage().exists(input.path))) throw new HttpError(400, 'FILE_NOT_UPLOADED', 'File foto belum terunggah. Coba unggah lagi.');
    try {
      const { rows } = await database.query<{ id: string; sort_order: number }>(
        `insert into public.product_assets (product_id, kind, storage_path, alt_text, sort_order)
         values ($1, 'image', $2, $3, (select coalesce(max(sort_order), 0) + 1 from public.product_assets where product_id = $1)) returning id, sort_order`,
        [id, input.path, input.alt]);
      reply.code(201);
      return { id: rows[0].id, url: publicProductUrl(deps.supabaseUrl, input.path), alt: input.alt, sortOrder: rows[0].sort_order };
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === '23505') throw new HttpError(409, 'PHOTO_EXISTS', 'Foto ini sudah ditambahkan.');
      throw error;
    }
  });

  app.patch('/v1/admin/products/:id/photos/:photoId', writeLimit, async (request): Promise<AdminProduct> => {
    const { database } = await requireAdmin(request);
    const { id, photoId } = photoParamsSchema.parse(request.params);
    const { alt } = updatePhotoSchema.parse(request.body);
    const { rows } = await database.query<{ id: string }>("update public.product_assets set alt_text = $3 where id = $2 and product_id = $1 and kind = 'image' returning id", [id, photoId, alt]);
    if (!rows[0]) throw photoNotFound();
    return (await findProduct(database, id, deps.supabaseUrl))!;
  });

  // Urutan baru dikirim lengkap; foto pertama jadi foto utama.
  app.put('/v1/admin/products/:id/photos/order', writeLimit, async (request): Promise<AdminProduct> => {
    const { database } = await requireAdmin(request);
    const { id } = productParamsSchema.parse(request.params);
    const { photoIds } = reorderPhotosSchema.parse(request.body);
    await requireProduct(database, id);
    await database.transaction(async tx => {
      const { rows } = await tx.query<{ id: string }>("select id from public.product_assets where product_id = $1 and kind = 'image' for update", [id]);
      const existing = new Set(rows.map(row => row.id));
      if (existing.size !== photoIds.length || new Set(photoIds).size !== photoIds.length || !photoIds.every(photoId => existing.has(photoId))) {
        throw new HttpError(409, 'PHOTOS_CHANGED', 'Daftar foto sudah berubah. Muat ulang halaman.');
      }
      for (const [index, photoId] of photoIds.entries()) await tx.query('update public.product_assets set sort_order = $2 where id = $1', [photoId, index + 1]);
    });
    return (await findProduct(database, id, deps.supabaseUrl))!;
  });

  app.delete('/v1/admin/products/:id/photos/:photoId', writeLimit, async (request, reply) => {
    const { database } = await requireAdmin(request);
    const { id, photoId } = photoParamsSchema.parse(request.params);
    const { rows } = await database.query<{ storage_path: string }>("delete from public.product_assets where id = $2 and product_id = $1 and kind = 'image' returning storage_path", [id, photoId]);
    if (!rows[0]) throw photoNotFound();
    // Baris sudah terhapus; file yatim di Storage tidak tampil di mana pun, jadi kegagalan hapus file tidak menggagalkan permintaan.
    await deps.storage?.remove([rows[0].storage_path]).catch(() => request.log.warn({ requestId: request.id }, 'Product photo file was not removed from storage'));
    return reply.code(204).send();
  });
}

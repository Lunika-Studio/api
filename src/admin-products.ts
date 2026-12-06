import type { FastifyInstance } from 'fastify';
import { createAdminGuard } from './admin-auth.js';
import {
  createProductSchema, customizationSchema, productParamsSchema, updateProductSchema,
  type AdminProduct, type AdminProductList, type CreateProductInput, type UpdateProductInput,
} from './contracts/index.js';
import type { AuthGateway } from './auth-gateway.js';
import type { Database, Queryable } from './database.js';
import { HttpError } from './errors.js';
import { publicProductUrl } from './products.js';
import { slugify } from './slug.js';
import type { StorageGateway } from './storage-gateway.js';

interface ProductRow {
  id: string; name: string; slug: string; category_id: string | null; category_name: string | null;
  seo_title: string; description: string; material: string; dimensions: string; production_days: number;
  price: number | null; weight_gram: number | null; track_stock: boolean; has_customization: boolean; customization: unknown;
  active: boolean; featured: boolean; created_at: string | Date; updated_at: string | Date;
  photos: { id: string; path: string; alt: string; sort: number }[];
}

export const selectProducts = `
  select p.id, p.name, p.slug, p.category_id, c.name as category_name, p.seo_title, p.description, p.material, p.dimensions,
    p.production_days, p.price, p.weight_gram, p.track_stock, p.has_customization, p.customization, p.active, p.featured,
    p.created_at, p.updated_at,
    coalesce((select json_agg(json_build_object('id', a.id, 'path', a.storage_path, 'alt', a.alt_text, 'sort', a.sort_order) order by a.sort_order, a.created_at, a.id)
      from public.product_assets a where a.product_id = p.id and a.kind = 'image'), '[]'::json) as photos
  from public.products p left join public.categories c on c.id = p.category_id`;

export const toAdminProduct = (row: ProductRow, supabaseUrl: string | undefined): AdminProduct => {
  const customization = customizationSchema.safeParse(row.customization);
  return {
    id: row.id, name: row.name, slug: row.slug, categoryId: row.category_id, categoryName: row.category_name,
    seoTitle: row.seo_title, description: row.description, material: row.material, dimensions: row.dimensions,
    productionDays: row.production_days, price: row.price, weightGram: row.weight_gram, trackStock: row.track_stock,
    hasCustomization: row.has_customization, customization: customization.success ? customization.data : null,
    active: row.active, featured: row.featured,
    photos: row.photos.map(photo => ({ id: photo.id, url: publicProductUrl(supabaseUrl, photo.path), alt: photo.alt, sortOrder: photo.sort })),
    createdAt: new Date(row.created_at).toISOString(), updatedAt: new Date(row.updated_at).toISOString(),
  };
};

export async function findProduct(db: Queryable, id: string, supabaseUrl: string | undefined) {
  const { rows } = await db.query<ProductRow>(`${selectProducts} where p.id = $1`, [id]);
  return rows[0] ? toAdminProduct(rows[0], supabaseUrl) : null;
}

const errorCode = (error: unknown) => error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
const constraint = (error: unknown) => error && typeof error === 'object' && 'constraint' in error ? String(error.constraint) : '';
/** Menerjemahkan pelanggaran constraint database menjadi error yang bisa dibaca admin. */
function translate(error: unknown): never {
  const code = errorCode(error);
  if (code === '23505') throw new HttpError(409, 'SLUG_TAKEN', 'Slug sudah dipakai produk lain.');
  if (code === '23503') throw new HttpError(400, 'CATEGORY_NOT_FOUND', 'Kategori tidak ditemukan. Muat ulang daftar kategori.');
  if (code === '23514' && constraint(error) === 'products_active_requires_price') throw new HttpError(400, 'PRICE_REQUIRED', 'Isi harga dulu sebelum produk ditayangkan.');
  throw error;
}
const notFound = () => new HttpError(404, 'PRODUCT_NOT_FOUND', 'Produk tidak ditemukan. Muat ulang daftar.');
const needsCustomization = () => new HttpError(400, 'CUSTOMIZATION_REQUIRED', 'Isi pengaturan harga kustomisasi sebelum mengaktifkan kustomisasi.');
const emptySlug = () => new HttpError(400, 'INVALID_NAME', 'Nama produk harus memuat huruf atau angka.');
const writeLimit = { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } };

// Kolom yang bisa diubah lewat PATCH; customization disimpan sebagai objek kosong bila null.
const updatable: Record<string, string> = {
  name: 'name', slug: 'slug', categoryId: 'category_id', seoTitle: 'seo_title', description: 'description', material: 'material',
  dimensions: 'dimensions', productionDays: 'production_days', price: 'price', weightGram: 'weight_gram', trackStock: 'track_stock',
  hasCustomization: 'has_customization', customization: 'customization', active: 'active', featured: 'featured',
};

export function registerAdminProductRoutes(app: FastifyInstance, deps: { database?: Database; auth?: AuthGateway; storage?: StorageGateway; supabaseUrl?: string }) {
  const requireAdmin = createAdminGuard(deps);

  app.get('/v1/admin/products', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (request): Promise<AdminProductList> => {
    const { database } = await requireAdmin(request);
    const { rows } = await database.query<ProductRow>(`${selectProducts} order by lower(p.name), p.id`);
    return { products: rows.map(row => toAdminProduct(row, deps.supabaseUrl)) };
  });

  app.get('/v1/admin/products/:id', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (request): Promise<AdminProduct> => {
    const { database } = await requireAdmin(request);
    const { id } = productParamsSchema.parse(request.params);
    const product = await findProduct(database, id, deps.supabaseUrl);
    if (!product) throw notFound();
    return product;
  });

  app.post('/v1/admin/products', writeLimit, async (request, reply): Promise<AdminProduct> => {
    const { database } = await requireAdmin(request);
    const input: CreateProductInput = createProductSchema.parse(request.body);
    const slug = input.slug ?? slugify(input.name);
    if (!slug) throw emptySlug();
    if (input.hasCustomization && !input.customization) throw needsCustomization();
    try {
      const { rows } = await database.query<{ id: string }>(
        `insert into public.products (name, slug, category_id, seo_title, description, material, dimensions, production_days, price, weight_gram, track_stock, has_customization, customization, active, featured)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb, $14, $15) returning id`,
        [input.name, slug, input.categoryId, input.seoTitle, input.description, input.material, input.dimensions, input.productionDays, input.price, input.weightGram,
          input.trackStock, input.hasCustomization, JSON.stringify(input.customization ?? {}), input.active, input.featured]);
      reply.code(201);
      return (await findProduct(database, rows[0].id, deps.supabaseUrl))!;
    } catch (error) {
      translate(error);
    }
  });

  app.patch('/v1/admin/products/:id', writeLimit, async (request): Promise<AdminProduct> => {
    const { database } = await requireAdmin(request);
    const { id } = productParamsSchema.parse(request.params);
    const input: UpdateProductInput = updateProductSchema.parse(request.body);
    const sets: string[] = [];
    const values: unknown[] = [id];
    for (const [key, column] of Object.entries(updatable)) {
      const value = input[key as keyof UpdateProductInput];
      if (value === undefined) continue;
      values.push(key === 'customization' ? JSON.stringify(value ?? {}) : value);
      sets.push(`${column} = $${values.length}${key === 'customization' ? '::jsonb' : ''}`);
    }
    try {
      // Kustomisasi aktif harus punya pengaturan, dicek terhadap nilai yang berlaku setelah perubahan.
      const { rows: current } = await database.query<{ has_customization: boolean; customization: unknown }>('select has_customization, customization from public.products where id = $1', [id]);
      if (!current[0]) throw notFound();
      const willHave = input.hasCustomization ?? current[0].has_customization;
      const config = input.customization !== undefined ? input.customization : customizationSchema.safeParse(current[0].customization).data ?? null;
      if (willHave && !config) throw needsCustomization();
      const { rows } = await database.query<{ id: string }>(`update public.products set ${sets.join(', ')} where id = $1 returning id`, values);
      if (!rows[0]) throw notFound();
    } catch (error) {
      if (error instanceof HttpError) throw error;
      translate(error);
    }
    return (await findProduct(database, id, deps.supabaseUrl))!;
  });

  app.delete('/v1/admin/products/:id', writeLimit, async (request, reply) => {
    const { database } = await requireAdmin(request);
    const { id } = productParamsSchema.parse(request.params);
    // Varian dan foto ikut terhapus; pesanan menyimpan snapshot nama/harga sehingga tidak berubah.
    const { rows: assets } = await database.query<{ storage_path: string }>("select storage_path from public.product_assets where product_id = $1 and kind = 'image'", [id]);
    const { rows } = await database.query<{ id: string }>('delete from public.products where id = $1 returning id', [id]);
    if (!rows[0]) throw notFound();
    // Baris sudah terhapus; kegagalan menghapus file tidak menggagalkan permintaan (file yatim tidak tampil di mana pun).
    await deps.storage?.remove(assets.map(asset => asset.storage_path)).catch(() => request.log.warn({ requestId: request.id }, 'Product photo files were not removed from storage'));
    return reply.code(204).send();
  });
}

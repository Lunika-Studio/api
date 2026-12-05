import type { FastifyInstance } from 'fastify';
import { customizationSchema, productSlugParamsSchema, type ProductDetail } from './contracts/index.js';
import type { Database } from './database.js';
import { HttpError } from './errors.js';

/** track_stock=false → selalu tersedia (made-to-order); true → ada stok di varian aktif atau habis. */
export const availabilitySql = `case
  when not p.track_stock then 'made_to_order'
  when exists (select 1 from public.product_variants v where v.product_id = p.id and v.active and v.stock > 0) then 'in_stock'
  else 'sold_out' end`;

export const publicProductUrl = (supabaseUrl: string | undefined, path: string) =>
  `${supabaseUrl}/storage/v1/object/public/products/${path.split('/').map(encodeURIComponent).join('/')}`;

interface ProductRow {
  slug: string; name: string; seo_title: string; description: string; material: string; dimensions: string;
  production_days: number; price: number; has_customization: boolean; customization: unknown;
  availability: ProductDetail['availability'];
}

export function registerProductRoutes(app: FastifyInstance, deps: { database?: Database; supabaseUrl?: string }) {
  app.get('/v1/products/:slug', async (request): Promise<ProductDetail> => {
    const { slug } = productSlugParamsSchema.parse(request.params);
    if (!deps.database || !deps.supabaseUrl) throw new HttpError(503, 'STORE_UNAVAILABLE', 'Produk belum tersedia. Silakan coba lagi nanti.');
    const { rows } = await deps.database.query<ProductRow>(`
      select p.slug, p.name, p.seo_title, p.description, p.material, p.dimensions, p.production_days, p.price,
        p.has_customization, p.customization, ${availabilitySql} as availability
      from public.products p
      where p.slug = $1 and p.active and p.price is not null`, [slug]);
    const row = rows[0];
    if (!row) throw new HttpError(404, 'PRODUCT_NOT_FOUND', 'Produk tidak ditemukan.');
    const assets = await deps.database.query<{ storage_path: string; alt_text: string }>(`
      select a.storage_path, a.alt_text from public.product_assets a join public.products p on p.id = a.product_id
      where p.slug = $1 and a.kind = 'image' order by a.sort_order, a.created_at, a.id`, [slug]);
    // Konfigurasi rusak tidak boleh menampilkan kustomisasi dengan harga salah; jatuh ke tampilan foto biasa.
    const customization = row.has_customization ? customizationSchema.safeParse(row.customization) : null;
    return {
      slug: row.slug, name: row.name, seoTitle: row.seo_title, description: row.description,
      material: row.material, dimensions: row.dimensions, productionDays: row.production_days, price: row.price,
      hasCustomization: Boolean(customization?.success), customization: customization?.success ? customization.data : null,
      availability: row.availability,
      photos: assets.rows.map(asset => ({ src: publicProductUrl(deps.supabaseUrl, asset.storage_path), alt: asset.alt_text })),
    };
  });
}

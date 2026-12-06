import type { FastifyInstance } from 'fastify';
import { createAdminGuard } from './admin-auth.js';
import { categoryParamsSchema, createCategorySchema, updateCategorySchema, type AdminCategory, type AdminCategoryList } from './contracts/index.js';
import type { AuthGateway } from './auth-gateway.js';
import type { Database, Queryable } from './database.js';
import { HttpError } from './errors.js';
import { slugify } from './slug.js';

interface CategoryRow { id: string; name: string; slug: string; created_at: string | Date; product_count: number }
const toCategory = (row: CategoryRow): AdminCategory => ({
  id: row.id, name: row.name, slug: row.slug, productCount: row.product_count, createdAt: new Date(row.created_at).toISOString(),
});
const selectCategories = `
  select c.id, c.name, c.slug, c.created_at,
    (select count(*)::int from public.products p where p.category_id = c.id) as product_count
  from public.categories c`;

async function findCategory(db: Queryable, id: string) {
  const { rows } = await db.query<CategoryRow>(`${selectCategories} where c.id = $1`, [id]);
  return rows[0] ? toCategory(rows[0]) : null;
}

const isUniqueViolation = (error: unknown) => Boolean(error && typeof error === 'object' && 'code' in error && error.code === '23505');
const slugTaken = () => new HttpError(409, 'SLUG_TAKEN', 'Slug sudah dipakai kategori lain.');
const notFound = () => new HttpError(404, 'CATEGORY_NOT_FOUND', 'Kategori tidak ditemukan. Muat ulang daftar.');
const emptySlug = () => new HttpError(400, 'INVALID_NAME', 'Nama kategori harus memuat huruf atau angka.');
const writeLimit = { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } };

export function registerCategoryRoutes(app: FastifyInstance, deps: { database?: Database; auth?: AuthGateway }) {
  const requireAdmin = createAdminGuard(deps);

  app.get('/v1/admin/categories', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (request): Promise<AdminCategoryList> => {
    const { database } = await requireAdmin(request);
    const { rows } = await database.query<CategoryRow>(`${selectCategories} order by lower(c.name), c.id`);
    return { categories: rows.map(toCategory) };
  });

  app.post('/v1/admin/categories', writeLimit, async (request, reply): Promise<AdminCategory> => {
    const { database } = await requireAdmin(request);
    const input = createCategorySchema.parse(request.body);
    const slug = input.slug ?? slugify(input.name);
    if (!slug) throw emptySlug();
    try {
      const { rows } = await database.query<{ id: string }>('insert into public.categories (name, slug) values ($1, $2) returning id', [input.name, slug]);
      const category = await findCategory(database, rows[0].id);
      reply.code(201);
      return category!;
    } catch (error) {
      if (isUniqueViolation(error)) throw slugTaken();
      throw error;
    }
  });

  app.patch('/v1/admin/categories/:id', writeLimit, async (request): Promise<AdminCategory> => {
    const { database } = await requireAdmin(request);
    const { id } = categoryParamsSchema.parse(request.params);
    const input = updateCategorySchema.parse(request.body);
    try {
      const { rows } = await database.query<{ id: string }>(
        'update public.categories set name = coalesce($2, name), slug = coalesce($3, slug) where id = $1 returning id',
        [id, input.name ?? null, input.slug ?? null]);
      if (!rows[0]) throw notFound();
    } catch (error) {
      if (isUniqueViolation(error)) throw slugTaken();
      throw error;
    }
    return (await findCategory(database, id))!;
  });

  app.delete('/v1/admin/categories/:id', writeLimit, async (request, reply) => {
    const { database } = await requireAdmin(request);
    const { id } = categoryParamsSchema.parse(request.params);
    // products.category_id is "on delete set null", so products survive without a category.
    const { rows } = await database.query<{ id: string }>('delete from public.categories where id = $1 returning id', [id]);
    if (!rows[0]) throw notFound();
    return reply.code(204).send();
  });
}

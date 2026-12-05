import Fastify, { LogController } from 'fastify';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import pg from 'pg';
import { attachDatabasePool } from '@vercel/functions';
import { createClient } from '@supabase/supabase-js';
import { catalogQuerySchema, type AdminIdentity, type CatalogProduct, type CatalogResponse, type Category } from './contracts/index.js';
import { ZodError } from 'zod';
import type { Config } from './config.js';

type Database = Pick<pg.Pool, 'query'>;
class HttpError extends Error {
  constructor(public statusCode: number, public code: string, message: string) { super(message); }
}

export async function buildApp(config: Config, options: { database?: Database; logger?: boolean; factory?: typeof Fastify } = {}) {
  const app = (options.factory ?? Fastify)({
    logger: options.logger === false ? false : {
      level: 'info',
      redact: ['req.headers.authorization', 'req.headers["x-order-token"]', 'req.headers.cookie', 'res.headers["set-cookie"]'],
    },
    bodyLimit: 64 * 1024,
    logController: new LogController({ disableRequestLogging: true }),
  });
  const ownedPool = !options.database && config.DATABASE_URL ? new pg.Pool({ connectionString: config.DATABASE_URL, max: 5, connectionTimeoutMillis: 5000, statement_timeout: 10000 }) : undefined;
  const database = options.database ?? ownedPool;
  if (ownedPool && process.env.VERCEL) attachDatabasePool(ownedPool);
  const supabase = config.SUPABASE_URL && config.SUPABASE_SECRET_KEY
    ? createClient(config.SUPABASE_URL, config.SUPABASE_SECRET_KEY, { auth: { persistSession: false, autoRefreshToken: false } }) : null;

  await app.register(cors, { origin: config.CORS_ORIGINS.split(',').map(origin => origin.trim()).filter(Boolean), allowedHeaders: ['Content-Type', 'Authorization', 'X-Order-Token', 'Idempotency-Key'] });
  await app.register(helmet);
  await app.register(rateLimit, { max: 120, timeWindow: '1 minute' });
  app.addHook('onClose', async () => { await ownedPool?.end(); });
  app.addHook('onSend', async (_request, reply) => { reply.header('Cache-Control', 'no-store'); });

  app.setErrorHandler((error, request, reply) => {
    const declaredStatus = error && typeof error === 'object' && 'statusCode' in error && typeof error.statusCode === 'number' ? error.statusCode : 500;
    const statusCode = error instanceof ZodError ? 400 : error instanceof HttpError ? error.statusCode : declaredStatus >= 400 && declaredStatus < 500 ? declaredStatus : 500;
    const code = error instanceof ZodError ? 'INVALID_INPUT' : error instanceof HttpError ? error.code : statusCode === 429 ? 'RATE_LIMITED' : statusCode < 500 ? 'BAD_REQUEST' : 'INTERNAL_ERROR';
    const message = error instanceof ZodError ? 'Parameter permintaan tidak valid.' : error instanceof HttpError ? error.message : statusCode === 429 ? 'Terlalu banyak permintaan. Coba lagi sebentar.' : statusCode < 500 ? 'Permintaan tidak dapat diproses.' : 'Terjadi gangguan. Silakan coba lagi.';
    if (statusCode >= 500) request.log.error({ requestId: request.id, code }, 'Request failed');
    reply.code(statusCode).send({ error: { code, message }, requestId: request.id });
  });
  app.setNotFoundHandler((request, reply) => reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'Halaman tidak ditemukan.' }, requestId: request.id }));

  app.get('/health', async () => ({ status: 'ok', service: 'lulika-api' }));
  app.get('/ready', async (_request, reply) => {
    if (!database || !supabase) return reply.code(503).send({ status: 'not_ready', reason: 'Supabase configuration is incomplete' });
    try {
      await database.query('select 1 from public.shop_settings limit 1');
      return { status: 'ready' };
    } catch {
      return reply.code(503).send({ status: 'not_ready', reason: 'Database is unavailable or migrations are pending' });
    }
  });

  app.get('/v1/catalog', async (request): Promise<CatalogResponse> => {
    const query = catalogQuerySchema.parse(request.query);
    if (!database || !config.SUPABASE_URL) throw new HttpError(503, 'STORE_UNAVAILABLE', 'Katalog belum tersedia. Silakan coba lagi nanti.');
    const pageSize = 20;
    const result = await database.query<{
      id: string; name: string; slug: string; description: string; material: string;
      production_days: number; price_from: number; image_path: string | null; availability: CatalogProduct['availability'];
    }>(`
      select p.id, p.name, p.slug, p.description, p.material, p.production_days,
        v.price_from, a.storage_path as image_path,
        case when v.in_stock then 'in_stock' when v.made_to_order then 'made_to_order' else 'sold_out' end as availability
      from public.products p
      join lateral (
        select min(price) as price_from, bool_or(stock > 0) as in_stock, bool_or(made_to_order) as made_to_order
        from public.product_variants where product_id = p.id and active
      ) v on v.price_from is not null
      left join lateral (
        select storage_path from public.product_assets where product_id = p.id and kind = 'image'
        order by sort_order, created_at, id limit 1
      ) a on true
      where p.active and ($1 = '' or strpos(lower(p.name), lower($1)) > 0)
        and ($2::uuid is null or p.category_id = $2)
      order by p.featured desc, p.created_at desc, p.id
      limit $3 offset $4
    `, [query.search, query.category ?? null, pageSize + 1, (query.page - 1) * pageSize]);
    const categories = await database.query<Category>('select id, name, slug from public.categories order by name');
    return {
      products: result.rows.slice(0, pageSize).map(row => ({
        id: row.id, name: row.name, slug: row.slug, description: row.description, material: row.material,
        productionDays: row.production_days, priceFrom: row.price_from, availability: row.availability,
        imageUrl: row.image_path ? `${config.SUPABASE_URL}/storage/v1/object/public/products/${row.image_path.split('/').map(encodeURIComponent).join('/')}` : null,
      })),
      categories: categories.rows, page: query.page, hasMore: result.rows.length > pageSize,
    };
  });

  app.get('/v1/admin/me', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (request): Promise<AdminIdentity> => {
    const token = request.headers.authorization?.match(/^Bearer ([^\s]+)$/)?.[1];
    if (!token) throw new HttpError(401, 'UNAUTHORIZED', 'Silakan masuk sebagai admin.');
    if (!supabase || !database) throw new HttpError(503, 'AUTH_UNAVAILABLE', 'Login admin belum tersedia.');
    const { data, error } = await supabase.auth.getUser(token);
    if (error || !data.user) throw new HttpError(401, 'UNAUTHORIZED', 'Sesi sudah berakhir. Silakan masuk lagi.');
    const admin = await database.query('select user_id from public.admin_users where user_id = $1', [data.user.id]);
    if (!admin.rows.length) throw new HttpError(403, 'FORBIDDEN', 'Akun ini tidak memiliki akses admin.');
    return { id: data.user.id, email: data.user.email ?? null };
  });
  return app;
}

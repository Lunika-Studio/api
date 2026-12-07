import Fastify, { LogController } from 'fastify';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import pg from 'pg';
import { attachDatabasePool } from '@vercel/functions';
import { createClient } from '@supabase/supabase-js';
import { catalogQuerySchema, type CatalogProduct, type CatalogResponse, type Category } from './contracts/index.js';
import { ZodError } from 'zod';
import type { Config } from './config.js';

import { poolDatabase, type Database } from './database.js';
import { supabaseAuthGateway, type AuthGateway } from './auth-gateway.js';
import { HttpError } from './errors.js';
import { registerDashboardRoutes } from './admin-dashboard.js';
import { registerAdminRoutes } from './admin-users.js';
import { registerCategoryRoutes } from './admin-categories.js';
import { registerAdminProductRoutes } from './admin-products.js';
import { registerProductPhotoRoutes } from './admin-product-photos.js';
import { createClientIp, createClientKey } from './abuse.js';
import { turnstileVerifier, type CaptchaVerifier } from './captcha.js';
import { smtpMailGateway, type MailGateway } from './mailer.js';
import { supabaseStorageGateway, type StorageGateway } from './storage-gateway.js';
import { komerceShippingGateway, type ShippingGateway } from './shipping-gateway.js';
import { registerShippingRoutes } from './shipping.js';
import { registerOrderRoutes } from './orders.js';
import { registerSharedDesignRoutes } from './shared-designs.js';
import { registerJobRoutes } from './internal-jobs.js';
import { registerAdminShippingRoutes } from './admin-shipping.js';
import { registerFilamentRoutes } from './filaments.js';
import { availabilitySql, publicProductUrl, registerProductRoutes } from './products.js';

export async function buildApp(config: Config, options: { database?: Database; auth?: AuthGateway; storage?: StorageGateway; mailer?: MailGateway; captcha?: CaptchaVerifier; shipping?: ShippingGateway; logger?: boolean; factory?: typeof Fastify } = {}) {
  const app = (options.factory ?? Fastify)({
    logger: options.logger === false ? false : {
      level: 'info',
      redact: ['req.headers.authorization', 'req.headers["x-order-token"]', 'req.headers.cookie', 'res.headers["set-cookie"]'],
    },
    bodyLimit: 64 * 1024,
    logController: new LogController({ disableRequestLogging: true }),
  });
  const ownedPool = !options.database && config.DATABASE_URL ? new pg.Pool({ connectionString: config.DATABASE_URL, max: 5, connectionTimeoutMillis: 5000, statement_timeout: 10000 }) : undefined;
  const database = options.database ?? (ownedPool && poolDatabase(ownedPool));
  if (ownedPool && process.env.VERCEL) attachDatabasePool(ownedPool);
  const supabase = config.SUPABASE_URL && config.SUPABASE_SECRET_KEY
    ? createClient(config.SUPABASE_URL, config.SUPABASE_SECRET_KEY, { auth: { persistSession: false, autoRefreshToken: false } }) : null;
  const auth = options.auth ?? (supabase ? supabaseAuthGateway(supabase) : undefined);
  const storage = options.storage ?? (supabase ? supabaseStorageGateway(supabase) : undefined);
  const shipping = options.shipping ?? (config.RAJAONGKIR_API_KEY ? komerceShippingGateway(config.RAJAONGKIR_API_KEY) : undefined);

  await app.register(cors, { origin: config.CORS_ORIGINS.split(',').map(origin => origin.trim()).filter(Boolean), methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'], allowedHeaders: ['Content-Type', 'Authorization', 'X-Order-Token', 'Idempotency-Key'] });
  await app.register(helmet);
  const clientKey = createClientKey(config.PROXY_SHARED_SECRET);
  const clientIp = createClientIp(config.PROXY_SHARED_SECRET);
  await app.register(rateLimit, { max: 120, timeWindow: '1 minute', keyGenerator: clientKey });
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

  app.get('/health', async () => ({ status: 'ok', service: 'lunika-api' }));
  app.get('/ready', async (_request, reply) => {
    if (!database || !auth) return reply.code(503).send({ status: 'not_ready', reason: 'Supabase configuration is incomplete' });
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
      production_days: number; price: number; image_path: string | null; availability: CatalogProduct['availability'];
    }>(`
      select p.id, p.name, p.slug, p.description, p.material, p.production_days,
        p.price, a.storage_path as image_path,
        ${availabilitySql} as availability
      from public.products p
      left join lateral (
        select storage_path from public.product_assets where product_id = p.id and kind = 'image'
        order by sort_order, created_at, id limit 1
      ) a on true
      where p.active and p.price is not null and ($1 = '' or strpos(lower(p.name), lower($1)) > 0)
        and ($2::uuid is null or p.category_id = $2)
      order by p.featured desc, p.created_at desc, p.id
      limit $3 offset $4
    `, [query.search, query.category ?? null, pageSize + 1, (query.page - 1) * pageSize]);
    const categories = await database.query<Category>('select id, name, slug from public.categories order by name');
    return {
      products: result.rows.slice(0, pageSize).map(row => ({
        id: row.id, name: row.name, slug: row.slug, description: row.description, material: row.material,
        productionDays: row.production_days, priceFrom: row.price, availability: row.availability,
        imageUrl: row.image_path ? publicProductUrl(config.SUPABASE_URL, row.image_path) : null,
      })),
      categories: categories.rows, page: query.page, hasMore: result.rows.length > pageSize,
    };
  });

  registerAdminRoutes(app, { database, auth, inviteRedirectUrl: config.ADMIN_INVITE_REDIRECT_URL });
  registerDashboardRoutes(app, { database, auth });
  registerCategoryRoutes(app, { database, auth });
  registerFilamentRoutes(app, { database, auth });
  registerAdminShippingRoutes(app, { database, auth });
  const mailer = options.mailer ?? smtpMailGateway(config);
  const emailLinks = { store: config.STORE_URL.replace(/\/$/, ''), dashboard: config.DASHBOARD_URL.replace(/\/$/, ''), logo: config.EMAIL_LOGO_URL };
  registerJobRoutes(app, { database, storage, mailer, emailLinks, cronSecret: config.CRON_SECRET });
  const { quoteRates } = registerShippingRoutes(app, { database, gateway: shipping, originId: config.SHIPPING_ORIGIN_ID, clientKey, dailyBudget: config.PROVIDER_DAILY_BUDGET, cacheMs: config.SHIPPING_CACHE_HOURS * 60 * 60 * 1000 });
  registerOrderRoutes(app, { database, auth, storage, mailer, emailLinks, clientKey, clientIp, captcha: options.captcha ?? (config.TURNSTILE_SECRET_KEY ? turnstileVerifier(config.TURNSTILE_SECRET_KEY) : undefined), quoteRates, supabaseUrl: config.SUPABASE_URL });
  registerSharedDesignRoutes(app, { database, storage, supabaseUrl: config.SUPABASE_URL, clientKey });
  registerAdminProductRoutes(app, { database, auth, storage, supabaseUrl: config.SUPABASE_URL });
  registerProductPhotoRoutes(app, { database, auth, storage, supabaseUrl: config.SUPABASE_URL });
  registerProductRoutes(app, { database, supabaseUrl: config.SUPABASE_URL });
  return app;
}

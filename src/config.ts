import { z } from 'zod';

const optionalValue = z.preprocess(value => value === '' ? undefined : value, z.string().min(1).optional());
const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  CORS_ORIGINS: z.string().default('http://localhost:3000,http://localhost:5173'),
  DATABASE_URL: optionalValue,
  SUPABASE_URL: z.preprocess(value => value === '' ? undefined : value, z.url().optional()),
  SUPABASE_SECRET_KEY: optionalValue,
  ADMIN_INVITE_REDIRECT_URL: z.preprocess(value => value === '' ? undefined : value, z.url().optional()),
  // Ongkir (RajaOngkir/Komerce). Tanpa kunci atau asal, endpoint ongkir menjawab 503.
  RAJAONGKIR_API_KEY: optionalValue,
  SHIPPING_ORIGIN_ID: z.preprocess(value => value === '' ? undefined : value, z.coerce.number().int().positive().optional()),
  // Email progres pesanan (SMTP). Tanpa ketiganya, email tidak dikirim dan pesanan tetap jalan.
  SMTP_HOST: optionalValue,
  SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(465),
  SMTP_USER: optionalValue,
  SMTP_PASSWORD: optionalValue,
  MAIL_FROM: z.preprocess(value => value === '' ? undefined : value, z.email().optional()),
  // Secret bersama dengan proxy store agar IP asli pembeli dipercaya untuk pembatasan pemakaian.
  PROXY_SHARED_SECRET: z.preprocess(value => value === '' ? undefined : value, z.string().min(16).optional()),
  // Cloudflare Turnstile (captcha di pembuatan pesanan). Tanpa secret, pemeriksaan captcha dilewati.
  TURNSTILE_SECRET_KEY: optionalValue,
  // Secret untuk job terjadwal (GitHub Actions memanggil /v1/internal/jobs/*). Tanpa ini, endpoint job menjawab 503.
  CRON_SECRET: z.preprocess(value => value === '' ? undefined : value, z.string().min(24).optional()),
  // Alamat dasar untuk tautan dan logo di email (ubah ke domain produksi saat go-live).
  STORE_URL: z.url().default('https://dev.lunikastudio.com'),
  DASHBOARD_URL: z.url().default('https://dev-dashboard.lunikastudio.com'),
  EMAIL_LOGO_URL: z.url().default('https://dev-dashboard.lunikastudio.com/brand/lunika-horizontal-header.png'),
  // Batas hit provider ongkir per hari (kuota gratis 100); lewat itu pencarian baru dilayani dari cache saja.
  PROVIDER_DAILY_BUDGET: z.coerce.number().int().min(1).max(100000).default(80),
  SHIPPING_CACHE_HOURS: z.coerce.number().int().min(1).max(168).default(24),
});
export type Config = z.infer<typeof schema>;
export function readConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const result = schema.safeParse(env);
  if (!result.success) throw new Error(`Invalid environment variables: ${result.error.issues.map(issue => issue.path.join('.')).join(', ')}`);
  const config = result.data;
  if (config.NODE_ENV === 'production' && (!config.DATABASE_URL || !config.SUPABASE_URL || !config.SUPABASE_SECRET_KEY)) {
    throw new Error('Production requires DATABASE_URL, SUPABASE_URL, and SUPABASE_SECRET_KEY');
  }
  return config;
}

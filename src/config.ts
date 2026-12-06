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

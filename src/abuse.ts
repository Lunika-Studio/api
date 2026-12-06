import { createHmac, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import type { FastifyRequest } from 'fastify';
import type { Queryable } from './database.js';

/**
 * Kunci klien untuk pembatasan: hash dari IP pembeli. Browser tidak memanggil API langsung (semua lewat proxy store), jadi IP koneksi
 * selalu milik proxy. IP asli hanya dipercaya bila proxy menyertakan secret bersama; tanpa itu dipakai IP koneksi.
 */
export function createClientIp(secret?: string) {
  const expected = secret ? Buffer.from(secret) : null;
  return (request: FastifyRequest): string => {
    let ip = request.ip;
    const proof = request.headers['x-lunika-proxy-secret'];
    const forwarded = request.headers['x-lunika-client-ip'];
    if (expected && typeof proof === 'string' && typeof forwarded === 'string' && isIP(forwarded)) {
      const given = Buffer.from(proof);
      if (given.length === expected.length && timingSafeEqual(given, expected)) ip = forwarded;
    }
    return ip;
  };
}

export function createClientKey(secret?: string) {
  const clientIp = createClientIp(secret);
  return (request: FastifyRequest): string => createHmac('sha256', secret ?? 'lunika-client-key').update(clientIp(request)).digest('hex').slice(0, 32);
}

/** Menambah hitungan satu jendela waktu secara atomik; `allowed` bernilai false bila batas sudah terlampaui. */
export async function consume(db: Queryable, key: string, max: number, windowSeconds: number, offsetSeconds = 0) {
  const { rows } = await db.query<{ count: number }>(
    `insert into public.rate_limits (key, window_start, count)
     values ($1, to_timestamp(floor((extract(epoch from now()) + $3::int) / $2::int) * $2::int - $3::int), 1)
     on conflict (key, window_start) do update set count = public.rate_limits.count + 1
     returning count`, [key, windowSeconds, offsetSeconds]);
  if (Math.random() < 0.01) await db.query("delete from public.rate_limits where window_start < now() - interval '3 days'").catch(() => undefined);
  return { allowed: rows[0].count <= max, count: rows[0].count };
}

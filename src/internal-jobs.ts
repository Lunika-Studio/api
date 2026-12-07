import { createHash, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Database } from './database.js';
import { HttpError } from './errors.js';
import type { MailGateway } from './mailer.js';
import type { EmailLinks } from './email-layout.js';
import { adminEmails, expireOrders } from './orders.js';
import { recapMail, type DailyRecap } from './order-emails.js';
import { SHARE_PREVIEW_BUCKET, type StorageGateway } from './storage-gateway.js';

const digest = (value: string) => createHash('sha256').update(value).digest();

/** Job terjadwal (GitHub Actions) memanggil route ini dengan `Authorization: Bearer <CRON_SECRET>`. */
export function registerJobRoutes(app: FastifyInstance, deps: { database?: Database; storage?: StorageGateway; mailer?: MailGateway; emailLinks: EmailLinks; cronSecret?: string }) {
  const expected = deps.cronSecret ? digest(deps.cronSecret) : null;
  const guard = (request: FastifyRequest) => {
    if (!expected) throw new HttpError(503, 'JOBS_DISABLED', 'Job terjadwal belum dikonfigurasi.');
    const given = /^Bearer (.+)$/.exec(request.headers.authorization ?? '')?.[1];
    if (!given || !timingSafeEqual(digest(given), expected)) throw new HttpError(401, 'UNAUTHORIZED', 'Tidak diizinkan.');
    if (!deps.database) throw new HttpError(503, 'JOBS_UNAVAILABLE', 'Database belum tersedia.');
    return deps.database;
  };

  // Menandai pesanan yang lewat batas bayar dan membuang catatan pembatas pemakaian lama. Query ke database ini
  // sekaligus menjadi tanda aktivitas supaya proyek Supabase Free tidak di-pause.
  app.post('/v1/internal/jobs/maintenance', async request => {
    const database = guard(request);
    await expireOrders(database);
    const { rows } = await database.query<{ purged: number }>("with gone as (delete from public.rate_limits where window_start < now() - interval '3 days' returning 1) select count(*)::int as purged from gone");
    // Desain yang dibagikan dan gambarnya dibuang setelah 30 hari; gambar gagal dihapus tidak menggagalkan job (tercatat saja).
    const { rows: old } = await database.query<{ id: string; image_path: string | null }>("select id, image_path from public.shared_designs where created_at < now() - interval '30 days' limit 500");
    if (old.length && (deps.storage || old.every(row => !row.image_path))) {
      const paths = old.flatMap(row => row.image_path ? [row.image_path] : []);
      try {
        await deps.storage?.remove(paths, SHARE_PREVIEW_BUCKET);
        await database.query('delete from public.shared_designs where id = any($1::text[])', [old.map(row => row.id)]);
      } catch {
        request.log.warn({ requestId: request.id }, 'Shared design cleanup failed');
      }
    }
    return { ok: true, purgedRateLimits: rows[0].purged, purgedSharedDesigns: old.length };
  });

  // Rekap harian: dijalankan sekitar 01.00 WIB, merangkum kemarin (WIB) dan mengirimnya ke semua admin lewat email.
  app.post('/v1/internal/jobs/daily-recap', async request => {
    const database = guard(request);
    await expireOrders(database);
    const { rows } = await database.query<{ recap: DailyRecap }>(`
      with bounds as (
        select (now() at time zone 'Asia/Jakarta')::date as today
      ), span as (
        select to_char(today - 1, 'DD-MM-YYYY') as label,
          (today - 1)::timestamp at time zone 'Asia/Jakarta' as day_start,
          today::timestamp at time zone 'Asia/Jakarta' as day_end,
          date_trunc('month', (today - 1)::timestamp)::timestamp at time zone 'Asia/Jakarta' as month_start
        from bounds
      ), confirmed as (
        select o.subtotal, o.paid_at from public.orders o where o.status in ('in_production', 'shipped', 'completed') and o.paid_at is not null
      )
      select json_build_object(
        'date', r.label,
        'created', (select count(*) from public.orders o where o.created_at >= r.day_start and o.created_at < r.day_end),
        'paid', (select count(*) from confirmed c where c.paid_at >= r.day_start and c.paid_at < r.day_end),
        'revenue', coalesce((select sum(c.subtotal) from confirmed c where c.paid_at >= r.day_start and c.paid_at < r.day_end), 0),
        'expired', (select count(*) from public.orders o where o.status = 'expired' and o.expires_at >= r.day_start and o.expires_at < r.day_end),
        'monthCreated', (select count(*) from public.orders o where o.created_at >= r.month_start and o.created_at < r.day_end),
        'monthPaid', (select count(*) from confirmed c where c.paid_at >= r.month_start and c.paid_at < r.day_end),
        'monthRevenue', coalesce((select sum(c.subtotal) from confirmed c where c.paid_at >= r.month_start and c.paid_at < r.day_end), 0),
        'queue', (select json_build_object(
          'awaitingPayment', count(*) filter (where o.status = 'awaiting_payment'),
          'paymentVerification', count(*) filter (where o.status = 'payment_verification'),
          'staleVerification', count(*) filter (where o.status = 'payment_verification' and coalesce(o.payment_submitted_at, o.created_at) < now() - interval '12 hours'),
          'inProduction', count(*) filter (where o.status = 'in_production'),
          'shipped', count(*) filter (where o.status = 'shipped')) from public.orders o)
      ) as recap from span r
    `);
    const recipients = await adminEmails(database);
    if (!deps.mailer || !recipients.length) return { ok: true, sent: false };
    try {
      await deps.mailer.send({ to: recipients, ...recapMail(rows[0].recap, deps.emailLinks) });
    } catch {
      request.log.error({ requestId: request.id }, 'Daily recap email failed');
      throw new HttpError(502, 'MAIL_FAILED', 'Email rekap gagal dikirim.');
    }
    return { ok: true, sent: true, recipients: recipients.length };
  });
}

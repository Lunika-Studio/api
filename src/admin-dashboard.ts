import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { createAdminGuard } from './admin-auth.js';
import type { AuthGateway } from './auth-gateway.js';
import type { Database } from './database.js';
import type { DashboardOverview } from './contracts/dashboard.js';

export function registerDashboardRoutes(app: FastifyInstance, deps: { database?: Database; auth?: AuthGateway }) {
  const requireAdmin = createAdminGuard(deps);
  app.get('/v1/admin/dashboard', async (request): Promise<DashboardOverview> => {
    const { database } = await requireAdmin(request);
    const { days } = z.object({ days: z.coerce.number().pipe(z.union([z.literal(7), z.literal(30)])).default(7) }).parse(request.query);
    // One snapshot keeps the period, queue and graph consistent across midnight in WIB.
    const { rows } = await database.query<{ overview: DashboardOverview }>(`
      with bounds as (
        select now() as current_time, (now() at time zone 'Asia/Jakarta')::date as today,
          ((now() at time zone 'Asia/Jakarta')::date - ($1::int - 1)) as first_day
      ), orders as (
        select o.*, case when status = 'awaiting_payment' and expires_at <= b.current_time then 'expired' else status end as effective_status
        from public.orders o cross join bounds b
      ), days as (
        select generate_series(b.first_day::timestamp, b.today::timestamp, interval '1 day')::date as day from bounds b
      ), created as (
        select (created_at at time zone 'Asia/Jakarta')::date as day, count(*)::int as orders
        from orders, bounds b where created_at >= b.first_day::timestamp at time zone 'Asia/Jakarta' and created_at <= b.current_time group by 1
      ), paid as (
        select (paid_at at time zone 'Asia/Jakarta')::date as day, sum(subtotal)::bigint as revenue, count(*)::int as orders
        from orders, bounds b where paid_at >= b.first_day::timestamp at time zone 'Asia/Jakarta' and paid_at <= b.current_time
          and effective_status in ('in_production', 'shipped', 'completed') group by 1
      )
      select json_build_object(
        'days', $1::int, 'timezone', 'Asia/Jakarta', 'generatedAt', b.current_time,
        'summary', json_build_object('orders', coalesce((select sum(orders) from created), 0),
          'revenue', coalesce((select sum(revenue) from paid), 0), 'paidOrders', coalesce((select sum(orders) from paid), 0)),
        'queue', (select json_build_object(
          'awaiting_payment', count(*) filter (where effective_status = 'awaiting_payment'),
          'payment_verification', count(*) filter (where effective_status = 'payment_verification'),
          'in_production', count(*) filter (where effective_status = 'in_production'),
          'shipped', count(*) filter (where effective_status = 'shipped')) from orders),
        'daily', (select json_agg(json_build_object('date', d.day, 'orders', coalesce(c.orders, 0), 'revenue', coalesce(p.revenue, 0)) order by d.day)
          from days d left join created c on c.day = d.day left join paid p on p.day = d.day),
        'recentOrders', coalesce((select json_agg(json_build_object('number', r.order_number, 'customerName', r.customer_name,
          'status', r.effective_status, 'total', r.total, 'createdAt', r.created_at) order by r.created_at desc, r.id desc)
          from (select * from orders order by created_at desc, id desc limit 5) r), '[]'::json)
      ) as overview from bounds b
    `, [days]);
    return rows[0].overview;
  });
}

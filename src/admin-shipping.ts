import type { FastifyInstance } from 'fastify';
import { createAdminGuard } from './admin-auth.js';
import { shippingCourierParamsSchema, updateShippingCourierSchema, type AdminShippingCourier, type AdminShippingCourierList } from './contracts/index.js';
import type { AuthGateway } from './auth-gateway.js';
import type { Database } from './database.js';
import { HttpError } from './errors.js';

export function registerAdminShippingRoutes(app: FastifyInstance, deps: { database?: Database; auth?: AuthGateway }) {
  const requireAdmin = createAdminGuard(deps);

  app.get('/v1/admin/shipping/couriers', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (request): Promise<AdminShippingCourierList> => {
    const { database } = await requireAdmin(request);
    const { rows } = await database.query<AdminShippingCourier>('select code, name, active from public.shipping_couriers order by sort_order, code');
    return { couriers: rows };
  });

  app.patch('/v1/admin/shipping/couriers/:code', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (request): Promise<AdminShippingCourier> => {
    const { database } = await requireAdmin(request);
    const { code } = shippingCourierParamsSchema.parse(request.params);
    const { active } = updateShippingCourierSchema.parse(request.body);
    const { rows } = await database.query<AdminShippingCourier>('update public.shipping_couriers set active = $2 where code = $1 returning code, name, active', [code, active]);
    if (!rows[0]) throw new HttpError(404, 'COURIER_NOT_FOUND', 'Ekspedisi tidak ditemukan. Muat ulang daftar.');
    return rows[0];
  });
}

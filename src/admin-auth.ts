import type { FastifyRequest } from 'fastify';
import type { AdminIdentity, AdminRole } from './contracts/index.js';
import type { AuthGateway } from './auth-gateway.js';
import type { Database } from './database.js';
import { HttpError } from './errors.js';

export type AdminActor = AdminIdentity & { database: Database; auth: AuthGateway };

export function createAdminGuard(deps: { database?: Database; auth?: AuthGateway }) {
  const { database, auth } = deps;
  return async function requireAdmin(request: FastifyRequest, role?: 'owner'): Promise<AdminActor> {
    const token = request.headers.authorization?.match(/^Bearer ([^\s]+)$/)?.[1];
    if (!token) throw new HttpError(401, 'UNAUTHORIZED', 'Silakan masuk sebagai admin.');
    if (!auth || !database) throw new HttpError(503, 'AUTH_UNAVAILABLE', 'Login admin belum tersedia.');
    const user = await auth.verifyToken(token);
    if (!user) throw new HttpError(401, 'UNAUTHORIZED', 'Sesi sudah berakhir. Silakan masuk lagi.');
    const { rows } = await database.query<{ role: AdminRole }>('select role from public.admin_users where user_id = $1', [user.id]);
    if (!rows[0]) throw new HttpError(403, 'FORBIDDEN', 'Akun ini tidak memiliki akses admin.');
    if (role === 'owner' && rows[0].role !== 'owner') throw new HttpError(403, 'OWNER_ONLY', 'Hanya owner yang bisa mengelola admin.');
    return { id: user.id, email: user.email, role: rows[0].role, database, auth };
  };
}

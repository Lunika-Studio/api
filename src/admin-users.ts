import type { FastifyInstance, FastifyRequest } from 'fastify';
import { adminUserParamsSchema, inviteAdminSchema, type AdminIdentity, type AdminRole, type AdminUser, type AdminUserList, type InviteAdminResult } from './contracts/index.js';
import { AuthGatewayError, type AuthGateway } from './auth-gateway.js';
import type { Database, Queryable } from './database.js';
import { HttpError } from './errors.js';

interface AdminUserRow {
  user_id: string; email: string | null; role: AdminRole;
  email_confirmed_at: string | Date | null; created_at: string | Date; last_sign_in_at: string | Date | null;
}
const iso = (value: string | Date | null) => value === null ? null : new Date(value).toISOString();
const toAdminUser = (row: AdminUserRow): AdminUser => ({
  id: row.user_id, email: row.email, role: row.role,
  status: row.email_confirmed_at ? 'active' : 'invited',
  createdAt: iso(row.created_at)!, lastSignInAt: iso(row.last_sign_in_at),
});
const selectAdminUsers = `
  select a.user_id, u.email, a.role, u.email_confirmed_at, a.created_at, u.last_sign_in_at
  from public.admin_users a join auth.users u on u.id = a.user_id`;

async function findAdminUser(db: Queryable, id: string) {
  const { rows } = await db.query<AdminUserRow>(`${selectAdminUsers} where a.user_id = $1`, [id]);
  return rows[0] ? toAdminUser(rows[0]) : null;
}

export function registerAdminRoutes(app: FastifyInstance, deps: { database?: Database; auth?: AuthGateway; inviteRedirectUrl?: string }) {
  const { database, auth } = deps;

  async function requireAdmin(request: FastifyRequest, role?: 'owner'): Promise<AdminIdentity & { database: Database; auth: AuthGateway }> {
    const token = request.headers.authorization?.match(/^Bearer ([^\s]+)$/)?.[1];
    if (!token) throw new HttpError(401, 'UNAUTHORIZED', 'Silakan masuk sebagai admin.');
    if (!auth || !database) throw new HttpError(503, 'AUTH_UNAVAILABLE', 'Login admin belum tersedia.');
    const user = await auth.verifyToken(token);
    if (!user) throw new HttpError(401, 'UNAUTHORIZED', 'Sesi sudah berakhir. Silakan masuk lagi.');
    const { rows } = await database.query<{ role: AdminRole }>('select role from public.admin_users where user_id = $1', [user.id]);
    if (!rows[0]) throw new HttpError(403, 'FORBIDDEN', 'Akun ini tidak memiliki akses admin.');
    if (role === 'owner' && rows[0].role !== 'owner') throw new HttpError(403, 'OWNER_ONLY', 'Hanya owner yang bisa mengelola admin.');
    return { id: user.id, email: user.email, role: rows[0].role, database, auth };
  }

  app.get('/v1/admin/me', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (request): Promise<AdminIdentity> => {
    const { id, email, role } = await requireAdmin(request);
    return { id, email, role };
  });

  app.get('/v1/admin/users', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (request): Promise<AdminUserList> => {
    const { database } = await requireAdmin(request);
    const { rows } = await database.query<AdminUserRow>(`${selectAdminUsers} order by a.role = 'owner' desc, a.created_at, a.user_id`);
    return { users: rows.map(toAdminUser) };
  });

  app.post('/v1/admin/users', { config: { rateLimit: { max: 10, timeWindow: '1 hour' } } }, async (request, reply): Promise<InviteAdminResult> => {
    const actor = await requireAdmin(request, 'owner');
    const { email } = inviteAdminSchema.parse(request.body);
    if (!deps.inviteRedirectUrl) throw new HttpError(503, 'INVITE_UNAVAILABLE', 'Undangan admin belum dikonfigurasi di server.');

    const { rows: existing } = await actor.database.query<{ id: string; is_admin: boolean }>(`
      select u.id, exists (select 1 from public.admin_users a where a.user_id = u.id) as is_admin
      from auth.users u where lower(u.email) = $1 limit 1`, [email]);
    if (existing[0]?.is_admin) throw new HttpError(409, 'ALREADY_ADMIN', 'Email ini sudah menjadi admin.');

    let userId = existing[0]?.id;
    let emailSent = false;
    if (!userId) {
      try {
        userId = (await actor.auth.inviteByEmail(email, deps.inviteRedirectUrl)).id;
        emailSent = true;
      } catch (error) {
        if (error instanceof AuthGatewayError && error.reason === 'rate_limited') throw new HttpError(429, 'EMAIL_RATE_LIMITED', 'Batas kirim email Supabase tercapai. Coba lagi nanti.');
        if (error instanceof AuthGatewayError && error.reason === 'email_exists') throw new HttpError(409, 'EMAIL_EXISTS', 'Email ini sudah terdaftar. Muat ulang daftar lalu coba lagi.');
        throw new HttpError(502, 'INVITE_FAILED', 'Undangan belum bisa dikirim. Periksa pengaturan email Supabase.');
      }
    }
    try {
      await actor.database.query("insert into public.admin_users (user_id, role, invited_by) values ($1, 'admin', $2)", [userId, actor.id]);
    } catch (error) {
      if (emailSent) await actor.auth.deleteUser(userId).catch(() => undefined);
      if (error && typeof error === 'object' && 'code' in error && error.code === '23505') throw new HttpError(409, 'ALREADY_ADMIN', 'Email ini sudah menjadi admin.');
      throw error;
    }
    const user = await findAdminUser(actor.database, userId);
    if (!user) throw new HttpError(500, 'INTERNAL_ERROR', 'Terjadi gangguan. Silakan coba lagi.');
    reply.code(201);
    return { user, emailSent };
  });

  app.delete('/v1/admin/users/:id', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (request, reply) => {
    const actor = await requireAdmin(request, 'owner');
    const { id } = adminUserParamsSchema.parse(request.params);
    if (id === actor.id) throw new HttpError(400, 'CANNOT_REVOKE_SELF', 'Kamu tidak bisa mencabut akses akunmu sendiri.');

    const revoked = await actor.database.transaction(async tx => {
      // Serialize admin changes so two owners cannot remove each other at the same moment.
      await tx.query('lock table public.admin_users in share row exclusive mode');
      const { rows: actorRows } = await tx.query<{ role: AdminRole }>('select role from public.admin_users where user_id = $1', [actor.id]);
      if (actorRows[0]?.role !== 'owner') throw new HttpError(403, 'OWNER_ONLY', 'Hanya owner yang bisa mengelola admin.');
      const target = await findAdminUser(tx, id);
      if (!target) throw new HttpError(404, 'ADMIN_NOT_FOUND', 'Admin tidak ditemukan. Muat ulang daftar.');
      if (target.role === 'owner') {
        const { rows } = await tx.query<{ owners: number }>("select count(*)::int as owners from public.admin_users where role = 'owner'");
        if (rows[0].owners <= 1) throw new HttpError(409, 'LAST_OWNER', 'Owner terakhir tidak bisa dicabut.');
      }
      await tx.query('delete from public.admin_users where user_id = $1', [id]);
      return target;
    });
    // An unused invite leaves an auth account without a password; remove it so the email can be invited again.
    if (revoked.status === 'invited') await actor.auth.deleteUser(id).catch(() => request.log.warn({ code: 'INVITED_USER_CLEANUP_FAILED' }, 'Invited user cleanup failed'));
    return reply.code(204).send();
  });
}

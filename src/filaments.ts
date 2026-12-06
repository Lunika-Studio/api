import type { FastifyInstance } from 'fastify';
import { createAdminGuard } from './admin-auth.js';
import {
  createFilamentSchema, filamentParamsSchema, updateFilamentSchema,
  type AdminFilament, type AdminFilamentList, type FilamentList,
} from './contracts/index.js';
import type { AuthGateway } from './auth-gateway.js';
import type { Database, Queryable } from './database.js';
import { HttpError } from './errors.js';

interface FilamentRow { id: string; name: string; color_hex: string; material: string; active: boolean; created_at: string | Date }
const toFilament = (row: FilamentRow): AdminFilament => ({
  id: row.id, name: row.name, colorHex: row.color_hex, material: row.material, active: row.active, createdAt: new Date(row.created_at).toISOString(),
});
const columns = 'id, name, color_hex, material, active, created_at';

async function findFilament(db: Queryable, id: string) {
  const { rows } = await db.query<FilamentRow>(`select ${columns} from public.filaments where id = $1`, [id]);
  return rows[0] ? toFilament(rows[0]) : null;
}

const isUniqueViolation = (error: unknown) => Boolean(error && typeof error === 'object' && 'code' in error && error.code === '23505');
const duplicate = () => new HttpError(409, 'FILAMENT_EXISTS', 'Filament dengan nama dan jenis itu sudah ada.');
const notFound = () => new HttpError(404, 'FILAMENT_NOT_FOUND', 'Filament tidak ditemukan. Muat ulang daftar.');
const writeLimit = { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } };

export function registerFilamentRoutes(app: FastifyInstance, deps: { database?: Database; auth?: AuthGateway }) {
  const requireAdmin = createAdminGuard(deps);

  // Publik: hanya filament aktif, untuk pilihan warna di toko.
  app.get('/v1/filaments', async (): Promise<FilamentList> => {
    if (!deps.database) throw new HttpError(503, 'STORE_UNAVAILABLE', 'Pilihan warna belum tersedia. Silakan coba lagi nanti.');
    const { rows } = await deps.database.query<FilamentRow>(`select ${columns} from public.filaments where active order by sort_order, lower(name), id`);
    return { filaments: rows.map(({ id, name, color_hex, material }) => ({ id, name, colorHex: color_hex, material })) };
  });

  app.get('/v1/admin/filaments', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (request): Promise<AdminFilamentList> => {
    const { database } = await requireAdmin(request);
    const { rows } = await database.query<FilamentRow>(`select ${columns} from public.filaments order by sort_order, lower(name), id`);
    return { filaments: rows.map(toFilament) };
  });

  app.post('/v1/admin/filaments', writeLimit, async (request, reply): Promise<AdminFilament> => {
    const { database } = await requireAdmin(request);
    const input = createFilamentSchema.parse(request.body);
    try {
      const { rows } = await database.query<{ id: string }>(
        `insert into public.filaments (name, color_hex, material, active, sort_order)
         values ($1, $2, $3, $4, (select coalesce(max(sort_order), 0) + 1 from public.filaments)) returning id`,
        [input.name, input.colorHex, input.material, input.active]);
      reply.code(201);
      return (await findFilament(database, rows[0].id))!;
    } catch (error) {
      if (isUniqueViolation(error)) throw duplicate();
      throw error;
    }
  });

  app.patch('/v1/admin/filaments/:id', writeLimit, async (request): Promise<AdminFilament> => {
    const { database } = await requireAdmin(request);
    const { id } = filamentParamsSchema.parse(request.params);
    const input = updateFilamentSchema.parse(request.body);
    try {
      const { rows } = await database.query<{ id: string }>(
        `update public.filaments set name = coalesce($2, name), color_hex = coalesce($3, color_hex),
           material = coalesce($4, material), active = coalesce($5, active) where id = $1 returning id`,
        [id, input.name ?? null, input.colorHex ?? null, input.material ?? null, input.active ?? null]);
      if (!rows[0]) throw notFound();
    } catch (error) {
      if (isUniqueViolation(error)) throw duplicate();
      throw error;
    }
    return (await findFilament(database, id))!;
  });

  app.delete('/v1/admin/filaments/:id', writeLimit, async (request, reply) => {
    const { database } = await requireAdmin(request);
    const { id } = filamentParamsSchema.parse(request.params);
    // Pesanan menyimpan snapshot nama/warna, jadi menghapus filament tidak mengubah pesanan lama.
    const { rows } = await database.query<{ id: string }>('delete from public.filaments where id = $1 returning id', [id]);
    if (!rows[0]) throw notFound();
    return reply.code(204).send();
  });
}

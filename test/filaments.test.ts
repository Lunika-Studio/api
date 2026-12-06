import { before, after, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { buildApp } from '../src/build-app.js';
import { readConfig } from '../src/config.js';
import type { AuthGateway } from '../src/auth-gateway.js';
import type { Database } from '../src/database.js';

const pglite = new PGlite();
const database: Database = {
  query: (text, params) => pglite.query(text, params),
  transaction: work => pglite.transaction(tx => work({ query: (text, params) => tx.query(text, params) })),
};
// token === user id, so each test can act as any seeded user.
const auth: AuthGateway = {
  async verifyToken(token) {
    const { rows } = await pglite.query<{ id: string; email: string }>('select id, email from auth.users where id::text = $1', [token]);
    return rows[0] ?? null;
  },
  async inviteByEmail() { throw new Error('not used'); },
  async deleteUser() { throw new Error('not used'); },
};

const config = readConfig({ NODE_ENV: 'test' });
let app: Awaited<ReturnType<typeof buildApp>>;
const admin = '00000000-0000-4000-8000-000000000002';
const outsider = '00000000-0000-4000-8000-000000000003';
const missing = '00000000-0000-4000-8000-0000000000ff';
const as = (id: string) => ({ authorization: `Bearer ${id}` });
let address = 0;
const nextIp = () => `10.2.${Math.floor(++address / 250)}.${address % 250 + 1}`;
const create = (body: unknown, who = admin) => app.inject({ method: 'POST', url: '/v1/admin/filaments', headers: as(who), payload: body as object, remoteAddress: nextIp() });
const patch = (id: string, payload: object) => app.inject({ method: 'PATCH', url: `/v1/admin/filaments/${id}`, headers: as(admin), payload, remoteAddress: nextIp() });

before(async () => {
  await pglite.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth;
    create table auth.users (id uuid primary key, email text unique, email_confirmed_at timestamptz, last_sign_in_at timestamptz);
    create schema storage;
    create table storage.buckets (id text primary key, name text not null, public boolean not null, file_size_limit bigint, allowed_mime_types text[]);
  `);
  for (const name of ['202612050001_initial.sql', '202612050002_admin_roles.sql', '202612060001_product_fields.sql', '202612060002_filaments.sql', '202612060003_shipping_cache.sql', '202612060004_shipping_couriers.sql']) {
    await pglite.exec(await readFile(new URL(`../supabase/migrations/${name}`, import.meta.url), 'utf8'));
  }
  app = await buildApp(config, { logger: false, database, auth });
});
after(async () => { await app.close(); await pglite.close(); });
beforeEach(async () => {
  await pglite.exec('truncate public.filaments, public.admin_users; truncate auth.users cascade;');
  await pglite.query("insert into auth.users (id, email, email_confirmed_at) values ($1, 'admin@lunika.test', now()), ($2, 'outsider@lunika.test', now())", [admin, outsider]);
  await pglite.query("insert into public.admin_users (user_id, role) values ($1, 'admin')", [admin]);
});

test('admin endpoints require a signed-in admin', async () => {
  assert.equal((await app.inject({ url: '/v1/admin/filaments' })).statusCode, 401);
  assert.equal((await app.inject({ url: '/v1/admin/filaments', headers: as(outsider) })).statusCode, 403);
  assert.equal((await create({ name: 'Putih', colorHex: '#ffffff', material: 'PLA' }, outsider)).statusCode, 403);
  assert.equal((await app.inject({ method: 'PATCH', url: `/v1/admin/filaments/${missing}`, headers: as(outsider), payload: { active: false } })).statusCode, 403);
  assert.equal((await app.inject({ method: 'DELETE', url: `/v1/admin/filaments/${missing}`, headers: as(outsider) })).statusCode, 403);
});

test('create normalises the hex, appends to the order, and defaults to active', async () => {
  const first = await create({ name: '  Merah  ', colorHex: '#E03A3A', material: 'PLA' });
  assert.equal(first.statusCode, 201);
  const { id: _id, createdAt: _createdAt, ...fields } = first.json() as Record<string, unknown>;
  assert.deepEqual(fields, { name: 'Merah', colorHex: '#e03a3a', material: 'PLA', active: true });
  await create({ name: 'Biru', colorHex: '#3aa6cf', material: 'PETG' });
  const { filaments } = (await app.inject({ url: '/v1/admin/filaments', headers: as(admin) })).json();
  assert.deepEqual(filaments.map((f: { name: string }) => f.name), ['Merah', 'Biru']);
});

test('invalid input is rejected', async () => {
  const bad = [
    {}, { name: 'X', colorHex: 'merah', material: 'PLA' }, { name: 'X', colorHex: '#fff', material: 'PLA' },
    { name: 'X', colorHex: '#ffffff', material: 'Kayu' }, { name: '', colorHex: '#ffffff', material: 'PLA' },
    { name: 'X', colorHex: '#ffffff', material: 'PLA', extra: 1 },
  ];
  for (const body of bad) assert.equal((await create(body)).statusCode, 400, JSON.stringify(body));
  const { rows } = await pglite.query('select 1 from public.filaments');
  assert.equal(rows.length, 0);
});

test('same name with another material is allowed, duplicate is a conflict', async () => {
  assert.equal((await create({ name: 'Putih', colorHex: '#f4f1ea', material: 'PLA' })).statusCode, 201);
  assert.equal((await create({ name: 'Putih', colorHex: '#f4f1ea', material: 'PETG' })).statusCode, 201);
  const duplicate = await create({ name: 'putih', colorHex: '#ffffff', material: 'PLA' });
  assert.equal(duplicate.statusCode, 409);
  assert.equal(duplicate.json().error.code, 'FILAMENT_EXISTS');
});

test('update, and a conflicting rename', async () => {
  const putih = (await create({ name: 'Putih', colorHex: '#f4f1ea', material: 'PLA' })).json();
  const hitam = (await create({ name: 'Hitam', colorHex: '#2b2d31', material: 'PLA' })).json();
  const changed = await patch(putih.id, { colorHex: '#FFFFFF', active: false });
  assert.equal(changed.statusCode, 200);
  assert.equal(changed.json().colorHex, '#ffffff');
  assert.equal(changed.json().active, false);
  assert.equal(changed.json().name, 'Putih');
  assert.equal((await patch(hitam.id, { name: 'Putih' })).statusCode, 409);
  assert.equal((await patch(putih.id, {})).statusCode, 400);
  assert.equal((await patch(putih.id, { foo: 1 })).statusCode, 400);
  assert.equal((await patch(missing, { active: true })).statusCode, 404);
  assert.equal((await patch('bukan-uuid', { active: true })).statusCode, 400);
});

test('public list shows only active filaments without admin fields', async () => {
  const putih = (await create({ name: 'Putih', colorHex: '#f4f1ea', material: 'PLA' })).json();
  await create({ name: 'Hitam', colorHex: '#2b2d31', material: 'PLA' });
  await patch(putih.id, { active: false });
  const response = await app.inject({ url: '/v1/filaments' });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json().filaments.map(({ id: _id, ...rest }: Record<string, unknown>) => rest), [{ name: 'Hitam', colorHex: '#2b2d31', material: 'PLA' }]);
});

test('delete', async () => {
  const putih = (await create({ name: 'Putih', colorHex: '#f4f1ea', material: 'PLA' })).json();
  const del = (id: string) => app.inject({ method: 'DELETE', url: `/v1/admin/filaments/${id}`, headers: as(admin), remoteAddress: nextIp() });
  assert.equal((await del(putih.id)).statusCode, 204);
  assert.equal((await del(putih.id)).statusCode, 404);
  assert.deepEqual((await app.inject({ url: '/v1/filaments' })).json(), { filaments: [] });
});

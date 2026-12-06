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
const owner = '00000000-0000-4000-8000-000000000001';
const admin = '00000000-0000-4000-8000-000000000002';
const outsider = '00000000-0000-4000-8000-000000000003';
const missing = '00000000-0000-4000-8000-0000000000ff';
const as = (id: string) => ({ authorization: `Bearer ${id}` });
// Writes are rate limited per IP; give each request its own address.
let address = 0;
const nextIp = () => `10.1.${Math.floor(++address / 250)}.${address % 250 + 1}`;
const create = (body: unknown, who = admin) => app.inject({ method: 'POST', url: '/v1/admin/categories', headers: as(who), payload: body as object, remoteAddress: nextIp() });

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
  await pglite.exec('delete from public.products; delete from public.categories; delete from public.admin_users; delete from auth.users;');
  await pglite.query(`insert into auth.users (id, email, email_confirmed_at) values
    ($1, 'owner@lunika.test', now()), ($2, 'admin@lunika.test', now()), ($3, 'outsider@lunika.test', now())`, [owner, admin, outsider]);
  await pglite.query("insert into public.admin_users (user_id, role) values ($1, 'owner'), ($2, 'admin')", [owner, admin]);
});

test('categories require a signed-in admin', async () => {
  assert.equal((await app.inject({ url: '/v1/admin/categories' })).statusCode, 401);
  assert.equal((await app.inject({ url: '/v1/admin/categories', headers: as(outsider) })).statusCode, 403);
  assert.equal((await app.inject({ method: 'POST', url: '/v1/admin/categories', payload: { name: 'Kaos' } })).statusCode, 401);
  assert.equal((await create({ name: 'Kaos' }, outsider)).statusCode, 403);
  assert.equal((await app.inject({ method: 'PATCH', url: `/v1/admin/categories/${missing}`, headers: as(outsider), payload: { name: 'X' } })).statusCode, 403);
  assert.equal((await app.inject({ method: 'DELETE', url: `/v1/admin/categories/${missing}`, headers: as(outsider) })).statusCode, 403);
});

test('empty list is honest, any admin can create', async () => {
  const empty = await app.inject({ url: '/v1/admin/categories', headers: as(admin) });
  assert.equal(empty.statusCode, 200);
  assert.deepEqual(empty.json(), { categories: [] });
  assert.equal((await create({ name: 'Figur' }, admin)).statusCode, 201);
  assert.equal((await create({ name: 'Gantungan' }, owner)).statusCode, 201);
});

test('slug is generated from the name', async () => {
  const kaos = await create({ name: '  Kaos & Polos  ' });
  assert.equal(kaos.statusCode, 201);
  assert.equal(kaos.json().slug, 'kaos-polos');
  assert.equal(kaos.json().name, 'Kaos & Polos');
  assert.equal(kaos.json().productCount, 0);
  assert.equal((await create({ name: 'Mainan Édukasi', slug: '' })).json().slug, 'mainan-edukasi');
});

test('custom slug is used, names without letters or digits are rejected', async () => {
  assert.equal((await create({ name: 'Hiasan', slug: 'dekor-rumah' })).json().slug, 'dekor-rumah');
  const response = await create({ name: '!!!' });
  assert.equal(response.statusCode, 400);
  assert.equal(response.json().error.code, 'INVALID_NAME');
});

test('invalid input is rejected', async () => {
  assert.equal((await create({ name: 'Satu', slug: 'Tidak Valid!' })).statusCode, 400);
  assert.equal((await create({ name: 'Satu', slug: '-awal' })).statusCode, 400);
  assert.equal((await create({ name: '' })).statusCode, 400);
  assert.equal((await create({ name: 'x'.repeat(101) })).statusCode, 400);
  assert.equal((await create({})).statusCode, 400);
  assert.equal((await create({ name: 'Satu', extra: true })).statusCode, 400);
  const { rows } = await pglite.query('select 1 from public.categories');
  assert.equal(rows.length, 0);
});

test('duplicate slug is a conflict', async () => {
  assert.equal((await create({ name: 'Kaos' })).statusCode, 201);
  const response = await create({ name: 'Kaos Lain', slug: 'kaos' });
  assert.equal(response.statusCode, 409);
  assert.equal(response.json().error.code, 'SLUG_TAKEN');
});

test('list is ordered by name with product counts', async () => {
  const kaos = (await create({ name: 'Kaos' })).json();
  await create({ name: 'Aksesoris' });
  await pglite.query("insert into public.products (category_id, name, slug) values ($1, 'A', 'a'), ($1, 'B', 'b'), (null, 'C', 'c')", [kaos.id]);
  const { categories } = (await app.inject({ url: '/v1/admin/categories', headers: as(admin) })).json();
  assert.deepEqual(categories.map((c: { name: string; productCount: number }) => [c.name, c.productCount]), [['Aksesoris', 0], ['Kaos', 2]]);
});

test('update', async () => {
  const kaos = (await create({ name: 'Kaos' })).json();
  const other = (await create({ name: 'Topi' })).json();
  const patch = (id: string, payload: object) => app.inject({ method: 'PATCH', url: `/v1/admin/categories/${id}`, headers: as(admin), payload, remoteAddress: nextIp() });

  const renamed = await patch(kaos.id, { name: 'Kaos Premium' });
  assert.equal(renamed.statusCode, 200);
  assert.equal(renamed.json().name, 'Kaos Premium');
  assert.equal(renamed.json().slug, 'kaos', 'renaming does not change the slug');

  assert.equal((await patch(kaos.id, { slug: 'kaos-baru' })).json().slug, 'kaos-baru');
  const conflict = await patch(kaos.id, { slug: other.slug });
  assert.equal(conflict.statusCode, 409);
  assert.equal(conflict.json().error.code, 'SLUG_TAKEN');
  assert.equal((await patch(kaos.id, {})).statusCode, 400);
  assert.equal((await patch(kaos.id, { foo: 'bar' })).statusCode, 400);
  assert.equal((await patch(missing, { name: 'X' })).statusCode, 404);
  assert.equal((await patch('bukan-uuid', { name: 'X' })).statusCode, 400);
});

test('delete leaves products without a category', async () => {
  const kaos = (await create({ name: 'Kaos' })).json();
  await pglite.query("insert into public.products (category_id, name, slug) values ($1, 'A', 'a'), ($1, 'B', 'b')", [kaos.id]);
  const del = (id: string) => app.inject({ method: 'DELETE', url: `/v1/admin/categories/${id}`, headers: as(admin), remoteAddress: nextIp() });

  assert.equal((await del(kaos.id)).statusCode, 204);
  const { rows } = await pglite.query<{ category_id: string | null }>('select category_id from public.products order by slug');
  assert.deepEqual(rows.map(row => row.category_id), [null, null]);
  assert.equal((await pglite.query('select 1 from public.categories')).rows.length, 0);
  assert.equal((await del(kaos.id)).statusCode, 404);
});

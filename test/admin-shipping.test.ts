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
const auth: AuthGateway = {
  async verifyToken(token) {
    const { rows } = await pglite.query<{ id: string; email: string }>('select id, email from auth.users where id::text = $1', [token]);
    return rows[0] ?? null;
  },
  async inviteByEmail() { throw new Error('not used'); },
  async deleteUser() { throw new Error('not used'); },
};

let app: Awaited<ReturnType<typeof buildApp>>;
const admin = '00000000-0000-4000-8000-000000000002';
const outsider = '00000000-0000-4000-8000-000000000003';
const as = (id: string) => ({ authorization: `Bearer ${id}` });
let address = 0;
const nextIp = () => `10.6.${Math.floor(++address / 250)}.${address % 250 + 1}`;
const list = (who = admin) => app.inject({ url: '/v1/admin/shipping/couriers', headers: as(who), remoteAddress: nextIp() });
const toggle = (code: string, payload: object, who = admin) => app.inject({ method: 'PATCH', url: `/v1/admin/shipping/couriers/${code}`, headers: as(who), payload, remoteAddress: nextIp() });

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
  app = await buildApp(readConfig({ NODE_ENV: 'test' }), { logger: false, database, auth });
});
after(async () => { await app.close(); await pglite.close(); });
beforeEach(async () => {
  await pglite.exec('truncate public.admin_users; truncate auth.users cascade;');
  await pglite.query("update public.shipping_couriers set active = code in ('jne', 'jnt', 'sicepat', 'anteraja', 'lion', 'ninja')");
  await pglite.query("insert into auth.users (id, email, email_confirmed_at) values ($1, 'admin@lunika.test', now()), ($2, 'outsider@lunika.test', now())", [admin, outsider]);
  await pglite.query("insert into public.admin_users (user_id, role) values ($1, 'admin')", [admin]);
});

test('courier settings require a signed-in admin', async () => {
  assert.equal((await app.inject({ url: '/v1/admin/shipping/couriers' })).statusCode, 401);
  assert.equal((await list(outsider)).statusCode, 403);
  assert.equal((await toggle('spx', { active: true }, outsider)).statusCode, 403);
  assert.equal((await app.inject({ method: 'PATCH', url: '/v1/admin/shipping/couriers/spx', payload: { active: true } })).statusCode, 401);
});

test('the migration seeds the official courier codes with the popular ones enabled', async () => {
  const { couriers } = (await list()).json();
  assert.deepEqual(couriers.map((c: { code: string }) => c.code), ['jne', 'jnt', 'sicepat', 'anteraja', 'lion', 'ninja', 'spx', 'ide', 'sap', 'pos', 'tiki', 'wahana', 'rex', 'sentral']);
  assert.deepEqual(couriers.filter((c: { active: boolean }) => c.active).map((c: { code: string }) => c.code), ['jne', 'jnt', 'sicepat', 'anteraja', 'lion', 'ninja']);
  assert.equal(couriers.find((c: { code: string }) => c.code === 'sentral').active, false, 'cargo-only courier stays off');
});

test('an admin can turn a courier on and off', async () => {
  const on = await toggle('spx', { active: true });
  assert.equal(on.statusCode, 200);
  assert.deepEqual(on.json(), { code: 'spx', name: 'SPX', active: true });
  assert.equal((await toggle('SPX', { active: false })).json().active, false, 'codes are case-insensitive');
});

test('unknown couriers and invalid bodies are refused', async () => {
  assert.equal((await toggle('tidakada', { active: true })).statusCode, 404);
  assert.equal((await toggle('spx', {})).statusCode, 400);
  assert.equal((await toggle('spx', { active: 'ya' })).statusCode, 400);
  assert.equal((await toggle('spx', { active: true, name: 'Lain' })).statusCode, 400);
  assert.equal((await toggle('a', { active: true })).statusCode, 400);
});

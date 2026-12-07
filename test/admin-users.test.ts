import { before, after, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { buildApp } from '../src/build-app.js';
import { readConfig } from '../src/config.js';
import { AuthGatewayError, type AuthGateway } from '../src/auth-gateway.js';
import type { Database } from '../src/database.js';

const pglite = new PGlite();
const database: Database = {
  query: (text, params) => pglite.query(text, params),
  transaction: work => pglite.transaction(tx => work({ query: (text, params) => tx.query(text, params) })),
};

// token === user id, so each test can act as any seeded user.
const deleted: string[] = [];
let inviteFailure: AuthGatewayError | null = null;
const invitesSent: string[] = [];
const auth: AuthGateway = {
  async verifyToken(token) {
    const { rows } = await pglite.query<{ id: string; email: string }>('select id, email from auth.users where id::text = $1', [token]);
    return rows[0] ?? null;
  },
  async inviteByEmail(email) {
    if (inviteFailure) throw inviteFailure;
    invitesSent.push(email);
    // Akun yang belum dikonfirmasi diundang ulang tanpa membuat akun baru (seperti Supabase).
    const { rows } = await pglite.query<{ id: string }>('insert into auth.users (id, email) values ($1, $2) on conflict (email) do update set email = excluded.email returning id', [randomUUID(), email]);
    return { id: rows[0].id, email };
  },
  async deleteUser(id) {
    deleted.push(id);
    await pglite.query('delete from auth.users where id = $1', [id]);
  },
};

const config = readConfig({ NODE_ENV: 'test', ADMIN_INVITE_REDIRECT_URL: 'http://localhost:5173/atur-password' });
let app: Awaited<ReturnType<typeof buildApp>>;
const owner = '00000000-0000-4000-8000-000000000001';
const admin = '00000000-0000-4000-8000-000000000002';
const outsider = '00000000-0000-4000-8000-000000000003';
const as = (id: string) => ({ authorization: `Bearer ${id}` });
// Invites are limited per IP per hour; give each request its own address unless a test checks the limit.
let address = 0;
const invite = () => ({ method: 'POST' as const, url: '/v1/admin/users', remoteAddress: `10.0.${Math.floor(++address / 250)}.${address % 250 + 1}` });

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
  deleted.length = 0;
  inviteFailure = null;
  await pglite.exec('delete from public.admin_users; delete from auth.users;');
  await pglite.query(`insert into auth.users (id, email, email_confirmed_at) values
    ($1, 'owner@lunika.test', now()), ($2, 'admin@lunika.test', now()), ($3, 'outsider@lunika.test', now())`, [owner, admin, outsider]);
  await pglite.query("insert into public.admin_users (user_id, role) values ($1, 'owner'), ($2, 'admin')", [owner, admin]);
});

test('me returns the role decided by the database', async () => {
  assert.deepEqual((await app.inject({ url: '/v1/admin/me', headers: as(owner) })).json(), { id: owner, email: 'owner@lunika.test', role: 'owner' });
  assert.equal((await app.inject({ url: '/v1/admin/me', headers: as(admin) })).json().role, 'admin');
  assert.equal((await app.inject({ url: '/v1/admin/me', headers: as(outsider) })).statusCode, 403);
});

test('any admin can list the team, non-admins cannot', async () => {
  const response = await app.inject({ url: '/v1/admin/users', headers: as(admin) });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json().users.map((user: { email: string; role: string; status: string }) => [user.email, user.role, user.status]),
    [['owner@lunika.test', 'owner', 'active'], ['admin@lunika.test', 'admin', 'active']]);
  assert.equal((await app.inject({ url: '/v1/admin/users', headers: as(outsider) })).statusCode, 403);
  assert.equal((await app.inject({ url: '/v1/admin/users' })).statusCode, 401);
});

test('regular admins cannot invite or revoke', async () => {
  const invited = await app.inject({ ...invite(), headers: as(admin), payload: { email: 'new@lunika.test' } });
  assert.equal(invited.statusCode, 403);
  assert.equal(invited.json().error.code, 'OWNER_ONLY');
  const revoke = await app.inject({ method: 'DELETE', url: `/v1/admin/users/${owner}`, headers: as(admin) });
  assert.equal(revoke.statusCode, 403);
  const { rows } = await pglite.query('select 1 from auth.users where email = $1', ['new@lunika.test']);
  assert.equal(rows.length, 0);
});

test('owner invites a new admin by email; role is never taken from the client', async () => {
  const response = await app.inject({ ...invite(), headers: as(owner), payload: { email: '  New@Lunika.test ' } });
  assert.equal(response.statusCode, 201);
  const body = response.json();
  assert.equal(body.emailSent, true);
  assert.equal(body.user.email, 'new@lunika.test');
  assert.equal(body.user.role, 'admin');
  assert.equal(body.user.status, 'invited');
  const { rows } = await pglite.query<{ invited_by: string }>('select invited_by from public.admin_users where user_id = $1', [body.user.id]);
  assert.equal(rows[0].invited_by, owner);

  const withRole = await app.inject({ ...invite(), headers: as(owner), payload: { email: 'x@lunika.test', role: 'owner' } });
  assert.equal(withRole.statusCode, 400);
});

test('duplicate and invalid emails are rejected', async () => {
  const duplicate = await app.inject({ ...invite(), headers: as(owner), payload: { email: 'ADMIN@lunika.test' } });
  assert.equal(duplicate.statusCode, 409);
  assert.equal(duplicate.json().error.code, 'ALREADY_ADMIN');
  for (const email of ['bukan-email', '', 'a'.repeat(250) + '@x.co']) {
    assert.equal((await app.inject({ ...invite(), headers: as(owner), payload: { email } })).statusCode, 400);
  }
});

test('an existing non-admin account gets access without a new email', async () => {
  const response = await app.inject({ ...invite(), headers: as(owner), payload: { email: 'outsider@lunika.test' } });
  assert.equal(response.statusCode, 201);
  assert.equal(response.json().emailSent, false);
  assert.equal(response.json().user.status, 'active');
});

test('a Supabase email rate limit is reported and leaves no admin row', async () => {
  inviteFailure = new AuthGatewayError('rate_limited');
  const response = await app.inject({ ...invite(), headers: as(owner), payload: { email: 'new@lunika.test' } });
  assert.equal(response.statusCode, 429);
  assert.equal(response.json().error.code, 'EMAIL_RATE_LIMITED');
  assert.equal((await pglite.query('select 1 from public.admin_users')).rows.length, 2);
});

test('owner revokes an admin; pending invites also remove the unused account', async () => {
  assert.equal((await app.inject({ method: 'DELETE', url: `/v1/admin/users/${admin}`, headers: as(owner) })).statusCode, 204);
  assert.equal((await app.inject({ url: '/v1/admin/me', headers: as(admin) })).statusCode, 403);
  assert.deepEqual(deleted, []);

  const invited = (await app.inject({ ...invite(), headers: as(owner), payload: { email: 'new@lunika.test' } })).json().user.id;
  assert.equal((await app.inject({ method: 'DELETE', url: `/v1/admin/users/${invited}`, headers: as(owner) })).statusCode, 204);
  assert.deepEqual(deleted, [invited]);
  const again = await app.inject({ ...invite(), headers: as(owner), payload: { email: 'new@lunika.test' } });
  assert.equal(again.json().emailSent, true, again.body);
});

test('owner cannot revoke themselves, and the last owner always remains', async () => {
  const self = await app.inject({ method: 'DELETE', url: `/v1/admin/users/${owner}`, headers: as(owner) });
  assert.equal(self.statusCode, 400);
  assert.equal(self.json().error.code, 'CANNOT_REVOKE_SELF');

  await pglite.query("update public.admin_users set role = 'owner' where user_id = $1", [admin]);
  assert.equal((await app.inject({ method: 'DELETE', url: `/v1/admin/users/${admin}`, headers: as(owner) })).statusCode, 204);
  const { rows } = await pglite.query<{ owners: number }>("select count(*)::int as owners from public.admin_users where role = 'owner'");
  assert.equal(rows[0].owners, 1);
  assert.equal((await app.inject({ method: 'DELETE', url: `/v1/admin/users/${randomUUID()}`, headers: as(owner) })).statusCode, 404);
  assert.equal((await app.inject({ method: 'DELETE', url: '/v1/admin/users/not-a-uuid', headers: as(owner) })).statusCode, 400);
});

test('a revoked owner cannot keep revoking inside a stale session', async () => {
  await pglite.query("update public.admin_users set role = 'admin' where user_id = $1", [owner]);
  assert.equal((await app.inject({ method: 'DELETE', url: `/v1/admin/users/${admin}`, headers: as(owner) })).statusCode, 403);
});

test('invites are rate limited per address', async () => {
  const statuses = [];
  for (let index = 0; index < 11; index++) {
    statuses.push((await app.inject({ method: 'POST', url: '/v1/admin/users', remoteAddress: '192.0.2.10', headers: as(owner), payload: { email: `limit${index}@lunika.test` } })).statusCode);
  }
  assert.deepEqual(statuses, [...Array(10).fill(201), 429]);
});

test('owner can resend the invite to a pending admin; active admins, unknown ids and regular admins cannot', async () => {
  const created = await app.inject({ ...invite(), headers: as(owner), payload: { email: 'pending@lunika.test' } });
  const { id } = created.json().user;
  invitesSent.length = 0;
  const resend = (userId: string, as_ = owner) => app.inject({ method: 'POST', url: `/v1/admin/users/${userId}/resend-invite`, headers: as(as_), remoteAddress: `10.1.${Math.floor(++address / 250)}.${address % 250 + 1}` });

  const ok = await resend(id);
  assert.equal(ok.statusCode, 200);
  assert.deepEqual(invitesSent, ['pending@lunika.test']);
  const list = (await app.inject({ method: 'GET', url: '/v1/admin/users', headers: as(owner) })).json().users;
  assert.equal(list.find((user: { email: string }) => user.email === 'pending@lunika.test').id, id, 'resending keeps the same admin row');

  assert.equal((await resend(id, admin)).statusCode, 403);
  const active = await resend(admin);
  assert.equal(active.statusCode, 409);
  assert.equal(active.json().error.code, 'NOT_INVITED');
  assert.equal((await resend(randomUUID())).statusCode, 404);
  assert.equal(invitesSent.length, 1, 'only the valid resend sent an email');

  inviteFailure = new AuthGatewayError('rate_limited');
  const limited = await resend(id);
  assert.equal(limited.statusCode, 429);
  inviteFailure = null;
});

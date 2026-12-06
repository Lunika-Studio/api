import { before, after, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { buildApp } from '../src/build-app.js';
import { readConfig } from '../src/config.js';
import type { AuthGateway } from '../src/auth-gateway.js';
import type { Database } from '../src/database.js';
import { StorageGatewayError, type StorageGateway } from '../src/storage-gateway.js';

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
// Storage tiruan: file dianggap terunggah bila path-nya ada di `files`.
const files = new Set<string>();
let storageFails = false;
const storage: StorageGateway = {
  async createUploadToken(path) { if (storageFails) throw new StorageGatewayError(); return `token-for-${path}`; },
  async exists(path) { if (storageFails) throw new StorageGatewayError(); return files.has(path); },
  async remove(paths) { if (storageFails) throw new StorageGatewayError(); for (const path of paths) files.delete(path); },
  async upload() {},
  async size(path) { return files.has(path) ? 1000 : null; },
  async createReadUrl(path) { return `https://example.test/${path}`; },
};

const config = readConfig({ NODE_ENV: 'test', SUPABASE_URL: 'https://example.supabase.co' });
let app: Awaited<ReturnType<typeof buildApp>>;
const admin = '00000000-0000-4000-8000-000000000002';
const outsider = '00000000-0000-4000-8000-000000000003';
const missing = '00000000-0000-4000-8000-0000000000ff';
const as = (id: string) => ({ authorization: `Bearer ${id}` });
let address = 0;
const nextIp = () => `10.4.${Math.floor(++address / 250)}.${address % 250 + 1}`;
const call = (method: 'POST' | 'PATCH' | 'PUT' | 'DELETE' | 'GET', url: string, payload?: object, who = admin) =>
  app.inject({ method, url, headers: as(who), payload, remoteAddress: nextIp() });
let productId = '';

/** Menjalankan alur dua langkah penuh: minta tempat, "unggah" file, lalu daftarkan. */
const addPhoto = async (alt = '', type = 'image/webp') => {
  const target = (await call('POST', `/v1/admin/products/${productId}/photos/upload-url`, { contentType: type })).json() as { path: string };
  files.add(target.path);
  return call('POST', `/v1/admin/products/${productId}/photos`, { path: target.path, alt });
};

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
  app = await buildApp(config, { logger: false, database, auth, storage });
});
after(async () => { await app.close(); await pglite.close(); });
beforeEach(async () => {
  files.clear();
  storageFails = false;
  await pglite.exec('truncate public.products, public.admin_users cascade; truncate auth.users cascade;');
  await pglite.query("insert into auth.users (id, email, email_confirmed_at) values ($1, 'admin@lunika.test', now()), ($2, 'outsider@lunika.test', now())", [admin, outsider]);
  await pglite.query("insert into public.admin_users (user_id, role) values ($1, 'admin')", [admin]);
  productId = (await pglite.query<{ id: string }>("insert into public.products (name, slug) values ('Clicker', 'clicker') returning id")).rows[0].id;
});

test('photo endpoints require a signed-in admin', async () => {
  const base = `/v1/admin/products/${productId}/photos`;
  for (const [method, url] of [['POST', `${base}/upload-url`], ['POST', base], ['PUT', `${base}/order`], ['PATCH', `${base}/${missing}`], ['DELETE', `${base}/${missing}`]] as const) {
    assert.equal((await app.inject({ method, url, payload: {} })).statusCode, 401, `${method} ${url}`);
    assert.equal((await call(method, url, {}, outsider)).statusCode, 403, `${method} ${url}`);
  }
});

test('upload URL is scoped to the product and limited to image types', async () => {
  const response = await call('POST', `/v1/admin/products/${productId}/photos/upload-url`, { contentType: 'image/png' });
  assert.equal(response.statusCode, 200);
  const { path, token } = response.json();
  assert.match(path, new RegExp(`^${productId}/[0-9a-f-]{36}\\.png$`));
  assert.equal(token, `token-for-${path}`);
  assert.equal((await call('POST', `/v1/admin/products/${productId}/photos/upload-url`, { contentType: 'image/gif' })).statusCode, 400);
  assert.equal((await call('POST', `/v1/admin/products/${productId}/photos/upload-url`, { contentType: 'application/x-msdownload' })).statusCode, 400);
  assert.equal((await call('POST', `/v1/admin/products/${missing}/photos/upload-url`, { contentType: 'image/png' })).statusCode, 404);
});

test('registering a photo needs the uploaded file and a path made for this product', async () => {
  const register = (path: string) => call('POST', `/v1/admin/products/${productId}/photos`, { path, alt: 'x' });
  const target = (await call('POST', `/v1/admin/products/${productId}/photos/upload-url`, { contentType: 'image/webp' })).json() as { path: string };
  const notUploaded = await register(target.path);
  assert.equal(notUploaded.statusCode, 400);
  assert.equal(notUploaded.json().error.code, 'FILE_NOT_UPLOADED');
  files.add(target.path);
  assert.equal((await register(target.path)).statusCode, 201);
  assert.equal((await register(target.path)).statusCode, 409, 'same file twice');
  for (const path of ['../x.webp', 'other/1.webp', `${missing}/00000000-0000-4000-8000-000000000000.webp`, `${productId}/not-a-uuid.webp`, `${productId}/00000000-0000-4000-8000-000000000000.gif`]) {
    assert.equal((await register(path)).statusCode, 400, path);
  }
});

test('photos are appended in order, appear in the product, and the public page', async () => {
  await pglite.query("update public.products set price = 1000, active = true where id = $1", [productId]);
  const first = (await addPhoto('pertama')).json();
  const second = (await addPhoto('kedua', 'image/png')).json();
  assert.equal(first.sortOrder, 1);
  assert.equal(second.sortOrder, 2);
  assert.match(first.url, /^https:\/\/example\.supabase\.co\/storage\/v1\/object\/public\/products\//);
  const product = (await call('GET', `/v1/admin/products/${productId}`)).json();
  assert.deepEqual(product.photos.map((p: { alt: string }) => p.alt), ['pertama', 'kedua']);
  const publicPhotos = (await app.inject({ url: '/v1/products/clicker' })).json().photos;
  assert.deepEqual(publicPhotos.map((p: { alt: string }) => p.alt), ['pertama', 'kedua']);
});

test('at most ten photos per product', async () => {
  for (let i = 0; i < 10; i += 1) assert.equal((await addPhoto(`foto ${i}`)).statusCode, 201);
  const blocked = await call('POST', `/v1/admin/products/${productId}/photos/upload-url`, { contentType: 'image/webp' });
  assert.equal(blocked.statusCode, 400);
  assert.equal(blocked.json().error.code, 'TOO_MANY_PHOTOS');
});

test('alt text can be edited, and unknown photos are 404', async () => {
  const photo = (await addPhoto('lama')).json();
  const edited = await call('PATCH', `/v1/admin/products/${productId}/photos/${photo.id}`, { alt: 'baru' });
  assert.equal(edited.statusCode, 200);
  assert.equal(edited.json().photos[0].alt, 'baru');
  assert.equal((await call('PATCH', `/v1/admin/products/${productId}/photos/${missing}`, { alt: 'x' })).statusCode, 404);
  assert.equal((await call('PATCH', `/v1/admin/products/${productId}/photos/${photo.id}`, {})).statusCode, 400);
});

test('reorder needs the complete current list', async () => {
  const a = (await addPhoto('a')).json();
  const b = (await addPhoto('b')).json();
  const c = (await addPhoto('c')).json();
  const url = `/v1/admin/products/${productId}/photos/order`;
  const reordered = await call('PUT', url, { photoIds: [c.id, a.id, b.id] });
  assert.equal(reordered.statusCode, 200);
  assert.deepEqual(reordered.json().photos.map((p: { alt: string }) => p.alt), ['c', 'a', 'b']);
  assert.equal((await call('PUT', url, { photoIds: [a.id, b.id] })).json().error.code, 'PHOTOS_CHANGED');
  assert.equal((await call('PUT', url, { photoIds: [a.id, a.id, b.id] })).statusCode, 409);
  assert.equal((await call('PUT', url, { photoIds: [a.id, b.id, missing] })).statusCode, 409);
  assert.equal((await call('PUT', url, { photoIds: [] })).statusCode, 400);
});

test("another product's photo cannot be touched through this product", async () => {
  const other = (await pglite.query<{ id: string }>("insert into public.products (name, slug) values ('Lain', 'lain') returning id")).rows[0].id;
  const photo = (await addPhoto('milik clicker')).json();
  assert.equal((await call('DELETE', `/v1/admin/products/${other}/photos/${photo.id}`)).statusCode, 404);
  assert.equal((await call('PATCH', `/v1/admin/products/${other}/photos/${photo.id}`, { alt: 'x' })).statusCode, 404);
  assert.equal((await pglite.query('select 1 from public.product_assets')).rows.length, 1);
});

test('deleting a photo removes the row and the stored file; deleting the product removes all files', async () => {
  const first = (await addPhoto('a')).json();
  await addPhoto('b');
  assert.equal(files.size, 2);
  assert.equal((await call('DELETE', `/v1/admin/products/${productId}/photos/${first.id}`)).statusCode, 204);
  assert.equal((await call('DELETE', `/v1/admin/products/${productId}/photos/${first.id}`)).statusCode, 404);
  assert.equal(files.size, 1);
  assert.equal((await call('DELETE', `/v1/admin/products/${productId}`)).statusCode, 204);
  assert.equal(files.size, 0);
});

test('a storage outage is reported without changing data, and does not block deleting rows', async () => {
  const photo = (await addPhoto('a')).json();
  storageFails = true;
  const upload = await call('POST', `/v1/admin/products/${productId}/photos/upload-url`, { contentType: 'image/webp' });
  assert.equal(upload.statusCode, 503);
  assert.equal(upload.json().error.code, 'STORAGE_UNAVAILABLE');
  assert.equal((await call('DELETE', `/v1/admin/products/${productId}/photos/${photo.id}`)).statusCode, 204);
  assert.equal((await pglite.query('select 1 from public.product_assets')).rows.length, 0);
});

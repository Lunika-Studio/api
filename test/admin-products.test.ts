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

const config = readConfig({ NODE_ENV: 'test', SUPABASE_URL: 'https://example.supabase.co' });
let app: Awaited<ReturnType<typeof buildApp>>;
const admin = '00000000-0000-4000-8000-000000000002';
const outsider = '00000000-0000-4000-8000-000000000003';
const missing = '00000000-0000-4000-8000-0000000000ff';
const as = (id: string) => ({ authorization: `Bearer ${id}` });
let address = 0;
const nextIp = () => `10.3.${Math.floor(++address / 250)}.${address % 250 + 1}`;
const create = (body: unknown, who = admin) => app.inject({ method: 'POST', url: '/v1/admin/products', headers: as(who), payload: body as object, remoteAddress: nextIp() });
const patch = (id: string, payload: object) => app.inject({ method: 'PATCH', url: `/v1/admin/products/${id}`, headers: as(admin), payload, remoteAddress: nextIp() });
const get = (id: string) => app.inject({ url: `/v1/admin/products/${id}`, headers: as(admin) });
const customization = { pricePerExtraCharacter: 5000 };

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
  await pglite.exec('truncate public.products, public.categories, public.admin_users cascade; truncate auth.users cascade;');
  await pglite.query("insert into auth.users (id, email, email_confirmed_at) values ($1, 'admin@lunika.test', now()), ($2, 'outsider@lunika.test', now())", [admin, outsider]);
  await pglite.query("insert into public.admin_users (user_id, role) values ($1, 'admin')", [admin]);
});

test('admin product endpoints require a signed-in admin', async () => {
  assert.equal((await app.inject({ url: '/v1/admin/products' })).statusCode, 401);
  assert.equal((await app.inject({ url: '/v1/admin/products', headers: as(outsider) })).statusCode, 403);
  assert.equal((await create({ name: 'Kaos' }, outsider)).statusCode, 403);
  assert.equal((await app.inject({ url: `/v1/admin/products/${missing}`, headers: as(outsider) })).statusCode, 403);
  assert.equal((await app.inject({ method: 'PATCH', url: `/v1/admin/products/${missing}`, headers: as(outsider), payload: { active: true } })).statusCode, 403);
  assert.equal((await app.inject({ method: 'DELETE', url: `/v1/admin/products/${missing}`, headers: as(outsider) })).statusCode, 403);
});

test('a bare name creates an inactive draft with a generated slug and defaults', async () => {
  const response = await create({ name: '  Clicker & Keychain  ' });
  assert.equal(response.statusCode, 201);
  const product = response.json();
  assert.equal(product.slug, 'clicker-keychain');
  assert.equal(product.name, 'Clicker & Keychain');
  assert.equal(product.active, false);
  assert.equal(product.price, null);
  assert.equal(product.productionDays, 3);
  assert.equal(product.trackStock, false);
  assert.equal(product.hasCustomization, false);
  assert.equal(product.customization, null);
  assert.deepEqual(product.photos, []);
  assert.equal((await app.inject({ url: '/v1/products/clicker-keychain' })).statusCode, 404, 'drafts are not public');
});

test('a full customizable product goes live with its customization config', async () => {
  const category = (await pglite.query<{ id: string }>("insert into public.categories (name, slug) values ('Gantungan', 'gantungan') returning id")).rows[0].id;
  const response = await create({
    name: 'Clicker Keychain', seoTitle: 'Gantungan Kunci Clicker Custom Nama', description: 'Deskripsi', categoryId: category,
    price: 20000, weightGram: 15, hasCustomization: true, customization, active: true,
  });
  assert.equal(response.statusCode, 201);
  const product = response.json();
  assert.equal(product.categoryName, 'Gantungan');
  assert.deepEqual(product.customization, customization);
  const publicProduct = (await app.inject({ url: '/v1/products/clicker-keychain' })).json();
  assert.equal(publicProduct.price, 20000);
  assert.deepEqual(publicProduct.customization, customization);
});

test('invalid input is rejected and nothing is stored', async () => {
  const bad = [
    {}, { name: '' }, { name: 'x'.repeat(151) }, { name: 'A', slug: 'Tidak Valid!' }, { name: 'A', price: 0 }, { name: 'A', price: 10.5 },
    { name: 'A', price: -1 }, { name: 'A', productionDays: 400 }, { name: 'A', weightGram: 0 }, { name: 'A', categoryId: 'bukan-uuid' },
    { name: 'A', customization: { pricePerExtraCharacter: 'gratis' } }, { name: 'A', extra: true },
  ];
  for (const body of bad) assert.equal((await create(body)).statusCode, 400, JSON.stringify(body));
  const { rows } = await pglite.query('select 1 from public.products');
  assert.equal(rows.length, 0);
});

test('business rules: name needs letters, customization needs config, live needs a price, category must exist', async () => {
  const noLetters = await create({ name: '!!!' });
  assert.equal(noLetters.statusCode, 400);
  assert.equal(noLetters.json().error.code, 'INVALID_NAME');
  assert.equal((await create({ name: 'A', hasCustomization: true })).json().error.code, 'CUSTOMIZATION_REQUIRED');
  assert.equal((await create({ name: 'B', active: true })).json().error.code, 'PRICE_REQUIRED');
  assert.equal((await create({ name: 'C', categoryId: missing })).json().error.code, 'CATEGORY_NOT_FOUND');
});

test('duplicate slug is a conflict', async () => {
  assert.equal((await create({ name: 'Kaos' })).statusCode, 201);
  const response = await create({ name: 'Kaos Lain', slug: 'kaos' });
  assert.equal(response.statusCode, 409);
  assert.equal(response.json().error.code, 'SLUG_TAKEN');
});

test('list is ordered by name and includes ordered photo URLs; get returns one or 404', async () => {
  const b = (await create({ name: 'Bolpen' })).json();
  await create({ name: 'Aksesoris' });
  await pglite.query("insert into public.product_assets (product_id, kind, storage_path, alt_text, sort_order) values ($1, 'image', 'b/2.webp', 'dua', 2), ($1, 'image', 'b/1 a.webp', 'satu', 1)", [b.id]);
  const { products } = (await app.inject({ url: '/v1/admin/products', headers: as(admin) })).json();
  assert.deepEqual(products.map((p: { name: string }) => p.name), ['Aksesoris', 'Bolpen']);
  assert.deepEqual(products[1].photos.map((p: { alt: string; url: string }) => [p.alt, p.url]), [
    ['satu', 'https://example.supabase.co/storage/v1/object/public/products/b/1%20a.webp'],
    ['dua', 'https://example.supabase.co/storage/v1/object/public/products/b/2.webp'],
  ]);
  assert.equal((await get(b.id)).json().name, 'Bolpen');
  assert.equal((await get(missing)).statusCode, 404);
  assert.equal((await get('bukan-uuid')).statusCode, 400);
});

test('update changes only the given fields, can clear nullable ones, and keeps the slug on rename', async () => {
  const product = (await create({ name: 'Kaos', price: 50000, weightGram: 200, active: true })).json();
  const renamed = await patch(product.id, { name: 'Kaos Premium' });
  assert.equal(renamed.statusCode, 200);
  assert.equal(renamed.json().name, 'Kaos Premium');
  assert.equal(renamed.json().slug, 'kaos');
  assert.equal(renamed.json().price, 50000);
  const cleared = await patch(product.id, { weightGram: null, featured: true });
  assert.equal(cleared.json().weightGram, null);
  assert.equal(cleared.json().featured, true);
  assert.equal((await patch(product.id, { slug: 'kaos-baru' })).json().slug, 'kaos-baru');
});

test('update enforces the same business rules and reports unknown products', async () => {
  const draft = (await create({ name: 'Draf' })).json();
  assert.equal((await patch(draft.id, { active: true })).json().error.code, 'PRICE_REQUIRED');
  assert.equal((await patch(draft.id, { hasCustomization: true })).json().error.code, 'CUSTOMIZATION_REQUIRED');
  assert.equal((await patch(draft.id, { categoryId: missing })).json().error.code, 'CATEGORY_NOT_FOUND');
  const live = (await create({ name: 'Live', price: 1000, active: true, hasCustomization: true, customization })).json();
  assert.equal((await patch(live.id, { customization: null })).json().error.code, 'CUSTOMIZATION_REQUIRED');
  assert.equal((await patch(live.id, { hasCustomization: false })).statusCode, 200);
  assert.equal((await patch(live.id, { price: null })).json().error.code, 'PRICE_REQUIRED');
  const other = (await create({ name: 'Lain' })).json();
  assert.equal((await patch(other.id, { slug: 'live' })).json().error.code, 'SLUG_TAKEN');
  assert.equal((await patch(draft.id, {})).statusCode, 400);
  assert.equal((await patch(draft.id, { foo: 1 })).statusCode, 400);
  assert.equal((await patch(missing, { featured: true })).statusCode, 404);
  assert.equal((await patch('bukan-uuid', { featured: true })).statusCode, 400);
});

test('delete removes the product with its variants and photos', async () => {
  const product = (await create({ name: 'Hapus' })).json();
  await pglite.query("insert into public.product_variants (product_id, sku) values ($1, 'hapus-1')", [product.id]);
  await pglite.query("insert into public.product_assets (product_id, kind, storage_path) values ($1, 'image', 'x/1.webp')", [product.id]);
  const del = (id: string) => app.inject({ method: 'DELETE', url: `/v1/admin/products/${id}`, headers: as(admin), remoteAddress: nextIp() });
  assert.equal((await del(product.id)).statusCode, 204);
  assert.equal((await del(product.id)).statusCode, 404);
  assert.equal((await pglite.query('select 1 from public.product_variants')).rows.length, 0);
  assert.equal((await pglite.query('select 1 from public.product_assets')).rows.length, 0);
});

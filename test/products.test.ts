import { before, after, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { buildApp } from '../src/build-app.js';
import { readConfig } from '../src/config.js';
import type { Database } from '../src/database.js';

const pglite = new PGlite();
const database: Database = {
  query: (text, params) => pglite.query(text, params),
  transaction: work => pglite.transaction(tx => work({ query: (text, params) => tx.query(text, params) })),
};
const config = readConfig({ NODE_ENV: 'test', SUPABASE_URL: 'https://example.supabase.co' });
let app: Awaited<ReturnType<typeof buildApp>>;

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
  app = await buildApp(config, { logger: false, database });
});
after(async () => { await app.close(); await pglite.close(); });
beforeEach(async () => { await pglite.exec('truncate public.products cascade'); });

const insertProduct = async (slug: string, fields: Record<string, unknown> = {}) => {
  const row = { name: slug, slug, price: 20000, active: true, ...fields };
  const keys = Object.keys(row);
  const { rows } = await pglite.query<{ id: string }>(
    `insert into public.products (${keys.join(',')}) values (${keys.map((_, i) => `$${i + 1}`).join(',')}) returning id`, Object.values(row));
  return rows[0].id;
};
const get = (slug: string) => app.inject({ url: `/v1/products/${slug}` });

test('unknown and inactive products are 404, bad slugs are 400', async () => {
  assert.equal((await get('tidak-ada')).statusCode, 404);
  await insertProduct('draft', { active: false });
  assert.equal((await get('draft')).statusCode, 404);
  assert.equal((await get('Bad Slug!')).statusCode, 400);
});

test('customizable product exposes price, customization, seo title, and ordered photos', async () => {
  const id = await insertProduct('clicker', {
    seo_title: 'Gantungan Kunci Clicker Custom Nama', has_customization: true,
    customization: JSON.stringify({ pricePerExtraCharacter: 5000 }),
  });
  await pglite.query("insert into public.product_assets (product_id, kind, storage_path, alt_text, sort_order) values ($1, 'image', 'clicker/b.webp', 'kedua', 2), ($1, 'image', 'clicker/a b.webp', 'pertama', 1)", [id]);
  const response = await get('clicker');
  assert.equal(response.statusCode, 200);
  const body = response.json();
  assert.equal(body.price, 20000);
  assert.equal(body.seoTitle, 'Gantungan Kunci Clicker Custom Nama');
  assert.equal(body.hasCustomization, true);
  assert.deepEqual(body.customization, { pricePerExtraCharacter: 5000 });
  assert.equal(body.availability, 'made_to_order');
  assert.deepEqual(body.photos, [
    { src: 'https://example.supabase.co/storage/v1/object/public/products/clicker/a%20b.webp', alt: 'pertama' },
    { src: 'https://example.supabase.co/storage/v1/object/public/products/clicker/b.webp', alt: 'kedua' },
  ]);
});

test('invalid customization config falls back to the plain photo view', async () => {
  await insertProduct('rusak', { has_customization: true, customization: JSON.stringify({ pricePerExtraCharacter: 'gratis' }) });
  const body = (await get('rusak')).json();
  assert.equal(body.hasCustomization, false);
  assert.equal(body.customization, null);
});

test('stock flag decides availability', async () => {
  const id = await insertProduct('stok', { track_stock: true });
  assert.equal((await get('stok')).json().availability, 'sold_out');
  await pglite.query("insert into public.product_variants (product_id, sku, stock) values ($1, 'stok-1', 3)", [id]);
  assert.equal((await get('stok')).json().availability, 'in_stock');
  await pglite.query('update public.products set track_stock = false where id = $1', [id]);
  await pglite.query('update public.product_variants set stock = 0');
  assert.equal((await get('stok')).json().availability, 'made_to_order');
});

test('catalog uses the product price and lists products without variants', async () => {
  await insertProduct('katalog', { price: 25000 });
  const body = (await app.inject({ url: '/v1/catalog' })).json();
  assert.equal(body.products.length, 1);
  assert.equal(body.products[0].priceFrom, 25000);
  assert.equal(body.products[0].availability, 'made_to_order');
});

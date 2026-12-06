import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

const db = new PGlite();
before(async () => {
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users (id uuid primary key);
    create schema storage;
    create table storage.buckets (id text primary key, name text not null, public boolean not null, file_size_limit bigint, allowed_mime_types text[]);
  `);
  await db.exec(await readFile(new URL('../supabase/migrations/202612050001_initial.sql', import.meta.url), 'utf8'));
  await db.query("insert into auth.users (id) values ('00000000-0000-4000-8000-000000000001'), ('00000000-0000-4000-8000-000000000002')");
  await db.query("insert into public.admin_users (user_id) values ('00000000-0000-4000-8000-000000000001')");
  await db.exec(await readFile(new URL('../supabase/migrations/202612050002_admin_roles.sql', import.meta.url), 'utf8'));
  await db.exec(await readFile(new URL('../supabase/migrations/202612060001_product_fields.sql', import.meta.url), 'utf8'));
  await db.exec(await readFile(new URL('../supabase/migrations/202612060002_filaments.sql', import.meta.url), 'utf8'));
  await db.exec(await readFile(new URL('../supabase/migrations/202612060003_shipping_cache.sql', import.meta.url), 'utf8'));
  await db.exec(await readFile(new URL('../supabase/migrations/202612060004_shipping_couriers.sql', import.meta.url), 'utf8'));
});
after(async () => { await db.close(); });

test('business tables deny browser roles and all have RLS enabled', async () => {
  const { rows } = await db.query<{ tablename: string; rowsecurity: boolean }>("select tablename, rowsecurity from pg_tables where schemaname = 'public'");
  assert.equal(rows.length, 13);
  assert.ok(rows.every(row => row.rowsecurity));
  for (const role of ['anon', 'authenticated']) {
    const permissions = await db.query<{ readable: boolean; writable: boolean }>(`
      select has_table_privilege($1, 'public.' || tablename, 'SELECT') as readable,
      has_table_privilege($1, 'public.' || tablename, 'INSERT') as writable
      from pg_tables where schemaname = 'public'
    `, [role]);
    assert.ok(permissions.rows.every(row => !row.readable && !row.writable));
  }
});

test('receipt bucket is private and restricts size and MIME types', async () => {
  const { rows } = await db.query<{ public: boolean; file_size_limit: number; allowed_mime_types: string[] }>("select * from storage.buckets where id = 'payment-proofs'");
  assert.equal(rows[0].public, false);
  assert.equal(Number(rows[0].file_size_limit), 3 * 1024 * 1024);
  assert.deepEqual(rows[0].allowed_mime_types.sort(), ['image/jpeg', 'image/png', 'image/webp']);
});

test('product constraints reject negative stock, bad prices, and active products without price', async () => {
  const result = await db.query<{ id: string }>("insert into public.products (name, slug) values ('Test fixture', 'test-fixture') returning id");
  const productId = result.rows[0].id;
  await assert.rejects(db.query("insert into public.product_variants (product_id, sku, stock) values ($1, 'test-negative', -1)", [productId]), /check constraint/);
  await assert.rejects(db.query('update public.products set price = $2 where id = $1', [productId, '35000.50']), /invalid input syntax/);
  await assert.rejects(db.query('update public.products set price = 0 where id = $1', [productId]), /check constraint/);
  await assert.rejects(db.query('update public.products set active = true where id = $1', [productId]), /check constraint/);
});

test('orders require shipping before payment and payment before production', async () => {
  const { rows } = await db.query<{ id: string }>(`
    insert into public.orders (order_number, token_hash, idempotency_key, customer_name, whatsapp, shipping_address, subtotal)
    values ('TEST-001', repeat('a', 64), gen_random_uuid(), 'Test customer', '081234567890', 'Test shipping address fixture', 35000) returning id
  `);
  const id = rows[0].id;
  await assert.rejects(db.query("update public.orders set status = 'awaiting_payment' where id = $1", [id]), /check constraint/);
  await db.query("update public.orders set shipping_cost = 10000, status = 'awaiting_payment' where id = $1", [id]);
  const total = await db.query<{ total: number }>('select total from public.orders where id = $1', [id]);
  assert.equal(Number(total.rows[0].total), 45000);
  await assert.rejects(db.query("update public.orders set status = 'in_production' where id = $1", [id]), /check constraint/);
  await db.query("update public.orders set status = 'paid', paid_at = now() where id = $1", [id]);
  await assert.rejects(db.query("update public.orders set status = 'shipped' where id = $1", [id]), /check constraint/);
});

test('order line snapshots survive catalog deletion', async () => {
  const { rows: products } = await db.query<{ id: string }>("insert into public.products (name, slug) values ('Snapshot fixture', 'snapshot-fixture') returning id");
  const { rows: variants } = await db.query<{ id: string }>("insert into public.product_variants (product_id, sku) values ($1, 'snapshot-sku') returning id", [products[0].id]);
  const { rows: orders } = await db.query<{ id: string }>("select id from public.orders where order_number = 'TEST-001'");
  await db.query(`insert into public.order_items (order_id, variant_id, product_name, sku, variant_label, unit_price, quantity, reserved_stock)
    values ($1, $2, 'Original fixture name', 'snapshot-sku', 'Cream', 35000, 2, true)`, [orders[0].id, variants[0].id]);
  await db.query('delete from public.products where id = $1', [products[0].id]);
  const { rows } = await db.query<{ variant_id: string | null; product_name: string; line_total: number }>('select variant_id, product_name, line_total from public.order_items');
  assert.equal(rows[0].variant_id, null);
  assert.equal(rows[0].product_name, 'Original fixture name');
  assert.equal(Number(rows[0].line_total), 70000);
});

test('public product assets refuse original manufacturing files', async () => {
  const { rows } = await db.query<{ id: string }>("select id from public.products where slug = 'test-fixture'");
  await assert.rejects(db.query("insert into public.product_assets (product_id, kind, storage_path) values ($1, 'model', 'private-design.stl')", [rows[0].id]), /check constraint/);
});

test('admins added before roles existed become owners; new admins default to admin', async () => {
  await db.query("insert into public.admin_users (user_id) values ('00000000-0000-4000-8000-000000000002')");
  const { rows } = await db.query<{ user_id: string; role: string }>('select user_id, role from public.admin_users order by user_id');
  assert.deepEqual(rows.map(row => row.role), ['owner', 'admin']);
  await assert.rejects(db.query("update public.admin_users set role = 'superadmin'"), /check constraint/);
});

test('migration seeds the original eleven PLA filaments, all active and valid hex', async () => {
  const { rows } = await db.query<{ n: number; pla: number; active: number }>("select count(*)::int as n, count(*) filter (where material = 'PLA')::int as pla, count(*) filter (where active)::int as active from public.filaments");
  assert.deepEqual(rows[0], { n: 11, pla: 11, active: 11 });
  await assert.rejects(db.query("insert into public.filaments (name, color_hex, material) values ('Salah', 'merah', 'PLA')"), /check constraint/);
});

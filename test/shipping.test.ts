import { before, after, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { buildApp } from '../src/build-app.js';
import { readConfig } from '../src/config.js';
import type { ShippingDestination, ShippingRate } from '../src/contracts/index.js';
import type { Database } from '../src/database.js';
import { consume, createClientKey } from '../src/abuse.js';
import { komerceShippingGateway, ShippingGatewayError, type ShippingGateway } from '../src/shipping-gateway.js';

const pglite = new PGlite();
const database: Database = {
  query: (text, params) => pglite.query(text, params),
  transaction: work => pglite.transaction(tx => work({ query: (text, params) => tx.query(text, params) })),
};

const destination: ShippingDestination = { id: 501, label: 'JATIASIH, BEKASI, JAWA BARAT, 17423', province: 'JAWA BARAT', city: 'BEKASI', district: 'JATIASIH', subdistrict: 'JATIASIH', zipCode: '17423' };
const rate = (courierCode: string, service: string, price: number, etd = '2-3 day'): ShippingRate => ({ courierCode, courierName: courierCode.toUpperCase(), service, description: 'Reguler', price, etd });

// Gateway tiruan: menghitung panggilan dan bisa dibuat gagal atau lambat.
const calls = { search: 0, calculate: 0, lastWeight: 0, lastCouriers: '' };
let failure: ShippingGatewayError | null = null;
let delayMs = 0;
let rates: ShippingRate[] = [];
const gateway: ShippingGateway = {
  async searchDestinations() {
    calls.search += 1;
    if (failure) throw failure;
    return [destination];
  },
  async calculate({ weightGram, couriers }) {
    calls.calculate += 1;
    calls.lastWeight = weightGram;
    calls.lastCouriers = couriers;
    if (delayMs) await new Promise(resolve => setTimeout(resolve, delayMs));
    if (failure) throw failure;
    return rates;
  },
};

const config = readConfig({ NODE_ENV: 'test', SHIPPING_ORIGIN_ID: '17', SHIPPING_CACHE_HOURS: '24' });
let app: Awaited<ReturnType<typeof buildApp>>;
let address = 0;
const nextIp = () => `10.5.${Math.floor(++address / 250)}.${address % 250 + 1}`;
const search = (term: string) => app.inject({ url: `/v1/shipping/destinations?search=${encodeURIComponent(term)}`, remoteAddress: nextIp() });
const quote = (body: unknown) => app.inject({ method: 'POST', url: '/v1/shipping/rates', payload: body as object, remoteAddress: nextIp() });
const cart = (quantity = 1, slug = 'clicker') => ({ destinationId: 501, items: [{ slug, quantity }] });

before(async () => {
  await pglite.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth;
    create table auth.users (id uuid primary key, email text unique, email_confirmed_at timestamptz, last_sign_in_at timestamptz);
    create schema storage;
    create table storage.buckets (id text primary key, name text not null, public boolean not null, file_size_limit bigint, allowed_mime_types text[]);
  `);
  for (const name of ['202612050001_initial.sql', '202612050002_admin_roles.sql', '202612060001_product_fields.sql', '202612060002_filaments.sql', '202612060003_shipping_cache.sql', '202612060004_shipping_couriers.sql', '202612060006_order_email.sql', '202612060007_abuse_limits.sql']) {
    await pglite.exec(await readFile(new URL(`../supabase/migrations/${name}`, import.meta.url), 'utf8'));
  }
  app = await buildApp(config, { logger: false, database, shipping: gateway });
});
after(async () => { await app.close(); await pglite.close(); });
beforeEach(async () => {
  await pglite.exec('truncate public.shipping_cache; truncate public.rate_limits; truncate public.products cascade;');
  await pglite.query("insert into public.products (name, slug, price, active, weight_gram) values ('Clicker', 'clicker', 20000, true, 150), ('Berat Kosong', 'tanpa-berat', 5000, true, null), ('Draf', 'draf', 5000, false, 100)");
  await pglite.exec("update public.shipping_couriers set active = code in ('jne', 'jnt')");
  Object.assign(calls, { search: 0, calculate: 0, lastWeight: 0, lastCouriers: '' });
  failure = null;
  delayMs = 0;
  rates = [rate('jne', 'REG', 15000), rate('jnt', 'EZ', 9000), rate('jne', 'YES', 30000, '1-1 day')];
});
const age = (hours: number) => pglite.query(`update public.shipping_cache set fetched_at = now() - interval '${hours} hours'`);

test('destination search validates input and is cached after the first lookup', async () => {
  assert.equal((await search('ab')).statusCode, 400);
  assert.equal((await search('jat')).statusCode, 400, 'minimum four letters protects the daily hit quota');
  const first = await search('Jatiasih');
  assert.equal(first.statusCode, 200);
  assert.deepEqual(first.json().destinations, [destination]);
  assert.equal((await search('  jatiasih ')).statusCode, 200);
  assert.equal(calls.search, 1, 'second search comes from the cache, case and spacing do not matter');
});

test('destination search that finds nothing is not cached', async () => {
  const empty: ShippingGateway = { ...gateway, async searchDestinations() { calls.search += 1; return []; } };
  const quiet = await buildApp(config, { logger: false, database, shipping: empty });
  try {
    const first = await quiet.inject({ url: '/v1/shipping/destinations?search=zzzz', remoteAddress: nextIp() });
    assert.deepEqual(first.json(), { destinations: [] });
    await quiet.inject({ url: '/v1/shipping/destinations?search=zzzz', remoteAddress: nextIp() });
    assert.equal(calls.search, 2);
  } finally { await quiet.close(); }
});

test('rates are sorted by price and use the couriers enabled in the database', async () => {
  const response = await quote(cart());
  assert.equal(response.statusCode, 200);
  const body = response.json();
  assert.deepEqual(body.rates.map((r: ShippingRate) => [r.courierCode, r.service, r.price]), [['jnt', 'EZ', 9000], ['jne', 'REG', 15000], ['jne', 'YES', 30000]]);
  assert.equal(body.stale, false);
  assert.equal(calls.lastCouriers, 'jne:jnt');
});

test('enabling or disabling a courier takes effect at once and uses its own cache entry', async () => {
  await quote(cart());
  assert.equal(calls.lastCouriers, 'jne:jnt');
  await pglite.exec("update public.shipping_couriers set active = true where code = 'lion'");
  await quote(cart());
  assert.equal(calls.lastCouriers, 'jne:jnt:lion');
  assert.equal(calls.calculate, 2, 'a different courier set is a different cache key');
  await quote(cart());
  assert.equal(calls.calculate, 2, 'the new set is cached too');
});

test('no enabled courier answers 503 without calling the provider', async () => {
  await pglite.exec('update public.shipping_couriers set active = false');
  const response = await quote(cart());
  assert.equal(response.statusCode, 503);
  assert.equal(response.json().error.code, 'NO_COURIER_ENABLED');
  assert.equal(calls.calculate, 0);
});

test('weight is computed on the server and rounded up to whole kilograms', async () => {
  await quote(cart(3)); // 450 g -> 1 kg
  assert.equal(calls.lastWeight, 1000);
  assert.equal((await quote(cart(7))).json().weightGram, 2000); // 1050 g -> 2 kg
  assert.equal(calls.lastWeight, 2000);
});

test('carts in the same weight class share one cached lookup', async () => {
  await quote(cart(1));
  await quote(cart(5)); // 750 g, still 1 kg
  assert.equal(calls.calculate, 1);
  await quote(cart(7)); // 2 kg is a different class
  assert.equal(calls.calculate, 2);
});

test('an expired cache entry is refreshed and stored again', async () => {
  await quote(cart());
  await age(25);
  rates = [rate('jnt', 'EZ', 11000)];
  const response = await quote(cart());
  assert.equal(calls.calculate, 2);
  assert.deepEqual(response.json().rates.map((r: ShippingRate) => r.price), [11000]);
  assert.equal(response.json().stale, false);
  await quote(cart());
  assert.equal(calls.calculate, 2, 'refreshed entry is fresh again');
});

test('a provider failure serves the old rates marked stale, or 503 when there is nothing cached', async () => {
  failure = new ShippingGatewayError('rate_limited');
  const none = await quote(cart());
  assert.equal(none.statusCode, 503);
  assert.equal(none.json().error.code, 'SHIPPING_UNAVAILABLE');
  failure = null;
  await quote(cart());
  await age(48);
  failure = new ShippingGatewayError('failed');
  const stale = await quote(cart());
  assert.equal(stale.statusCode, 200);
  assert.equal(stale.json().stale, true);
  assert.equal(stale.json().rates.length, 3);
});

test('simultaneous lookups for the same key make a single provider call', async () => {
  delayMs = 60;
  const responses = await Promise.all([quote(cart()), quote(cart()), quote(cart())]);
  assert.deepEqual(responses.map(r => r.statusCode), [200, 200, 200]);
  assert.equal(calls.calculate, 1);
});

test('an empty provider answer is returned but not cached', async () => {
  rates = [];
  assert.deepEqual((await quote(cart())).json().rates, []);
  await quote(cart());
  assert.equal(calls.calculate, 2);
});

test('products without weight, unknown or inactive products, and bad bodies are refused', async () => {
  const noWeight = await quote(cart(1, 'tanpa-berat'));
  assert.equal(noWeight.statusCode, 422);
  assert.equal(noWeight.json().error.code, 'WEIGHT_MISSING');
  assert.match(noWeight.json().error.message, /Berat Kosong/);
  assert.equal((await quote(cart(1, 'tidak-ada'))).json().error.code, 'PRODUCT_NOT_FOUND');
  assert.equal((await quote(cart(1, 'draf'))).json().error.code, 'PRODUCT_NOT_FOUND');
  for (const body of [{}, { destinationId: 0, items: [{ slug: 'clicker', quantity: 1 }] }, { destinationId: 501, items: [] }, { destinationId: 501, items: [{ slug: 'clicker', quantity: 0 }] },
    { destinationId: 501, items: [{ slug: 'clicker', quantity: 1, price: 1 }] }, { destinationId: 501, items: [{ slug: 'clicker', quantity: 1 }], weight: 1 }]) {
    assert.equal((await quote(body)).statusCode, 400, JSON.stringify(body));
  }
  assert.equal(calls.calculate, 0, 'refused requests never reach the provider');
});

test('shipping is unavailable (503) without a gateway or an origin', async () => {
  const noGateway = await buildApp(config, { logger: false, database });
  const noOrigin = await buildApp(readConfig({ NODE_ENV: 'test' }), { logger: false, database, shipping: gateway });
  try {
    assert.equal((await noGateway.inject({ url: '/v1/shipping/destinations?search=bekasi', remoteAddress: nextIp() })).statusCode, 503);
    assert.equal((await noGateway.inject({ method: 'POST', url: '/v1/shipping/rates', payload: cart(), remoteAddress: nextIp() })).statusCode, 503);
    assert.equal((await noOrigin.inject({ method: 'POST', url: '/v1/shipping/rates', payload: cart(), remoteAddress: nextIp() })).statusCode, 503);
  } finally { await noGateway.close(); await noOrigin.close(); }
});

// --- Gateway RajaOngkir/Komerce dengan fetch tiruan ---

const jsonResponse = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

test('komerce gateway sends the key header and parses destinations, skipping malformed rows', async () => {
  let seen: { url: string; key: string | null } | null = null;
  const fakeFetch = (async (url: string, init: RequestInit) => {
    seen = { url, key: new Headers(init.headers).get('key') };
    return jsonResponse(200, { meta: { code: 200 }, data: [
      { id: '501', label: 'JATIASIH', province_name: 'JAWA BARAT', city_name: 'BEKASI', district_name: 'JATIASIH', subdistrict_name: 'JATIASIH', zip_code: 17423 },
      { id: 'bukan-angka', label: 'RUSAK' }, { label: 'tanpa id' },
    ] });
  }) as unknown as typeof fetch;
  const result = await komerceShippingGateway('rahasia', fakeFetch).searchDestinations('jatiasih');
  assert.deepEqual(result, [{ id: 501, label: 'JATIASIH', province: 'JAWA BARAT', city: 'BEKASI', district: 'JATIASIH', subdistrict: 'JATIASIH', zipCode: '17423' }]);
  assert.match(seen!.url, /destination\/domestic-destination\?search=jatiasih/);
  assert.equal(seen!.key, 'rahasia');
});

test('komerce gateway posts a form-encoded cost request and maps the rates', async () => {
  let sent = { method: '', body: '', type: '' };
  const fakeFetch = (async (_url: string, init: RequestInit) => {
    sent = { method: String(init.method), body: String(init.body), type: new Headers(init.headers).get('content-type') ?? '' };
    return jsonResponse(200, { meta: { code: 200 }, data: [
      { name: 'JNE', code: 'jne', service: 'REG', description: 'Layanan Reguler', cost: 9000, etd: '1-2 day' },
      { name: 'JNT', code: 'jnt', service: 'EZ', description: 'Reguler', cost: 'bukan angka', etd: '2-3 day' },
    ] });
  }) as unknown as typeof fetch;
  const result = await komerceShippingGateway('k', fakeFetch).calculate({ originId: 17, destinationId: 501, weightGram: 1000, couriers: 'jne:jnt' });
  assert.deepEqual(result, [{ courierCode: 'jne', courierName: 'JNE', service: 'REG', description: 'Layanan Reguler', price: 9000, etd: '1-2 day' }]);
  assert.equal(sent.method, 'POST');
  assert.match(sent.type, /application\/x-www-form-urlencoded/);
  assert.equal(new URLSearchParams(sent.body).get('weight'), '1000');
  assert.equal(new URLSearchParams(sent.body).get('courier'), 'jne:jnt');
  assert.equal(new URLSearchParams(sent.body).get('origin'), '17');
});

test('komerce gateway maps provider statuses: not found is empty, 429 is rate limited, anything else fails', async () => {
  const reply = (status: number, body: unknown = { data: null }) => komerceShippingGateway('k', (async () => jsonResponse(status, body)) as unknown as typeof fetch);
  assert.deepEqual(await reply(404).searchDestinations('xx'), []);
  assert.deepEqual(await reply(400).calculate({ originId: 1, destinationId: 2, weightGram: 1000, couriers: 'jne' }), []);
  await assert.rejects(reply(429).searchDestinations('xx'), (error: unknown) => error instanceof ShippingGatewayError && error.reason === 'rate_limited');
  await assert.rejects(reply(500).searchDestinations('xx'), (error: unknown) => error instanceof ShippingGatewayError && error.reason === 'failed');
  await assert.rejects(reply(422).calculate({ originId: 1, destinationId: 2, weightGram: 1000, couriers: 'salah' }), (error: unknown) => error instanceof ShippingGatewayError && error.reason === 'failed');
  await assert.rejects(reply(200, 'bukan json').searchDestinations('xx'), ShippingGatewayError);
  const offline = komerceShippingGateway('k', (async () => { throw new Error('jaringan putus'); }) as unknown as typeof fetch);
  await assert.rejects(offline.searchDestinations('xx'), (error: unknown) => error instanceof ShippingGatewayError && error.reason === 'failed');
});

test('komerce gateway drops cargo, trucking and document services that do not fit small parcels', async () => {
  const row = (code: string, service: string, description: string, cost: number) => ({ name: code.toUpperCase(), code, service, description, cost, etd: '2 day' });
  const fakeFetch = (async () => jsonResponse(200, { meta: { code: 200 }, data: [
    row('jne', 'REG', 'Layanan Reguler', 10000), row('jne', 'JTR', 'JNE Trucking', 40000), row('jne', 'JTR>130', 'JNE Trucking', 450000),
    row('anteraja', 'REG', 'Anteraja Regular', 9000), row('anteraja', 'BIG', 'Anteraja Cargo', 51200), row('anteraja', 'MIC', 'Anteraja Mini Cargo', 35000), row('anteraja', 'DOK', 'Anteraja Document', 8260),
    row('lion', 'REGPACK', 'Regular Service', 9630), row('lion', 'BIGPACK', 'Big Package Service', 30000),
    row('sicepat', 'BEST', 'Kilat', 14000), row('sicepat', 'GOKIL', 'Kargo', 18300), row('sicepat', 'HALU', 'Ekonomis', 8500),
  ] })) as unknown as typeof fetch;
  const result = await komerceShippingGateway('k', fakeFetch).calculate({ originId: 1, destinationId: 2, weightGram: 1000, couriers: 'jne:anteraja:lion:sicepat' });
  assert.deepEqual(result.map(r => `${r.courierCode} ${r.service}`), ['jne REG', 'anteraja REG', 'lion REGPACK', 'sicepat BEST', 'sicepat HALU']);
});

test('the daily provider budget stops new lookups but cached and stale answers keep working', async () => {
  assert.equal((await search('jatiasih')).statusCode, 200);
  assert.equal(calls.search, 1);
  const searchCap = Math.floor(config.PROVIDER_DAILY_BUDGET / 2);
  for (let i = 0; i < searchCap; i += 1) await consume(database, 'provider-hits:search', searchCap, 86400, 7 * 3600);
  const fresh = await search('jatiasih');
  assert.equal(fresh.statusCode, 200);
  const blocked = await search('kata baru');
  assert.equal(blocked.statusCode, 503);
  assert.equal(blocked.json().error.code, 'SHIPPING_BUDGET');
  assert.equal(calls.search, 1, 'the provider was not called once the budget ran out');
  await pglite.query("update public.shipping_cache set fetched_at = now() - interval '31 days'");
  assert.equal((await search('jatiasih')).statusCode, 200, 'expired cache is served instead of spending the budget');
  assert.equal(calls.search, 1);
});
test('one client cannot search endlessly: 40 database-backed lookups per ten minutes', async () => {
  const client = createClientKey()({ ip: '10.99.0.2', headers: {} } as unknown as import('fastify').FastifyRequest);
  for (let i = 0; i < 40; i += 1) await consume(database, `search:${client}`, 40, 600);
  const blocked = await app.inject({ url: '/v1/shipping/destinations?search=jatiasih', remoteAddress: '10.99.0.2' });
  assert.equal(blocked.statusCode, 429);
  assert.equal(blocked.json().error.code, 'RATE_LIMITED');
  assert.equal((await app.inject({ url: '/v1/shipping/destinations?search=jatiasih', remoteAddress: '10.99.0.3' })).statusCode, 200, 'another client is unaffected');
});

test('exhausting the search budget does not stop checkout rates, which have their own reserve', async () => {
  const searchCap = Math.floor(config.PROVIDER_DAILY_BUDGET / 2);
  for (let i = 0; i < searchCap + 5; i += 1) await consume(database, 'provider-hits:search', searchCap, 86400, 7 * 3600);
  assert.equal((await search('kata baru')).json().error.code, 'SHIPPING_BUDGET');
  const rates = await quote(cart());
  assert.equal(rates.statusCode, 200, rates.body);
  assert.equal(calls.calculate, 1, 'the provider is still called for rates');
  const ratesCap = config.PROVIDER_DAILY_BUDGET - searchCap;
  for (let i = 0; i < ratesCap; i += 1) await consume(database, 'provider-hits:rates', ratesCap, 86400, 7 * 3600);
  await age(30);
  const stale = await quote(cart());
  assert.equal(stale.statusCode, 200);
  assert.equal(stale.json().stale, true, 'once the rate reserve is spent, old rates are served marked stale');
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildApp } from '../src/build-app.js';
import { readConfig } from '../src/config.js';
import { checkoutSchema } from '../src/contracts/index.js';

test('development boots without secrets; readiness and catalog fail closed', async () => {
  const app = await buildApp(readConfig({ NODE_ENV: 'test' }), { logger: false });
  try {
    const health = await app.inject('/health');
    assert.equal(health.statusCode, 200);
    assert.equal(health.json().status, 'ok');
    assert.equal((await app.inject('/ready')).statusCode, 503);
    const catalog = await app.inject('/v1/catalog');
    assert.equal(catalog.statusCode, 503);
    assert.equal(catalog.json().error.code, 'STORE_UNAVAILABLE');
    assert.equal(catalog.headers['cache-control'], 'no-store');
  } finally { await app.close(); }
});

test('admin requires bearer auth before accessing database', async () => {
  const app = await buildApp(readConfig({ NODE_ENV: 'test' }), { logger: false });
  try {
    for (const authorization of [undefined, 'Basic abc', 'Bearer ']) {
      const response = await app.inject({ url: '/v1/admin/me', headers: authorization ? { authorization } : {} });
      assert.equal(response.statusCode, 401);
      assert.equal(response.json().error.code, 'UNAUTHORIZED');
    }
    const response = await app.inject({ url: '/v1/admin/me', headers: { authorization: 'Bearer test-token' } });
    assert.equal(response.statusCode, 503);
  } finally { await app.close(); }
});

test('invalid catalog filters are rejected rather than passed to SQL', async () => {
  const app = await buildApp(readConfig({ NODE_ENV: 'test' }), { logger: false });
  try {
    for (const url of ['/v1/catalog?page=-1', '/v1/catalog?category=not-a-uuid', `/v1/catalog?search=${'a'.repeat(101)}`]) {
      const response = await app.inject(url);
      assert.equal(response.statusCode, 400);
      assert.equal(response.json().error.code, 'INVALID_INPUT');
    }
  } finally { await app.close(); }
});

test('CORS does not allow an untrusted browser origin', async () => {
  const app = await buildApp(readConfig({ NODE_ENV: 'test' }), { logger: false });
  try {
    const denied = await app.inject({ url: '/health', headers: { origin: 'https://untrusted.example' } });
    assert.equal(denied.headers['access-control-allow-origin'], undefined);
    const allowed = await app.inject({ url: '/health', headers: { origin: 'http://localhost:3000' } });
    assert.equal(allowed.headers['access-control-allow-origin'], 'http://localhost:3000');
  } finally { await app.close(); }
});

test('CORS preflight allows the write methods the dashboard uses, only for trusted origins', async () => {
  const app = await buildApp(readConfig({ NODE_ENV: 'test' }), { logger: false });
  try {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const allowed = await app.inject({ method: 'OPTIONS', url: '/v1/admin/products/x', headers: { origin: 'http://localhost:5173', 'access-control-request-method': method, 'access-control-request-headers': 'authorization,content-type' } });
      assert.equal(allowed.statusCode, 204, method);
      assert.equal(allowed.headers['access-control-allow-origin'], 'http://localhost:5173', method);
      assert.match(String(allowed.headers['access-control-allow-methods']), new RegExp(method), method);
    }
    const denied = await app.inject({ method: 'OPTIONS', url: '/v1/admin/products/x', headers: { origin: 'https://untrusted.example', 'access-control-request-method': 'DELETE' } });
    assert.equal(denied.headers['access-control-allow-origin'], undefined);
  } finally { await app.close(); }
});

test('production refuses missing service credentials without exposing values', () => {
  assert.throws(() => readConfig({ NODE_ENV: 'production' }), /Production requires/);
  assert.throws(() => readConfig({ PORT: 'not-a-number' }), /^Error: Invalid environment variables: PORT$/);
});

test('checkout contract refuses client prices and invalid quantities', () => {
  const input = { customerName: 'Test customer', whatsapp: '081234567890', shippingAddress: 'Test shipping address fixture', items: [{ variantId: '706505ea-bc9c-44b8-a302-9b389c223fe8', quantity: 1 }] };
  assert.equal(checkoutSchema.safeParse(input).success, true);
  assert.equal(checkoutSchema.safeParse({ ...input, total: 1 }).success, false);
  assert.equal(checkoutSchema.safeParse({ ...input, items: [{ ...input.items[0], quantity: -1 }] }).success, false);
  assert.equal(checkoutSchema.safeParse({ ...input, items: [{ ...input.items[0], quantity: 1.5 }] }).success, false);
});

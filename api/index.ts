import type { IncomingMessage, ServerResponse } from 'node:http';
import Fastify from 'fastify';
import { buildApp } from '../src/build-app.js';
import { readConfig } from '../src/config.js';

type App = Awaited<ReturnType<typeof buildApp>>;

// One app per warm function instance. A failed start is not cached, so the next request retries.
let appPromise: Promise<App> | undefined;
const getApp = () => {
  appPromise ??= buildApp(readConfig(), { factory: Fastify })
    .then(async app => { await app.ready(); return app; })
    .catch(error => { appPromise = undefined; throw error; });
  return appPromise;
};

export default async function handler(request: IncomingMessage, response: ServerResponse) {
  try {
    const app = await getApp();
    app.server.emit('request', request, response);
  } catch {
    response.statusCode = 503;
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify({ error: { code: 'API_UNAVAILABLE', message: 'API belum bisa dijalankan. Periksa konfigurasi server.' } }));
  }
}

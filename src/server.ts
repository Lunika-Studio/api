import Fastify from 'fastify';
import { buildApp } from './build-app.js';
import { readConfig } from './config.js';

const config = readConfig();
const app = await buildApp(config, { factory: Fastify });

// Vercel runs the exported app itself and times out if the process starts its own listener.
if (process.env.VERCEL) {
  await app.ready();
} else {
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, async () => { await app.close(); process.exit(0); });
  }
  try {
    await app.listen({ port: config.PORT, host: config.HOST });
  } catch {
    app.log.error('API could not start. Check host, port, and environment configuration.');
    process.exitCode = 1;
    await app.close();
  }
}

export default app;

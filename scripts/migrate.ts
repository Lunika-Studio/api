import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

if (!process.env.DATABASE_URL) throw new Error('Set DATABASE_URL in api/.env before running migrations.');
const client = new pg.Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 10000 });
try {
  await client.connect();
  await client.query("select pg_advisory_lock(hashtext('lulika_migrations'))");
  await client.query('create schema if not exists lulika_internal');
  await client.query('revoke all on schema lulika_internal from public, anon, authenticated');
  await client.query('create table if not exists lulika_internal.migrations (name text primary key, checksum text not null, applied_at timestamptz not null default now())');
  const directory = fileURLToPath(new URL('../supabase/migrations/', import.meta.url));
  for (const name of (await readdir(directory)).filter(name => /^\d+_[a-z0-9_]+\.sql$/.test(name)).sort()) {
    const sql = await readFile(`${directory}/${name}`, 'utf8');
    const checksum = createHash('sha256').update(sql).digest('hex');
    const existing = await client.query<{ checksum: string }>('select checksum from lulika_internal.migrations where name = $1', [name]);
    if (existing.rows[0]) {
      if (existing.rows[0].checksum !== checksum) throw new Error(`Applied migration changed: ${name}`);
      console.info(`Unchanged: ${name}`);
      continue;
    }
    await client.query('begin');
    try {
      await client.query(sql);
      await client.query('insert into lulika_internal.migrations (name, checksum) values ($1, $2)', [name, checksum]);
      await client.query('commit');
      console.info(`Applied: ${name}`);
    } catch {
      await client.query('rollback');
      throw new Error(`Migration failed: ${name}. No changes from this migration were committed.`);
    }
  }
} catch (error) {
  console.error(error instanceof Error && /^(Applied migration changed|Migration failed):/.test(error.message) ? error.message : 'Cannot apply migrations. Check the database connection and permissions.');
  process.exitCode = 1;
} finally {
  await client.end();
}

import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";

export type Database = NodePgDatabase<typeof schema>;

declare global {
  // Reuse the pool across Next.js hot reloads in development.
  var __twiggyPgPool: Pool | undefined;
  var __twiggyDb: Database | undefined;
}

function requireDatabaseUrl(): string {
  const url = process.env.DATABASE_URL;
  if (!url || url.trim().length === 0) {
    throw new Error(
      "DATABASE_URL is not set. Add it to .env before running database operations."
    );
  }
  return url;
}

export function getPool(): Pool {
  if (!globalThis.__twiggyPgPool) {
    globalThis.__twiggyPgPool = new Pool({
      connectionString: requireDatabaseUrl(),
    });
  }
  return globalThis.__twiggyPgPool;
}

export function getDb(): Database {
  if (!globalThis.__twiggyDb) {
    globalThis.__twiggyDb = drizzle(getPool(), { schema });
  }
  return globalThis.__twiggyDb;
}

export async function closeDb(): Promise<void> {
  if (globalThis.__twiggyPgPool) {
    await globalThis.__twiggyPgPool.end();
    globalThis.__twiggyPgPool = undefined;
    globalThis.__twiggyDb = undefined;
  }
}

export { schema };

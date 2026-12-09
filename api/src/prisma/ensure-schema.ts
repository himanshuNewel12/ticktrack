import { execFileSync } from 'child_process';
import * as path from 'path';
import { Logger } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';

const logger = new Logger('EnsureSchema');

/**
 * Creates any table, enum, index or foreign key from prisma/schema.prisma that is
 * missing in the database. Purely additive: existing objects are never altered or
 * dropped, so the backend stays the owner of real migrations. Columns missing from
 * an existing table are NOT added — run the backend migrations for that.
 *
 * Disable with AUTO_CREATE_TABLES=false.
 */
export async function ensureSchema(prisma: PrismaClient): Promise<void> {
  if ((process.env.AUTO_CREATE_TABLES ?? 'true').toLowerCase() === 'false') {
    return;
  }

  let sql: string;
  try {
    sql = generateCreateSql();
  } catch (err) {
    logger.error('Could not generate schema SQL; skipping table auto-create', err as Error);
    return;
  }

  const statements = toIdempotentStatements(sql);

  // Every statement is idempotent, so a failure (e.g. a unique index over
  // existing duplicate rows) is logged and the rest still run.
  let failed = 0;
  for (const stmt of statements) {
    try {
      await prisma.$executeRawUnsafe(stmt);
    } catch (err) {
      failed++;
      logger.warn(`Schema statement failed: ${firstLine(stmt)} — ${(err as Error).message}`);
    }
  }

  logger.log(
    `Schema check done: ${statements.length} statements, ${failed} failed (existing objects are left untouched)`,
  );
}

/** Asks the Prisma CLI for the full "create everything from scratch" SQL script. */
function generateCreateSql(): string {
  const schemaPath = path.resolve(process.cwd(), 'prisma', 'schema.prisma');
  const prismaCli = require.resolve('prisma/build/index.js');
  return execFileSync(
    process.execPath,
    [
      prismaCli,
      'migrate',
      'diff',
      '--from-empty',
      '--to-schema-datamodel',
      schemaPath,
      '--script',
    ],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 },
  );
}

/** Rewrites Prisma's create script so every statement is a no-op when the object exists. */
export function toIdempotentStatements(sql: string): string[] {
  return sql
    .split(/;\s*(?:\r?\n|$)/)
    .map((chunk) =>
      chunk
        .split(/\r?\n/)
        .filter((line) => !line.trim().startsWith('--'))
        .join('\n')
        .trim(),
    )
    .filter(Boolean)
    .map((stmt) => {
      if (/^CREATE TYPE /i.test(stmt) || /^ALTER TABLE .* ADD CONSTRAINT /is.test(stmt)) {
        return `DO $$ BEGIN ${stmt}; EXCEPTION WHEN duplicate_object THEN NULL; END $$`;
      }
      return stmt
        .replace(/^CREATE TABLE (?!IF NOT EXISTS)/i, 'CREATE TABLE IF NOT EXISTS ')
        .replace(/^CREATE (UNIQUE )?INDEX (?!IF NOT EXISTS)/i, 'CREATE $1INDEX IF NOT EXISTS ');
    });
}

function firstLine(stmt: string): string {
  return stmt.split('\n')[0].slice(0, 120);
}

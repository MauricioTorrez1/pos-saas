import { existsSync, readdirSync, rmSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';

/** How many copies made before a migration stay beside the database. Older ones are deleted. */
export const PRE_MIGRATION_BACKUPS_KEPT = 3;

const NAME_PATTERN = /^pos\.before-update-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-schema\d+-app[0-9A-Za-z.-]+\.db$/u;

/** The copy of the database could not be written, so the update stopped before changing anything. */
export class PreMigrationBackupError extends Error {
  /**
   * @param path where the copy was going to be written
   * @param cause the original error, such as a full disk
   */
  constructor(path: string, cause: unknown) {
    super(`Could not copy the database to ${path} before updating it, so it was left as it was`, { cause });
    this.name = 'PreMigrationBackupError';
  }
}

/** What `backUpBeforeMigrating` needs to name and place the copy. */
export interface PreMigrationBackupOptions {
  /** Path of the database file being opened. */
  readonly databasePath: string;
  /** The schema version the app is about to bring the database to. */
  readonly latestVersion: number;
  /** Version of the app that is updating it. */
  readonly appVersion: string;
  /** The moment, which names the copy. */
  readonly now: Date;
}

/**
 * Names the copy made before an update, so the files sort by date and tell which schema they hold and which app made them.
 *
 * @param now the moment of the copy
 * @param schemaVersion the schema version the copy holds
 * @param appVersion the app that is about to update it
 * @returns a name such as `pos.before-update-2026-12-10T19-00-00-000Z-schema23-app0.2.28.db`
 */
export function preMigrationBackupName(now: Date, schemaVersion: number, appVersion: string): string {
  const stamp = now.toISOString().replace(/[:.]/gu, '-');
  const app = appVersion.replace(/[^0-9A-Za-z.-]/gu, '-') || 'unknown';
  return `pos.before-update-${stamp}-schema${schemaVersion}-app${app}.db`;
}

/**
 * Keeps a consistent copy of an existing database beside it before an update changes its schema (ADR 0104). Each migration
 * already runs in its own transaction, so a failed one leaves no half state; the copy covers what a transaction cannot: a
 * migration that succeeds but changes data the wrong way, which is only found after the register is used again. A new
 * database, or one already up to date, is not copied. Only the newest copies are kept.
 *
 * @param connection the open database, before any migration ran on it
 * @param options where it lives, the version it will reach, and who updates it
 * @returns the path of the copy, or null when no update was pending
 * @throws PreMigrationBackupError if the copy cannot be written, so the caller does not update a database without it
 */
export function backUpBeforeMigrating(connection: DatabaseSync, options: PreMigrationBackupOptions): string | null {
  const { user_version: currentVersion } = connection.prepare('PRAGMA user_version').get() as { user_version: number };
  if (currentVersion === 0 || currentVersion >= options.latestVersion) {
    return null;
  }
  const folder = dirname(options.databasePath);
  const copy = join(folder, preMigrationBackupName(options.now, currentVersion, options.appVersion));
  try {
    if (existsSync(copy)) {
      rmSync(copy);
    }
    // VACUUM INTO reads one consistent snapshot that includes what is still in the WAL, unlike copying the file.
    connection.prepare('VACUUM INTO ?').run(copy);
  } catch (cause) {
    removeUnfinishedCopy(copy);
    throw new PreMigrationBackupError(copy, cause);
  }
  prunePreMigrationBackups(folder, PRE_MIGRATION_BACKUPS_KEPT, basename(options.databasePath));
  return copy;
}

/**
 * Deletes the oldest copies made before an update. Only files named like such copies are touched.
 *
 * @param folder the folder of the database
 * @param keep how many of the newest to keep
 * @param databaseFileName the database itself, which is never touched
 * @returns how many were deleted
 */
export function prunePreMigrationBackups(folder: string, keep: number, databaseFileName: string): number {
  const copies = readdirSync(folder)
    .filter((name) => name !== databaseFileName && NAME_PATTERN.test(name))
    .sort();
  const old = copies.slice(0, Math.max(copies.length - keep, 0));
  old.forEach((name) => rmSync(join(folder, name), { force: true }));
  return old.length;
}

/** A copy cut short must not look like a finished one; when even that fails, the original error is the one that matters. */
function removeUnfinishedCopy(path: string): void {
  try {
    rmSync(path, { force: true });
  } catch {
    // The path is not a file this code wrote (such as a folder of the same name), so it is left alone.
  }
}

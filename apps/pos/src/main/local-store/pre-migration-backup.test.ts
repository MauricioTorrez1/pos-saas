import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { LocalStore, MigrationFailedError } from './local-store';
import { MIGRATIONS, type Migration } from './migrations';
import { preMigrationBackupName, PreMigrationBackupError, PRE_MIGRATION_BACKUPS_KEPT } from './pre-migration-backup';

const LATEST = MIGRATIONS.length;
const MOMENT = new Date('2026-12-10T19:00:00.000Z');

const ADD_NOTES: Migration = { version: LATEST + 1, name: 'add_notes', sql: 'CREATE TABLE note (id INTEGER PRIMARY KEY, body TEXT NOT NULL) STRICT;' };
const RENAME_NOTES: Migration = { version: LATEST + 2, name: 'rename_notes', sql: "UPDATE note SET body = upper(body);" };
const HALF_BROKEN: Migration = {
  version: LATEST + 2,
  name: 'half_broken',
  sql: "UPDATE note SET body = 'changed'; CREATE TABLE half_done (id INTEGER PRIMARY KEY); INSERT INTO table_that_does_not_exist VALUES (1);",
};

let directory: string;
let databasePath: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'pre-migration-backup-'));
  databasePath = join(directory, 'pos.db');
});

afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

function open(migrations: readonly Migration[], now = MOMENT, appVersion = '0.2.28'): LocalStore {
  return LocalStore.open({ path: databasePath, appVersion, migrations, now: () => now });
}

/** A register of the previous release with one note written in it. */
function seedPreviousRelease(): void {
  const store = open([...MIGRATIONS, ADD_NOTES], MOMENT, '0.2.27');
  store.transaction((connection) => connection.prepare("INSERT INTO note (body) VALUES ('sold 3 hammers')").run());
  store.close();
}

function copies(): string[] {
  return readdirSync(directory).filter((name) => name.startsWith('pos.before-update-'));
}

function read<T>(path: string, query: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return query(db);
  } finally {
    db.close();
  }
}

const versionOf = (db: DatabaseSync): number => (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
const notesOf = (db: DatabaseSync): string[] => (db.prepare('SELECT body FROM note').all() as { body: string }[]).map((row) => row.body);

describe('the copy kept before an update', () => {
  it('is not made for a new database nor for one already up to date', () => {
    open(MIGRATIONS).close();
    open(MIGRATIONS).close();

    expect(copies()).toEqual([]);
  });

  it('holds the database as it was, with the schema and the records of the previous release', () => {
    seedPreviousRelease();

    open([...MIGRATIONS, ADD_NOTES, RENAME_NOTES]).close();

    expect(copies()).toEqual([preMigrationBackupName(MOMENT, ADD_NOTES.version, '0.2.28')]);
    expect(copies()[0]).toBe(`pos.before-update-2026-12-10T19-00-00-000Z-schema${ADD_NOTES.version}-app0.2.28.db`);
    const copy = join(directory, copies()[0]!);
    expect(read(copy, (db) => [versionOf(db), notesOf(db)])).toEqual([ADD_NOTES.version, ['sold 3 hammers']]);
    expect(read(databasePath, (db) => [versionOf(db), notesOf(db)])).toEqual([RENAME_NOTES.version, ['SOLD 3 HAMMERS']]);
  });

  it('keeps only the newest copies', () => {
    for (let update = 0; update < PRE_MIGRATION_BACKUPS_KEPT + 2; update += 1) {
      seedPreviousRelease();
      open([...MIGRATIONS, ADD_NOTES, RENAME_NOTES], new Date(MOMENT.getTime() + update * 60_000)).close();
      rmSync(databasePath);
    }
    writeFileSync(join(directory, 'pos-notes.txt'), 'not a copy');

    expect(copies()).toHaveLength(PRE_MIGRATION_BACKUPS_KEPT);
    expect(copies()[0]).toContain('T19-02-00');
    expect(readdirSync(directory)).toContain('pos-notes.txt');
    // It builds every migration once per update; with the whole suite running at once that passes the default 5 s.
  }, 20_000);

  it('stays beside a database whose update failed, and the failed migration leaves no trace in it', () => {
    seedPreviousRelease();

    expect(() => open([...MIGRATIONS, ADD_NOTES, HALF_BROKEN])).toThrow(MigrationFailedError);

    expect(read(databasePath, (db) => [versionOf(db), notesOf(db)])).toEqual([ADD_NOTES.version, ['sold 3 hammers']]);
    expect(read(databasePath, (db) => db.prepare("SELECT name FROM sqlite_schema WHERE name = 'half_done'").all())).toEqual([]);
    expect(read(join(directory, copies()[0]!), notesOf)).toEqual(['sold 3 hammers']);
  });

  it('stops the update, changing nothing, when the copy cannot be written', () => {
    seedPreviousRelease();
    // A folder where the copy should go makes the copy fail, like a full disk would.
    mkdirSync(join(directory, preMigrationBackupName(MOMENT, ADD_NOTES.version, '0.2.28')));

    expect(() => open([...MIGRATIONS, ADD_NOTES, RENAME_NOTES])).toThrow(PreMigrationBackupError);

    expect(read(databasePath, (db) => [versionOf(db), notesOf(db)])).toEqual([ADD_NOTES.version, ['sold 3 hammers']]);
  });
});

// Offline preparation only. Never point this at a running installation.
// Usage: node scripts/prepare-hosted-import.mjs SHOP_BACKUP HOSTED_BACKUP NEW_DIRECTORY
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, mkdirSync, chmodSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const quote = name => '"' + name.replaceAll('"', '""') + '"';
const digest = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const rows = (db, table) => db.prepare(`SELECT * FROM ${quote(table)}`).all();
const canonical = values => values.map(row => JSON.stringify(row)).sort();
function check(db) {
  assert.deepEqual(db.prepare('PRAGMA integrity_check').all().map(r => r.integrity_check), ['ok']);
  assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0);
}
function snapshot(db, file) {
  db.prepare('VACUUM INTO ?').run(file);
  chmodSync(file, 0o600);
}

export function prepareImport(shopFile, hostedFile, outputDir) {
  shopFile = path.resolve(shopFile);
  hostedFile = path.resolve(hostedFile);
  outputDir = path.resolve(outputDir);
  assert.notEqual(shopFile, hostedFile, 'Two different source backups are required');
  assert.ok(!existsSync(outputDir), 'Output directory must not already exist');
  for (const file of [shopFile, hostedFile]) {
    assert.ok(existsSync(file), 'Missing source backup');
    assert.ok(!existsSync(file + '-wal') && !existsSync(file + '-shm'),
      'Use a standalone exported backup, not a live database with journals');
  }
  const originals = [shopFile, hostedFile].map(file => ({ file, sha256: digest(file) }));
  const shop = new DatabaseSync(shopFile, { readOnly: true });
  const hosted = new DatabaseSync(hostedFile, { readOnly: true });
  let merged;
  try {
    check(shop);
    check(hosted);
    const schema = db => db.prepare("SELECT type,name,tbl_name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name").all();
    assert.deepEqual(schema(shop), schema(hosted), 'Schema differences need explicit review');
    const tables = shop.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map(r => r.name);
    for (const table of tables) {
      const userRefs = shop.prepare(`PRAGMA foreign_key_list(${quote(table)})`).all().filter(r => r.table === 'users');
      assert.ok(!userRefs.length || table === 'sessions', 'Unexpected business reference to users: ' + table);
    }
    const accounts = rows(hosted, 'users');
    assert.ok(accounts.some(u => u.role === 'admin' && u.isActive === 1), 'Hosted backup needs an active administrator');
    assert.ok(accounts.every(u => /^scrypt-v1\$[a-f0-9]{32}\$[a-f0-9]{64}$/.test(u.password)),
      'Hosted account password format needs review');
    mkdirSync(outputDir, { mode: 0o700 });
    snapshot(shop, path.join(outputDir, 'shop-original.db'));
    snapshot(hosted, path.join(outputDir, 'railway-before-migration.db'));
    const outputFile = path.join(outputDir, 'store-import.db');
    snapshot(shop, outputFile);
    merged = new DatabaseSync(outputFile);
    merged.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = DELETE; BEGIN IMMEDIATE');
    try {
      merged.exec('DELETE FROM sessions; DELETE FROM users');
      const columns = shop.prepare('PRAGMA table_info(users)').all().map(c => c.name);
      const insert = merged.prepare(`INSERT INTO users (${columns.map(quote).join(',')}) VALUES (${columns.map(() => '?').join(',')})`);
      for (const user of accounts) insert.run(...columns.map(c => user[c]));
      const hostedSequence = hosted.prepare("SELECT seq FROM sqlite_sequence WHERE name='users'").get()?.seq ?? 0;
      const nextBase = Math.max(hostedSequence, ...accounts.map(u => u.id));
      merged.prepare("DELETE FROM sqlite_sequence WHERE name IN ('users','sessions')").run();
      merged.prepare("INSERT INTO sqlite_sequence(name,seq) VALUES ('users',?)").run(nextBase);
      check(merged);
      assert.deepEqual(canonical(rows(merged, 'users')), canonical(accounts));
      assert.equal(rows(merged, 'sessions').length, 0);
      for (const table of tables.filter(t => !['users', 'sessions'].includes(t))) {
        assert.deepEqual(canonical(rows(merged, table)), canonical(rows(shop, table)), 'Business data changed: ' + table);
      }
      const sequences = db => rows(db, 'sqlite_sequence').filter(r => !['users', 'sessions'].includes(r.name));
      assert.deepEqual(canonical(sequences(merged)), canonical(sequences(shop)), 'Business ID sequences changed');
      merged.exec('COMMIT');
    } catch (error) {
      merged.exec('ROLLBACK');
      throw error;
    }
    const counts = Object.fromEntries(tables.map(t => [t, rows(merged, t).length]));
    merged.close();
    merged = undefined;
    for (const original of originals) assert.equal(digest(original.file), original.sha256, 'Source backup changed');
    const report = {
      preparedAt: new Date().toISOString(), state: 'prepared-offline-not-deployed',
      originals, outputFile, sha256: digest(outputFile),
      users: accounts.map(({ id, username, role, isActive }) => ({ id, username, role, isActive })),
      counts, businessRowsUnchanged: true, hostedUsersUnchanged: true, sessionsCleared: true,
      note: 'Keep the hosted server stopped during replacement. Preserve its config/archive folders. Never reuse old WAL/SHM files. Do not publish these files.',
    };
    writeFileSync(path.join(outputDir, 'verification.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    return report;
  } finally {
    merged?.close();
    shop.close();
    hosted.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  assert.equal(process.argv.length, 5, 'Usage: node prepare-hosted-import.mjs SHOP_BACKUP HOSTED_BACKUP NEW_DIRECTORY');
  console.log(JSON.stringify(prepareImport(...process.argv.slice(2)), null, 2));
}

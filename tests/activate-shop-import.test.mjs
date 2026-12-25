import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { spawnSync } from 'node:child_process';
import { activateImport } from '../scripts/activate-shop-import.mjs';

const hash = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pos-cutover-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const filename of ['store.db', 'store-import.db']) {
    const db = new DatabaseSync(path.join(root, filename));
    db.exec(`CREATE TABLE users(id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT, password TEXT, role TEXT, isActive INTEGER);
      CREATE TABLE sessions(id INTEGER PRIMARY KEY AUTOINCREMENT, userId INTEGER REFERENCES users(id));
      CREATE TABLE sales(id INTEGER PRIMARY KEY AUTOINCREMENT, total REAL);`);
    db.prepare('INSERT INTO users VALUES(1,?,?,?,1)').run('owner', 'scrypt-v1$' + 'a'.repeat(32) + '$' + 'b'.repeat(64), 'admin');
    db.prepare('INSERT INTO sales VALUES(1,?)').run(filename === 'store.db' ? 1 : 100);
    db.close();
  }
  fs.mkdirSync(path.join(root, 'config'));
  fs.writeFileSync(path.join(root, 'config', 'sentinel'), 'unchanged');
  return { root, sha: hash(path.join(root, 'store-import.db')) };
}

test('backs up original, installs exact import, preserves config and never reimports after later sales', t => {
  const { root, sha } = fixture(t);
  const oldHash = hash(path.join(root, 'store.db'));
  const result = activateImport(root, sha, () => {});
  assert.equal(result.status, 'applied');
  assert.equal(hash(path.join(root, 'store.db')), sha);
  assert.equal(hash(path.join(result.backup, 'original-store.db')), oldHash);
  const rollback = new DatabaseSync(path.join(result.backup, 'railway-before-migration.db'), { readOnly: true });
  assert.equal(rollback.prepare('SELECT total FROM sales').get().total, 1);
  rollback.close();
  assert.equal(fs.readFileSync(path.join(root, 'config', 'sentinel'), 'utf8'), 'unchanged');
  const current = new DatabaseSync(path.join(root, 'store.db'));
  current.exec('INSERT INTO sales(total) VALUES(250)');
  current.close();
  const afterSale = hash(path.join(root, 'store.db'));
  assert.equal(activateImport(root, sha, () => {}).status, 'already-applied');
  assert.equal(hash(path.join(root, 'store.db')), afterSale);
});

test('wrong upload or changed hosted users cannot replace current DB', t => {
  const { root, sha } = fixture(t);
  assert.throws(() => activateImport(root, '0'.repeat(64), () => {}), /SHA256 mismatch/);
  const db = new DatabaseSync(path.join(root, 'store.db'));
  db.exec("UPDATE users SET username='changed-owner'"); db.close();
  const before = hash(path.join(root, 'store.db'));
  assert.throws(() => activateImport(root, sha, () => {}), /accounts changed/);
  assert.equal(hash(path.join(root, 'store.db')), before);
  assert.equal(fs.existsSync(path.join(root, 'backups')), false);
});

test('live-process guard rejects activation before touching files', t => {
  const { root, sha } = fixture(t);
  const before = hash(path.join(root, 'store.db'));
  assert.throws(() => activateImport(root, sha, () => { throw new Error('database busy'); }), /database busy/);
  assert.equal(hash(path.join(root, 'store.db')), before);
});

test('interrupted preparation keeps old DB and blocks blind retry', t => {
  const { root, sha } = fixture(t);
  let checks = 0;
  const before = hash(path.join(root, 'store.db'));
  assert.throws(() => activateImport(root, sha, () => { if (++checks === 2) throw new Error('simulated interruption'); }), /simulated interruption/);
  assert.equal(hash(path.join(root, 'store.db')), before);
  assert.throws(() => activateImport(root, sha, () => {}), /Incomplete prior cutover/);
});

test('completed marker does not allow missing database to become an empty installation', t => {
  const { root, sha } = fixture(t);
  activateImport(root, sha, () => {});
  fs.renameSync(path.join(root, 'store.db'), path.join(root, 'moved-by-test.db'));
  assert.throws(() => activateImport(root, sha, () => {}), /ENOENT/);
});

test('consistent rollback includes uncheckpointed WAL; old journals never accompany the import', t => {
  const { root, sha } = fixture(t);
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import {DatabaseSync} from 'node:sqlite';
    const db=new DatabaseSync(process.argv[1]);
    db.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; UPDATE sales SET total=77');
    process.kill(process.pid, 'SIGKILL');
  `, path.join(root, 'store.db')]);
  assert.equal(result.signal, 'SIGKILL');
  assert.ok(fs.statSync(path.join(root, 'store.db-wal')).size > 0);
  const applied = activateImport(root, sha, () => {});
  const backup = new DatabaseSync(path.join(applied.backup, 'railway-before-migration.db'), { readOnly: true });
  assert.equal(backup.prepare('SELECT total FROM sales').get().total, 77);
  backup.close();
  assert.equal(hash(path.join(root, 'store.db')), sha);
  assert.equal(fs.existsSync(path.join(root, 'store.db-wal')), false);
  assert.equal(fs.existsSync(path.join(root, 'store.db-shm')), false);
});

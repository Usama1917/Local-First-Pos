import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync, readFileSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { prepareImport } from '../scripts/prepare-hosted-import.mjs';

function fixture(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'pos-import-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const name of ['shop', 'hosted']) {
    const db = new DatabaseSync(path.join(dir, name + '.db'));
    db.exec(`CREATE TABLE users(id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT, password TEXT, role TEXT, isActive INTEGER);
      CREATE TABLE sessions(id INTEGER PRIMARY KEY AUTOINCREMENT, userId INTEGER REFERENCES users(id));
      CREATE TABLE sales(id INTEGER PRIMARY KEY AUTOINCREMENT, total REAL, createdBy TEXT);`);
    db.prepare('INSERT INTO users VALUES (1,?,?,?,1)').run(name, name === 'shop' ? 'short' : 'scrypt-v1$' + 'a'.repeat(32) + '$' + 'b'.repeat(64), 'admin');
    db.exec('INSERT INTO sessions VALUES(1,1)');
    db.prepare('INSERT INTO sales VALUES(1,?,?)').run(name === 'shop' ? 135.75 : 0, name);
    if (name === 'hosted') db.exec("UPDATE sqlite_sequence SET seq=20 WHERE name='users'");
    db.close();
  }
  return { dir, shop: path.join(dir, 'shop.db'), hosted: path.join(dir, 'hosted.db'), output: path.join(dir, 'prepared') };
}

test('preserves every business row, hosted credentials and user sequence; clears sessions; never modifies sources', t => {
  const f = fixture(t);
  const before = [readFileSync(f.shop), readFileSync(f.hosted)];
  const report = prepareImport(f.shop, f.hosted, f.output);
  assert.equal(report.businessRowsUnchanged, true);
  assert.deepEqual(readFileSync(f.shop), before[0]);
  assert.deepEqual(readFileSync(f.hosted), before[1]);
  const db = new DatabaseSync(report.outputFile, { readOnly: true });
  assert.equal(db.prepare('SELECT username FROM users').get().username, 'hosted');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM sessions').get().n, 0);
  assert.equal(db.prepare('SELECT total FROM sales').get().total, 135.75);
  assert.equal(db.prepare("SELECT seq FROM sqlite_sequence WHERE name='users'").get().seq, 20);
  db.close();
  assert.equal(statSync(report.outputFile).mode & 0o777, 0o600);
  assert.throws(() => prepareImport(f.shop, f.hosted, f.output), /already exist/);
});

test('rejects incompatible schemas without creating an import', t => {
  const f = fixture(t);
  const db = new DatabaseSync(f.hosted);
  db.exec('ALTER TABLE users ADD COLUMN unexpected TEXT');
  db.close();
  assert.throws(() => prepareImport(f.shop, f.hosted, f.output), /Schema differences/);
});

test('rejects hosted credentials that are not hashed', t => {
  const f = fixture(t);
  const db = new DatabaseSync(f.hosted);
  db.exec("UPDATE users SET password='short'");
  db.close();
  assert.throws(() => prepareImport(f.shop, f.hosted, f.output), /password format/);
});

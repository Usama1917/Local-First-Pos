// One-time OFFLINE cutover. Upload to /data and invoke ONLY as a start command,
// before starting the API. Never run --activate-before-start in a live Console.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const EXPECTED_SHA256 = '2864b1987f83696edd5b79d8385036ae3697a306550648695dacdd61019b7058';
const hash = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const sameRows = (a, b) => JSON.stringify(a.map(r => JSON.stringify(r)).sort()) === JSON.stringify(b.map(r => JSON.stringify(r)).sort());
function validate(db) {
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok', 'SQLite integrity failed');
  assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0, 'Foreign keys failed');
}
function sync(file) {
  const fd = fs.openSync(file, 'r');
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
function regular(file) {
  assert.ok(fs.lstatSync(file).isFile(), 'Expected a regular file: ' + file);
}
function inspect(root, expected) {
  const staged = path.join(root, 'store-import.db');
  const current = path.join(root, 'store.db');
  regular(staged); regular(current);
  for (const suffix of ['-wal', '-shm', '-journal']) {
    assert.ok(!fs.existsSync(staged + suffix), 'Staged import must have no journals');
  }
  assert.equal(hash(staged), expected, 'Import SHA256 mismatch');
  const incoming = new DatabaseSync(staged, { readOnly: true });
  let existing;
  try {
    existing = new DatabaseSync(current, { readOnly: true });
    validate(incoming); validate(existing);
    const users = incoming.prepare('SELECT * FROM users ORDER BY id').all();
    assert.ok(users.some(u => u.role === 'admin' && u.isActive === 1), 'No active administrator');
    assert.ok(users.every(u => /^scrypt-v1\$[a-f0-9]{32}\$[a-f0-9]{64}$/.test(u.password)), 'Non-hosted credentials');
    assert.ok(sameRows(users, existing.prepare('SELECT * FROM users ORDER BY id').all()),
      'Hosted accounts changed since export. Stop and prepare a new import; no passwords are printed.');
    const schema = db => db.prepare("SELECT type,name,tbl_name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name").all();
    assert.ok(sameRows(schema(incoming), schema(existing)), 'Schema mismatch');
    assert.equal(incoming.prepare('SELECT count(*) n FROM sessions').get().n, 0, 'Imported sessions must be empty');
    const userSeq = db => db.prepare("SELECT seq FROM sqlite_sequence WHERE name='users'").get()?.seq ?? 0;
    assert.ok(userSeq(incoming) >= userSeq(existing), 'User sequence changed since export');
    return { staged, current, users: users.map(u => u.username) };
  } finally { incoming.close(); existing?.close(); }
}

// Extra protection against accidental execution from the running service's Console.
// Deployment exclusivity is still required: Railway must detach the old deployment
// from this volume before the new start command runs.
export function assertLinuxOffline(root) {
  assert.equal(process.platform, 'linux', 'Activation CLI requires the Linux hosted container');
  const targets = new Set(['store.db', 'store.db-wal', 'store.db-shm', 'store.db-journal'].map(n => path.join(root, n)));
  for (const pid of fs.readdirSync('/proc').filter(n => /^\d+$/.test(n) && Number(n) !== process.pid)) {
    let fds;
    try { fds = fs.readdirSync(`/proc/${pid}/fd`); }
    catch (e) { if (e.code === 'ENOENT' || e.code === 'ESRCH') continue; throw e; }
    for (const fd of fds) {
      let target;
      try { target = fs.readlinkSync(`/proc/${pid}/fd/${fd}`); }
      catch (e) { if (e.code === 'ENOENT' || e.code === 'ESRCH') continue; throw e; }
      assert.ok(!targets.has(target.replace(/ \(deleted\)$/, '')), 'Database is open in another process; use the offline start command');
    }
  }
}

export function activateImport(root, expected, offlineGuard) {
  assert.match(expected, /^[a-f0-9]{64}$/);
  assert.equal(typeof offlineGuard, 'function', 'Offline guard required');
  root = fs.realpathSync(root);
  const backupRoot = path.join(root, 'backups');
  const work = path.join(backupRoot, 'shop-import-' + expected.slice(0, 16));
  const complete = path.join(work, 'completed.json');
  if (fs.existsSync(complete)) {
    const receipt = JSON.parse(fs.readFileSync(complete, 'utf8'));
    assert.equal(receipt.sha256, expected, 'Receipt mismatch');
    // Do not compare today's data to the old import: later sales must survive.
    regular(path.join(root, 'store.db'));
    return { status: 'already-applied', backup: work };
  }
  assert.ok(!fs.existsSync(work), 'Incomplete prior cutover: manual recovery required. Do not delete its backup directory.');
  offlineGuard(root);
  const { staged, current, users } = inspect(root, expected);
  fs.mkdirSync(backupRoot, { recursive: true, mode: 0o700 });
  assert.equal(fs.realpathSync(backupRoot), backupRoot, 'Backup directory must not be a symlink');
  // Exclusive directory is also a persistent crash/concurrency guard. Any failure
  // after this point refuses future starts, retaining all files for manual recovery.
  fs.mkdirSync(work, { mode: 0o700 });
  const rollback = path.join(work, 'railway-before-migration.db');
  const existing = new DatabaseSync(current, { readOnly: true });
  try { existing.prepare('VACUUM INTO ?').run(rollback); }
  finally { existing.close(); }
  fs.chmodSync(rollback, 0o600); sync(rollback);
  const checkBackup = new DatabaseSync(rollback, { readOnly: true });
  try { validate(checkBackup); } finally { checkBackup.close(); }
  const candidate = path.join(work, 'candidate.db');
  fs.copyFileSync(staged, candidate, fs.constants.COPYFILE_EXCL);
  fs.chmodSync(candidate, 0o600); sync(candidate);
  assert.equal(hash(candidate), expected, 'Candidate copy mismatch');
  fs.writeFileSync(path.join(work, 'recovery.txt'),
    'Do not delete this directory. railway-before-migration.db is a consistent rollback snapshot.\n' +
    'The original store.db and any WAL/SHM are preserved together here as original-store.db*.\n' +
    'If completed.json is absent, stop and request recovery help; do not start an empty database.\n',
    { flag: 'wx', mode: 0o600 });
  sync(work); sync(backupRoot);
  offlineGuard(root);
  // No app process may be running here. Archive old files; never delete or reuse
  // an old WAL with the replacement database.
  fs.renameSync(current, path.join(work, 'original-store.db'));
  for (const suffix of ['-wal', '-shm', '-journal']) {
    if (fs.existsSync(current + suffix)) fs.renameSync(current + suffix, path.join(work, 'original-store.db' + suffix));
  }
  sync(work); sync(root);
  fs.renameSync(candidate, current);
  sync(current); sync(work); sync(root);
  assert.equal(hash(current), expected, 'Installed file mismatch');
  const receipt = { status: 'applied', at: new Date().toISOString(), sha256: expected, users, backup: work };
  const tempReceipt = path.join(work, 'completed.json.tmp');
  fs.writeFileSync(tempReceipt, JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  sync(tempReceipt);
  fs.renameSync(tempReceipt, complete); sync(work);
  return receipt;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    assert.equal(path.resolve(process.env.POS_DATA_DIR || '/data'), '/data', 'Unexpected data directory');
    assert.equal(process.env.POS_AUTH_ENABLED, '1', 'Enable authentication before migration');
    if (process.argv[2] === '--check') {
      const result = inspect('/data', EXPECTED_SHA256);
      console.log('CHECK_OK: file intact; current hosted accounts match; users=' + result.users.join(', '));
    } else {
      assert.equal(process.argv[2], '--activate-before-start', 'Use --check, or activate only from the start command');
      assert.equal(process.env.RAILWAY_VOLUME_MOUNT_PATH, '/data', 'Expected Railway /data volume');
      console.log(JSON.stringify(activateImport('/data', EXPECTED_SHA256, assertLinuxOffline)));
    }
  } catch (error) {
    console.error('IMPORT_STOPPED: ' + error.message);
    process.exitCode = 1;
  }
}

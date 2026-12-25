import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import db from "./db.js";
import { backupDir, projectRoot } from "./paths.js";
import { hosted } from "./runtime.js";
import { logger } from "./logger.js";

// One process / one volume. Keep seven daily consistent SQLite snapshots locally;
// these are NOT a replacement for off-site backup or Railway volume backups.
// GitHub checks run independently, so a full snapshot directory cannot prevent
// an off-site attempt. The script owns scheduling, persistent state and locking.
export function startHostedBackups(): () => void {
  if (!hosted) return () => {};
  let busy = false;
  const runScript = (args: string[]) => new Promise<string>((resolve, reject) => {
    execFile(process.execPath, [path.join(projectRoot, "scripts/cloud-backup.mjs"), ...args],
      { cwd: projectRoot, timeout: 300_000 }, (err, stdout) => err ? reject(err) : resolve(stdout));
  });
  async function tick() {
    if (busy) return;
    busy = true;
    try {
      const today = new Date().toISOString().slice(0, 10);
      const target = path.join(backupDir, `auto-${today}.db`);
      if (!fs.existsSync(target)) {
        const pending = `${target}.pending`;
        // Only our own incomplete snapshot is replaced after a crash.
        if (fs.existsSync(pending)) fs.unlinkSync(pending);
        db.exec(`VACUUM INTO '${pending.replace(/'/g, "''")}'`);
        fs.renameSync(pending, target);
        const snapshots = fs.readdirSync(backupDir).filter(f => /^auto-\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort();
        for (const file of snapshots.slice(0, -7)) fs.unlinkSync(path.join(backupDir, file));
        logger.info("Created daily database snapshot");
      }
    } catch (err) {
      logger.error({ err }, "Daily database snapshot failed; retrying in five minutes");
    }
    try {
      await runScript(["--scheduled"]);
    } catch (err) {
      logger.error({ err }, "GitHub backup check failed; retrying in five minutes");
    } finally { busy = false; }
  }
  const initial = setTimeout(() => void tick(), 60_000);
  const timer = setInterval(() => void tick(), 5 * 60_000);
  initial.unref();
  timer.unref();
  return () => { clearTimeout(initial); clearInterval(timer); };
}

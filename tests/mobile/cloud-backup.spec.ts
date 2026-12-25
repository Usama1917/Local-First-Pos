import { test, expect } from "@playwright/test";
import type { CloudBackupStatus } from "@workspace/api-client-react";

test("backup setup preserves saved configuration after upload failure and retries visibly", async ({ page, request }) => {
  const login = await request.post("/api/auth/login", { data: { username: "mobile-test", password: "Mobile-test-only-2468!" } });
  expect(login.ok()).toBeTruthy();
  await page.addInitScript(user => localStorage.setItem("pos_user", JSON.stringify(user)), await login.json());
  let status: CloudBackupStatus = {
    configured: false, repo: null, branch: "db-backups", suggestedRepo: null,
    hosted: true, intervalHours: 6, scheduler: "server", nextBackupAt: null,
    overdue: false, lastAttemptAt: null, lastVerifiedAt: null, lastSizeBytes: null,
    repoSizeKiB: null, lastUploadAt: null, lastRemotePath: null, lastError: null, lastErrorAt: null,
  };
  let attempts = 0;
  await page.route("**/api/backup/cloud/**", async route => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith("/config")) {
      const body = route.request().postDataJSON();
      expect(body.repo).toBe("test/pos-backups");
      expect(body.intervalHours).toBe(1);
      status = { ...status, configured: true, repo: body.repo, intervalHours: body.intervalHours };
      return route.fulfill({ json: { success: true } });
    }
    if (url.pathname.endsWith("/run")) {
      attempts++;
      if (attempts === 1) {
        status = { ...status, lastError: "فشل تجريبي", lastErrorAt: new Date().toISOString() };
        return route.fulfill({ status: 500, json: { error: "فشل تجريبي" } });
      }
      const now = new Date().toISOString();
      status = { ...status, lastUploadAt: now, lastVerifiedAt: now, lastAttemptAt: now,
        nextBackupAt: new Date(Date.now() + 3600_000).toISOString(), lastSizeBytes: 1024,
        lastError: null, lastErrorAt: null };
    }
    return route.fulfill({ json: status });
  });
  await page.goto("/settings");
  await page.getByRole("tab", { name: "النسخ الاحتياطي" }).click();
  await page.getByRole("button", { name: "إعداد GitHub (مرة واحدة)" }).click();
  await page.getByLabel("الريبو (owner/name)", { exact: true }).fill("test/pos-backups");
  await page.getByLabel("التوكن", { exact: true }).fill("test-only-token");
  await page.getByLabel("كلمة سر التشفير", { exact: true }).fill("test-only-encryption-password");
  await page.getByLabel("تأكيد كلمة السر", { exact: true }).fill("test-only-encryption-password");
  await page.getByRole("combobox", { name: "تكرار النسخ التلقائي" }).click();
  await page.getByRole("option", { name: "كل 1 ساعة", exact: true }).click();
  await page.getByRole("button", { name: "حفظ الإعداد ورفع نسخة" }).click();
  await expect(page.getByText("test/pos-backups", { exact: true })).toBeVisible();
  await expect(page.getByText(/آخر محاولة فشلت/)).toBeVisible();
  await page.getByRole("button", { name: "رفع نسخة على GitHub الآن" }).click();
  await expect(page.getByText(/حجم آخر نسخة مشفّرة/)).toBeVisible();
  await expect(page.getByText(/آخر محاولة فشلت/)).toHaveCount(0);
  await page.getByRole("button", { name: "تعديل الإعداد" }).click();
  await expect(page.locator("#backup-token")).toHaveValue("");
  await expect(page.locator("#backup-password")).toHaveValue("");
  await expect(page.getByRole("combobox", { name: "تكرار النسخ التلقائي" })).toContainText("كل 1 ساعة");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2)).toBe(true);
});

import { useState, useEffect } from "react";
import {
  useGetSettings,
  useUpdateSettings,
  useCreateBackup,
  useListBackups,
  getGetSettingsQueryKey,
  type CloudBackupStatus,
} from "@workspace/api-client-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { formatCurrency } from "@/lib/format";
import { getTheme, setTheme, type Theme } from "@/lib/theme";
import { getHighlightColor, setHighlightColor, HIGHLIGHT_COLORS } from "@/lib/highlight-color";
import {
  getFontScale, setFontScale, FONT_SCALE_LABELS, type FontScale,
  getContrast, setContrast, toggleFullscreen, isFullscreen,
} from "@/lib/accessibility";
import { getSoundEnabled, setSoundEnabled } from "@/lib/feedback";
import { cn } from "@/lib/utils";
import { isAdmin, type SessionUser } from "@/lib/pages";
import UsersPage from "@/pages/users";
import { motion } from "framer-motion";
import { Save, Download, HardDrive, Settings, FolderOpen, CloudUpload, Sun, Moon, Plus, Trash2, Type, Contrast, Maximize2, Volume2 } from "lucide-react";
import { toast } from "sonner";

// Raw /api calls (endpoints not in the OpenAPI spec) must carry the session token too —
// the generated hooks get it from custom-fetch, plain fetch() doesn't.
function apiFetch(url: string, init: RequestInit = {}) {
  let token: string | undefined;
  try { token = JSON.parse(localStorage.getItem("pos_user") || "null")?.token; } catch { /* no session */ }
  const headers = new Headers(init.headers);
  if (token) headers.set("Authorization", `Bearer ${token}`);
  return fetch(url, { ...init, headers });
}

function postJson(url: string, body?: unknown) {
  return apiFetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

export default function SettingsPage() {
  const qc = useQueryClient();
  const { data: settings, isLoading } = useGetSettings({ query: { queryKey: getGetSettingsQueryKey() } });
  const updateSettings = useUpdateSettings();
  const createBackup = useCreateBackup();
  const { data: backups } = useListBackups();
  const { data: dbInfo } = useQuery({ queryKey: ["backup-info"], queryFn: () => apiFetch("/api/backup/info").then(r => r.json()) });
  const { data: cloud, isError: cloudStatusError } = useQuery<CloudBackupStatus>({
    queryKey: ["cloud-backup"], refetchInterval: 30_000,
    queryFn: async () => {
      const res = await apiFetch("/api/backup/cloud/status");
      if (!res.ok) throw new Error("تعذّر قراءة حالة النسخ");
      return res.json();
    },
  });
  const [cloudBusy, setCloudBusy] = useState(false);
  const [cloudForm, setCloudForm] = useState({ repo: "", token: "", password: "", confirm: "", intervalHours: 6 });
  const [showCloudForm, setShowCloudForm] = useState(false);
  const [newDataDir, setNewDataDir] = useState("");
  const [newArchiveDir, setNewArchiveDir] = useState("");
  const [theme, setThemeState] = useState<Theme>(getTheme());
  const changeTheme = (t: Theme) => { setTheme(t); setThemeState(t); };
  const [highlight, setHighlightState] = useState<string>(getHighlightColor());
  const changeHighlight = (k: string) => { setHighlightColor(k); setHighlightState(k); };
  // Accessibility / eye-comfort (per-device, localStorage).
  const [fontScale, setFontScaleState] = useState<FontScale>(getFontScale());
  const changeFontScale = (s: FontScale) => { setFontScale(s); setFontScaleState(s); };
  const [contrast, setContrastState] = useState<boolean>(getContrast());
  const changeContrast = (on: boolean) => { setContrast(on); setContrastState(on); };
  const [sound, setSoundState] = useState<boolean>(getSoundEnabled());
  const changeSound = (on: boolean) => { setSoundEnabled(on); setSoundState(on); };
  const [fullscreen, setFullscreenState] = useState<boolean>(isFullscreen());
  useEffect(() => {
    const onFs = () => setFullscreenState(isFullscreen());
    document.addEventListener("fullscreenchange", onFs);
    return () => document.removeEventListener("fullscreenchange", onFs);
  }, []);

  // User management is an admin-only tab here (moved out of the sidebar). The tab
  // is hidden for non-admins, and the API already enforces requireAdmin on /users.
  const currentUser: SessionUser | null = (() => {
    try { return JSON.parse(localStorage.getItem("pos_user") || "null"); } catch { return null; }
  })();
  const showUsersTab = isAdmin(currentUser);
  const [tab, setTab] = useState("general");
  // Shop's custom sale terms, edited as a list; stored as one term per line.
  const [terms, setTerms] = useState<string[]>([]);
  const addTerm = () => setTerms((t) => [...t, ""]);
  const updateTerm = (i: number, v: string) => setTerms((t) => t.map((x, idx) => (idx === i ? v : x)));
  const removeTerm = (i: number) => setTerms((t) => t.filter((_, idx) => idx !== i));
  const s = settings as any;

  const [form, setForm] = useState<any>({
    shopName: "", shopPhone: "", shopAddress: "", currency: "EGP",
    defaultPrintTemplate: "a4", lowStockThreshold: 5,
    enableCraftsmanCommission: true, enableDarkMode: false,
    invoicePrefix: "INV", quotationPrefix: "QUO", purchasePrefix: "PUR",
  });

  useEffect(() => {
    if (s) {
      setForm({
        shopName: s.shopName || "",
        shopPhone: s.shopPhone || "",
        shopAddress: s.shopAddress || "",
        currency: s.currency || "EGP",
        defaultPrintTemplate: s.defaultPrintTemplate || "a4",
        lowStockThreshold: s.lowStockThreshold || 5,
        enableCraftsmanCommission: !!s.enableCraftsmanCommission,
        enableDarkMode: !!s.enableDarkMode,
        invoicePrefix: s.invoicePrefix || "INV",
        quotationPrefix: s.quotationPrefix || "QUO",
        purchasePrefix: s.purchasePrefix || "PUR",
      });
      setTerms(s.invoiceTerms ? String(s.invoiceTerms).split("\n") : []);
    }
  }, [s]);

  const handleSave = async () => {
    try {
      const invoiceTerms = terms.map((t) => t.trim()).filter(Boolean).join("\n");
      await updateSettings.mutateAsync({ data: { ...form, invoiceTerms } });
      qc.invalidateQueries({ queryKey: getGetSettingsQueryKey() });
      toast.success("تم حفظ الإعدادات");
    } catch (e: any) {
      toast.error(e?.message || "تعذّر حفظ الإعدادات");
    }
  };

  // Fetch as a blob (a plain <a href> can't send the Authorization header).
  const triggerDownload = async (filename: string) => {
    const res = await apiFetch(`/api/backup/download/${encodeURIComponent(filename)}`);
    if (!res.ok) { toast.error("تعذّر تنزيل النسخة"); return; }
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };

  const uploadToGithub = async () => {
    setCloudBusy(true);
    try {
      const res = await postJson("/api/backup/cloud/run");
      const r = await res.json();
      if (!res.ok) throw new Error(r?.error);
      toast.success("تم رفع النسخة على GitHub ✓");
    } catch (e: any) {
      toast.error(`فشل الرفع: ${e?.message || ""}`);
    } finally {
      setCloudBusy(false);
      qc.invalidateQueries({ queryKey: ["cloud-backup"] });
    }
  };

  const saveCloudConfig = async () => {
    const f = cloudForm;
    if (f.password && f.password !== f.confirm) { toast.error("كلمتين السر مش متطابقين"); return; }
    setCloudBusy(true);
    let saved = false;
    try {
      const res = await postJson("/api/backup/cloud/config", {
        repo: f.repo.trim() || cloud?.repo || cloud?.suggestedRepo, token: f.token, password: f.password,
        intervalHours: f.intervalHours,
      });
      const r = await res.json();
      if (!res.ok) throw new Error(r?.error);
      saved = true;
      toast.success("تم حفظ الإعداد — جاري رفع أول نسخة والتحقق منها");
      setCloudForm({ repo: "", token: "", password: "", confirm: "", intervalHours: f.intervalHours });
      setShowCloudForm(false);
      const upload = await postJson("/api/backup/cloud/run");
      const result = await upload.json();
      if (!upload.ok) {
        toast.error(`الإعداد محفوظ، لكن رفع النسخة لم ينجح: ${result?.error || "حاول من زر الرفع"}`);
      } else {
        toast.success("تم رفع نسخة مشفّرة والتحقق من وجودها على GitHub");
      }
    } catch (e: any) {
      toast.error(`${saved ? "الإعداد محفوظ، لكن تعذّر تأكيد رفع النسخة" : "تعذّر الحفظ"}: ${e?.message || ""}`);
    } finally {
      setCloudBusy(false);
      qc.invalidateQueries({ queryKey: ["cloud-backup"] });
    }
  };

  const handleBackup = async () => {
    const r: any = await createBackup.mutateAsync();
    qc.invalidateQueries();
    toast.success("تم إنشاء النسخة الاحتياطية");
    if (r?.filename) triggerDownload(r.filename); // browser asks where to save
  };

  const saveDataDir = async () => {
    if (!newDataDir.trim()) { toast.error("اكتب أو اختر مسار المجلد"); return; }
    const res = await postJson("/api/backup/data-dir", { dir: newDataDir.trim() });
    if (res.ok) { toast.success("تم الحفظ — أعد تشغيل البرنامج لتطبيق المكان الجديد"); setNewDataDir(""); }
    else toast.error("تعذّر الحفظ");
  };

  // Open the native folder picker on the shop PC and fill the given field.
  const browseFolder = async (setter: (v: string) => void) => {
    try {
      const r = await postJson("/api/backup/pick-folder").then((x) => x.json());
      if (r?.path) setter(r.path);
    } catch { toast.error("تعذّر فتح نافذة التصفّح"); }
  };

  const saveArchiveDir = async () => {
    if (!newArchiveDir.trim()) { toast.error("اكتب أو اختر مجلد الأرشفة"); return; }
    const res = await postJson("/api/backup/archive-dir", { dir: newArchiveDir.trim() });
    if (res.ok) { toast.success("تم حفظ مكان الأرشفة"); setNewArchiveDir(""); qc.invalidateQueries({ queryKey: ["backup-info"] }); }
    else toast.error("تعذّر الحفظ");
  };

  if (isLoading) return <div className="p-8 text-center text-muted-foreground">جاري التحميل...</div>;

  return (
    <div className={cn("space-y-4", tab === "users" ? "max-w-none" : "max-w-2xl")}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold">الإعدادات</h1>
      </div>

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="general">عام</TabsTrigger>
          <TabsTrigger value="numbering">الترقيم</TabsTrigger>
          <TabsTrigger value="backup">النسخ الاحتياطي</TabsTrigger>
          {showUsersTab && <TabsTrigger value="users">المستخدمون</TabsTrigger>}
        </TabsList>

        <TabsContent value="general" className="space-y-4">
          <Card>
            <CardHeader><CardTitle>بيانات المحل</CardTitle></CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-1"><Label>اسم المحل</Label><Input value={form.shopName} onChange={e => setForm((f: any) => ({ ...f, shopName: e.target.value }))} /></div>
              <div className="space-y-1"><Label>رقم الهاتف</Label><Input value={form.shopPhone} onChange={e => setForm((f: any) => ({ ...f, shopPhone: e.target.value }))} /></div>
              <div className="space-y-1"><Label>العنوان</Label><Input value={form.shopAddress} onChange={e => setForm((f: any) => ({ ...f, shopAddress: e.target.value }))} /></div>
              <div className="space-y-1">
                <Label>قالب الطباعة الافتراضي</Label>
                <Select value={form.defaultPrintTemplate} onValueChange={v => setForm((f: any) => ({ ...f, defaultPrintTemplate: v }))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="a4">A4</SelectItem>
                    <SelectItem value="a5">A5</SelectItem>
                    <SelectItem value="thermal">حراري</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label>حد نفاد المخزون</Label>
                <Input type="number" value={form.lowStockThreshold} onChange={e => setForm((f: any) => ({ ...f, lowStockThreshold: parseInt(e.target.value) || 5 }))} className="w-32" />
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <Label>تفعيل عمولة الصنايعية</Label>
                <Switch checked={form.enableCraftsmanCommission} onCheckedChange={v => setForm((f: any) => ({ ...f, enableCraftsmanCommission: v }))} />
              </div>

              <div className="space-y-2 border-t pt-4">
                <div>
                  <Label>بنود / شروط الفاتورة</Label>
                  <p className="text-xs text-muted-foreground mt-1">
                    بتظهر في أسفل كل فاتورة قبل خانة التوقيع (بأي مقاس طباعة: A4 / A5 / حراري). مثال: «البضاعة المباعة لا تُستبدل بعد 15 يوم».
                  </p>
                </div>
                {terms.length > 0 && (
                  <div className="space-y-2">
                    {terms.map((t, i) => (
                      <div key={i} className="flex items-center gap-2">
                        <span className="text-xs text-muted-foreground w-5 text-center shrink-0">{i + 1}.</span>
                        <Input
                          value={t}
                          onChange={e => updateTerm(i, e.target.value)}
                          placeholder="اكتب البند هنا..."
                        />
                        <Button variant="ghost" size="icon" onClick={() => removeTerm(i)} aria-label="حذف البند" className="shrink-0 text-destructive hover:text-destructive">
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </div>
                    ))}
                  </div>
                )}
                <Button type="button" variant="outline" size="sm" onClick={addTerm}>
                  <Plus className="h-4 w-4 ml-1" /> إضافة بند
                </Button>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader><CardTitle>تفضيلات العرض</CardTitle></CardHeader>
            <CardContent>
              <div className="flex items-center justify-between gap-4">
                <div>
                  <Label>مظهر النظام</Label>
                  <p className="text-xs text-muted-foreground mt-1">اختَر بين الوضع الفاتح والداكن — بيتطبّق على طول.</p>
                </div>
                <div className="flex gap-1 rounded-lg border bg-muted/40 p-1">
                  {(["light", "dark"] as Theme[]).map((t) => {
                    const active = theme === t;
                    const Icon = t === "light" ? Sun : Moon;
                    return (
                      <button
                        key={t}
                        type="button"
                        onClick={() => changeTheme(t)}
                        className={`relative flex items-center gap-1.5 rounded-md px-4 py-1.5 text-sm font-medium outline-none transition-colors ${active ? "text-primary-foreground" : "text-muted-foreground hover:text-foreground"}`}
                      >
                        {active && (
                          <motion.span
                            layoutId="theme-toggle-pill"
                            className="absolute inset-0 rounded-md bg-primary shadow-sm"
                            transition={{ type: "spring", stiffness: 420, damping: 34 }}
                          />
                        )}
                        <motion.span
                          className="relative z-10 inline-flex"
                          animate={active ? { rotate: [0, -20, 0], scale: [1, 1.25, 1] } : { rotate: 0, scale: 1 }}
                          whileTap={{ scale: 0.8 }}
                          transition={{ duration: 0.45 }}
                        >
                          <Icon className="h-4 w-4" />
                        </motion.span>
                        <span className="relative z-10">{t === "light" ? "فاتح" : "داكن"}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="mt-6 flex items-center justify-between gap-4 border-t pt-6">
                <div>
                  <Label>لون التحديد</Label>
                  <p className="text-xs text-muted-foreground mt-1">لون تظليل العنصر المحدَّد أثناء التنقّل بالكيبورد أو بالماوس في نتائج البحث والجداول.</p>
                </div>
                <Select value={highlight} onValueChange={changeHighlight}>
                  <SelectTrigger className="w-48">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {HIGHLIGHT_COLORS.map((c) => (
                      <SelectItem key={c.key} value={c.key}>
                        <span className="flex items-center gap-2">
                          <span className="inline-block h-3.5 w-3.5 rounded-full border" style={{ backgroundColor: `hsl(${c.hsl})` }} />
                          {c.label}
                        </span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="mt-6 flex items-center justify-between gap-4 border-t pt-6">
                <div>
                  <Label className="flex items-center gap-2"><Type className="h-4 w-4" /> حجم الخط</Label>
                  <p className="text-xs text-muted-foreground mt-1">كبّر خط النظام كله لقراءة أوضح — بيتطبّق على طول.</p>
                </div>
                <div className="flex gap-1 rounded-lg border bg-muted/40 p-1">
                  {(["normal", "large", "xlarge"] as FontScale[]).map((sz) => {
                    const active = fontScale === sz;
                    return (
                      <button
                        key={sz}
                        type="button"
                        onClick={() => changeFontScale(sz)}
                        className={`relative rounded-md px-4 py-1.5 text-sm font-medium outline-none transition-colors ${active ? "text-primary-foreground" : "text-muted-foreground hover:text-foreground"}`}
                      >
                        {active && (
                          <motion.span
                            layoutId="fontscale-pill"
                            className="absolute inset-0 rounded-md bg-primary shadow-sm"
                            transition={{ type: "spring", stiffness: 420, damping: 34 }}
                          />
                        )}
                        <span className="relative z-10">{FONT_SCALE_LABELS[sz]}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="mt-6 flex items-center justify-between gap-4 border-t pt-6">
                <div>
                  <Label className="flex items-center gap-2"><Contrast className="h-4 w-4" /> تباين عالٍ</Label>
                  <p className="text-xs text-muted-foreground mt-1">ألوان أوضح وحدود أقوى للنصوص والخانات — أنسب لضعف النظر.</p>
                </div>
                <Switch checked={contrast} onCheckedChange={changeContrast} />
              </div>

              <div className="mt-6 flex items-center justify-between gap-4 border-t pt-6">
                <div>
                  <Label className="flex items-center gap-2"><Volume2 className="h-4 w-4" /> أصوات التنبيه</Label>
                  <p className="text-xs text-muted-foreground mt-1">صوت تأكيد عند مسح/إضافة صنف وإتمام البيع، وصوت مختلف عند الخطأ.</p>
                </div>
                <Switch checked={sound} onCheckedChange={changeSound} />
              </div>

              <div className="mt-6 flex items-center justify-between gap-4 border-t pt-6">
                <div>
                  <Label className="flex items-center gap-2"><Maximize2 className="h-4 w-4" /> ملء الشاشة</Label>
                  <p className="text-xs text-muted-foreground mt-1">وضع الكشك — يخفي إطار المتصفح ويستغل الشاشة كلها.</p>
                </div>
                <Button variant="outline" onClick={toggleFullscreen}>
                  <Maximize2 className="h-4 w-4 ml-2" />
                  {fullscreen ? "إنهاء ملء الشاشة" : "ملء الشاشة"}
                </Button>
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="numbering">
          <Card>
            <CardHeader><CardTitle>بادئات الترقيم</CardTitle></CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-1">
                <Label>بادئة فواتير المبيعات</Label>
                <div className="flex items-center gap-2">
                  <Input value={form.invoicePrefix} onChange={e => setForm((f: any) => ({ ...f, invoicePrefix: e.target.value }))} className="w-24" />
                  <span className="text-muted-foreground text-sm">مثال: {form.invoicePrefix}-{new Date().getFullYear()}-000001</span>
                </div>
              </div>
              <div className="space-y-1">
                <Label>بادئة التسعيرات</Label>
                <div className="flex items-center gap-2">
                  <Input value={form.quotationPrefix} onChange={e => setForm((f: any) => ({ ...f, quotationPrefix: e.target.value }))} className="w-24" />
                  <span className="text-muted-foreground text-sm">مثال: {form.quotationPrefix}-{new Date().getFullYear()}-000001</span>
                </div>
              </div>
              <div className="space-y-1">
                <Label>بادئة فواتير المشتريات</Label>
                <div className="flex items-center gap-2">
                  <Input value={form.purchasePrefix} onChange={e => setForm((f: any) => ({ ...f, purchasePrefix: e.target.value }))} className="w-24" />
                  <span className="text-muted-foreground text-sm">مثال: {form.purchasePrefix}-{new Date().getFullYear()}-000001</span>
                </div>
              </div>
              <div className="bg-muted/50 p-3 rounded text-sm text-muted-foreground">
                <p>عداد الفواتير الحالي: {s?.invoiceCounter}</p>
                <p>عداد التسعيرات الحالي: {s?.quotationCounter}</p>
                <p>عداد المشتريات الحالي: {s?.purchaseCounter}</p>
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="backup" className="space-y-4">
          <Card>
            <CardHeader><CardTitle>النسخ الاحتياطي والاستعادة</CardTitle></CardHeader>
            <CardContent className="space-y-4">
              <div className="flex gap-3">
                <Button onClick={handleBackup} disabled={createBackup.isPending}>
                  <Download className="h-4 w-4 ml-2" />
                  {createBackup.isPending ? "جاري الإنشاء..." : "إنشاء نسخة احتياطية"}
                </Button>
              </div>
              {s?.lastBackupAt && (
                <p className="text-sm text-muted-foreground">آخر نسخة: {new Date(s.lastBackupAt).toLocaleString("ar-EG")}</p>
              )}
              <div>
                <h3 className="font-semibold mb-2">النسخ المتاحة</h3>
                <div className="space-y-2">
                  {(backups as any[])?.map((b: any) => (
                    <div key={b.filename} className="flex flex-wrap items-center justify-between gap-3 p-3 border rounded-lg bg-card">
                      <div className="flex min-w-0 items-center gap-3">
                        <HardDrive className="h-4 w-4 text-muted-foreground" />
                        <div className="min-w-0">
                          <p className="break-all text-sm font-medium">{b.filename}</p>
                          <p className="text-xs text-muted-foreground">{new Date(b.createdAt).toLocaleString("ar-EG")}</p>
                        </div>
                      </div>
                      <div className="flex items-center gap-3">
                        <span className="text-xs text-muted-foreground">{(b.size / 1024).toFixed(1)} KB</span>
                        <Button variant="outline" size="sm" onClick={() => triggerDownload(b.filename)}>
                          <Download className="h-3.5 w-3.5 ml-1" /> تنزيل
                        </Button>
                      </div>
                    </div>
                  ))}
                  {!(backups as any[])?.length && <p className="text-sm text-muted-foreground">لا توجد نسخ احتياطية</p>}
                </div>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader><CardTitle>نسخة على GitHub</CardTitle></CardHeader>
            <CardContent className="space-y-3">
              <p className="text-sm text-muted-foreground">
                بترفع نسخة <span className="font-medium">مشفّرة</span> من قاعدة البيانات على فرع
                <span className="font-mono"> {cloud?.branch || "db-backups"} </span>
                في ريبو GitHub خاص. تشمل المنتجات والفواتير والحسابات، ولا تشمل ملفات PDF أو إعدادات النسخ.
              </p>
              <p className="text-sm text-muted-foreground">
                {cloud?.hosted
                  ? `بعد الإعداد، السيرفر ينسخ تلقائيًا كل ${cloud.intervalHours} ساعة وهو شغال، حتى لو قفلت المتصفح. الإعدادات محفوظة على الـVolume وتستمر بعد كل Deploy.`
                  : cloud?.scheduler === "windows-task"
                    ? "على Windows تُسجّل مهمة يومية الساعة ١ ظهرًا عند حفظ الإعداد. الرفع متاح أيضًا من الزر ومع Stop POS.bat؛ يلزم تشغيل الجهاز واتصاله بالإنترنت."
                    : "الرفع اليدوي متاح هنا. على هذا الجهاز لا توجد جدولة تلقائية مدمجة؛ الجدولة تعمل على Railway أو عبر مهمة Windows."}
              </p>
              <div className="flex flex-wrap gap-2">
                <Button onClick={uploadToGithub} disabled={cloudBusy || !cloud?.configured}>
                  <CloudUpload className="h-4 w-4 ml-2" />
                  {cloudBusy ? "جاري الرفع..." : "رفع نسخة على GitHub الآن"}
                </Button>
                <Button variant="outline" disabled={cloudBusy} onClick={() => {
                  if (!showCloudForm) setCloudForm({ repo: cloud?.repo || "", token: "", password: "", confirm: "", intervalHours: cloud?.intervalHours || 6 });
                  setShowCloudForm((v) => !v);
                }}>
                  {cloud?.configured ? "تعديل الإعداد" : "إعداد GitHub (مرة واحدة)"}
                </Button>
              </div>
              <div className="rounded-md bg-muted/50 p-3 text-sm space-y-1">
                {cloud?.configured ? (
                  <>
                    <p>الريبو: <span className="font-mono">{cloud.repo}</span></p>
                    <p>آخر رفع ناجح: {cloud.lastUploadAt ? new Date(cloud.lastUploadAt).toLocaleString("ar-EG") : "لم تُرفع نسخة بعد"}</p>
                    <p>آخر تحقق ناجح: {cloud.lastVerifiedAt ? new Date(cloud.lastVerifiedAt).toLocaleString("ar-EG") : "لم يتم التحقق بعد"}</p>
                    {cloud.lastAttemptAt && <p>آخر محاولة: {new Date(cloud.lastAttemptAt).toLocaleString("ar-EG")}</p>}
                    {cloud.hosted && <p>الموعد التالي التقريبي: {cloud.lastError ? "إعادة محاولة خلال ٥ دقائق طالما السيرفر شغال" : cloud.nextBackupAt ? new Date(cloud.nextBackupAt).toLocaleString("ar-EG") : "خلال ٥ دقائق بعد الإعداد"}</p>}
                    {!!cloud.lastSizeBytes && <p>حجم آخر نسخة مشفّرة: {(cloud.lastSizeBytes / 1024 / 1024).toFixed(2)} MB</p>}
                    {cloud.overdue && <p className="text-amber-700">لا يوجد تحقق حديث من النسخة الخارجية؛ اضغط «رفع نسخة الآن» وراجع النتيجة.</p>}
                    {(cloud.repoSizeKiB ?? 0) >= 512 * 1024 && <p className="text-amber-700">حجم المستودع تجاوز ٥١٢ ميجابايت. النسخ تتراكم؛ خطط لتخزين أكبر مع الاحتفاظ بالنسخ القديمة.</p>}
                  </>
                ) : (
                  <p className="text-muted-foreground">لسه متعملش إعداد — اضغط "إعداد GitHub".</p>
                )}
                {cloud?.lastError && (
                  <p className="text-destructive text-xs break-all">
                    ⚠️ آخر محاولة فشلت ({cloud.lastErrorAt ? new Date(cloud.lastErrorAt).toLocaleString("ar-EG") : ""}): {cloud.lastError}
                  </p>
                )}
              </div>
              {cloudStatusError && <p className="text-destructive text-sm">تعذّر قراءة حالة النسخ؛ لا يمكن تأكيد الحماية حاليًا. حدّث الصفحة أو راجع اتصالك.</p>}
              <p className="text-xs text-muted-foreground">لو البيانات لم تتغيّر، نتحقق من النسخة الموجودة بدل رفع نسخة مكررة. GitHub مساحة احتياطية محدودة؛ النسخ القديمة لا تُحذف تلقائيًا.</p>
              {showCloudForm && (
                <div className="space-y-3 rounded-md border p-3">
                  <ul className="text-xs text-muted-foreground list-disc pr-4 space-y-1">
                    <li>أنشئ ريبو منفصلًا مثل pos-backups، واختر <span className="font-medium">Private</span> وفعّل Add a README. النظام يرفض الريبو العام.</li>
                    <li><a className="underline" href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noreferrer">إنشاء توكن GitHub</a>: اختر Only select repositories ← ريبو النسخ فقط ← Contents: Read and write. احفظ تاريخ انتهاء التوكن لتجديده.</li>
                    <li>كلمة سر التشفير: <span className="font-medium">اكتبها في مكان آمن</span> — من غيرها النسخ مش هتتفتح أبداً.</li>
                    <li>عند تغيير كلمة التشفير، احتفظ بالقديمة لفتح النسخ القديمة. التوكن وكلمة التشفير لا يظهران مجددًا في الشاشة.</li>
                  </ul>
                  <div className="space-y-1">
                    <Label htmlFor="backup-repo">الريبو (owner/name)</Label>
                    <Input id="backup-repo" dir="ltr" placeholder={cloud?.repo || cloud?.suggestedRepo || "owner/name"} value={cloudForm.repo}
                      onChange={(e) => setCloudForm({ ...cloudForm, repo: e.target.value })} />
                  </div>
                  {cloud?.hosted && <div className="space-y-1">
                    <Label>تكرار النسخ التلقائي</Label>
                    <Select value={String(cloudForm.intervalHours)} onValueChange={(value) => setCloudForm({ ...cloudForm, intervalHours: Number(value) })}>
                      <SelectTrigger aria-label="تكرار النسخ التلقائي"><SelectValue /></SelectTrigger>
                      <SelectContent>{[1, 6, 12, 24].map(hours => <SelectItem key={hours} value={String(hours)}>كل {hours} ساعة</SelectItem>)}</SelectContent>
                    </Select>
                    <p className="text-xs text-muted-foreground">الافتراضي كل ٦ ساعات؛ أي عمليات بعد آخر نسخة ناجحة قد تحتاج إعادة إدخال عند الاستعادة.</p>
                  </div>}
                  <div className="space-y-1">
                    <Label htmlFor="backup-token">التوكن{cloud?.configured && " (سيبه فاضي عشان يفضل القديم)"}</Label>
                    <Input id="backup-token" dir="ltr" type="password" autoComplete="off" value={cloudForm.token}
                      onChange={(e) => setCloudForm({ ...cloudForm, token: e.target.value })} />
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <div className="space-y-1">
                      <Label htmlFor="backup-password">كلمة سر التشفير{cloud?.configured && " (فاضي = القديمة)"}</Label>
                      <Input id="backup-password" dir="ltr" type="password" autoComplete="new-password" value={cloudForm.password}
                        onChange={(e) => setCloudForm({ ...cloudForm, password: e.target.value })} />
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor="backup-confirm">تأكيد كلمة السر</Label>
                      <Input id="backup-confirm" dir="ltr" type="password" autoComplete="new-password" value={cloudForm.confirm}
                        onChange={(e) => setCloudForm({ ...cloudForm, confirm: e.target.value })} />
                    </div>
                  </div>
                  <Button onClick={saveCloudConfig} disabled={cloudBusy}>{cloudBusy ? "جاري التحقق والرفع..." : "حفظ الإعداد ورفع نسخة"}</Button>
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader><CardTitle>مكان حفظ قاعدة البيانات</CardTitle></CardHeader>
            <CardContent className="space-y-3">
              <div className="rounded-md bg-muted/50 p-3 text-sm">
                <p className="font-medium">المكان الحالي لقاعدة البيانات:</p>
                <p className="font-mono text-xs break-all text-muted-foreground">{(dbInfo as any)?.dbPath || "..."}</p>
                <p className="mt-2 font-medium">مجلد النسخ الاحتياطية:</p>
                <p className="font-mono text-xs break-all text-muted-foreground">{(dbInfo as any)?.backupDir || "..."}</p>
              </div>
              {(dbInfo as any)?.hosted ? <p className="text-sm text-muted-foreground">البيانات محفوظة على وحدة تخزين دائمة في الاستضافة. تغيير المسار من هنا غير متاح.</p> : <div className="space-y-1">
                <Label>تغيير مكان حفظ البيانات (مسار مجلد)</Label>
                <div className="flex gap-2">
                  <Input placeholder="مثال: D:\POS-Data" value={newDataDir} onChange={e => setNewDataDir(e.target.value)} />
                  <Button variant="outline" onClick={() => browseFolder(setNewDataDir)}><FolderOpen className="h-4 w-4 ml-1" />تصفّح</Button>
                  <Button variant="outline" onClick={saveDataDir}>حفظ المكان</Button>
                </div>
                <p className="text-xs text-muted-foreground">
                  ⚠️ يتطلب إعادة تشغيل البرنامج. لو عندك بيانات قديمة، انقل ملف <span className="font-mono">store.db</span> للمكان الجديد قبل التشغيل.
                </p>
              </div>}
            </CardContent>
          </Card>

          <Card>
            <CardHeader><CardTitle>أرشفة الفواتير تلقائيًا (PDF)</CardTitle></CardHeader>
            <CardContent className="space-y-3">
              <p className="text-sm text-muted-foreground">
                لما تختار مجلد هنا، كل فاتورة (بيع / مشتريات / مرتجع / سحب عمولة) هتتحفظ تلقائيًا كملف PDF بداخله، منظّمة في فولدرات:
                <span className="font-medium"> العملاء</span> (فولدر لكل عميل)،
                <span className="font-medium"> الصنايعية</span> (إيصالات السحب)،
                <span className="font-medium"> المشتريات</span> (فواتير الشراء).
              </p>
              <div className="rounded-md bg-muted/50 p-3 text-sm">
                <p className="font-medium">مجلد الأرشفة الحالي:</p>
                <p className="font-mono text-xs break-all text-muted-foreground">{(dbInfo as any)?.archiveDir || "غير مفعّل"}</p>
              </div>
              {(dbInfo as any)?.hosted ? <p className="text-sm text-muted-foreground">الأرشفة مفعّلة على السيرفر، وليست على جهاز المحل. طباعة الفواتير من المتصفح تظل على طابعتك المحلية.</p> : <div className="space-y-1">
                <Label>مجلد حفظ الفواتير</Label>
                <div className="flex gap-2">
                  <Input placeholder="مثال: D:\POS-Invoices" value={newArchiveDir} onChange={e => setNewArchiveDir(e.target.value)} />
                  <Button variant="outline" onClick={() => browseFolder(setNewArchiveDir)}><FolderOpen className="h-4 w-4 ml-1" />تصفّح</Button>
                  <Button variant="outline" onClick={saveArchiveDir}>حفظ المكان</Button>
                </div>
                <p className="text-xs text-muted-foreground">✅ يُطبَّق فورًا — مش محتاج إعادة تشغيل. الفواتير القديمة متتأرشفش، بس اللي جاي.</p>
                {(dbInfo as any)?.pdfEngineAvailable === false && (
                  <p className="text-xs text-amber-600 dark:text-amber-400">⚠️ مفيش متصفّح (Edge/Chrome) متثبّت على الجهاز — مطلوب لإنشاء ملفات الـ PDF.</p>
                )}
              </div>}
            </CardContent>
          </Card>
        </TabsContent>

        {showUsersTab && (
          <TabsContent value="users">
            <UsersPage />
          </TabsContent>
        )}
      </Tabs>

      {/* The save button applies to the settings form only — hide it on the users tab. */}
      {tab !== "users" && (
        <Button size="lg" onClick={handleSave} disabled={updateSettings.isPending}>
          <Save className="h-4 w-4 ml-2" />
          حفظ الإعدادات
        </Button>
      )}
    </div>
  );
}

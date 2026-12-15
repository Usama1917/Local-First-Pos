import { useMemo, useState } from "react";
import { useGetProfitLog } from "@workspace/api-client-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Table } from "@/components/ui/table";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { formatCurrency, formatNumber } from "@/lib/format";
import { cn } from "@/lib/utils";
import { signedCurrency } from "@/components/invoice-profit-card";
import { ResponsiveContainer, BarChart, Bar, XAxis, YAxis, Tooltip, CartesianGrid, Cell } from "recharts";
import { Coins, History, AlertTriangle } from "lucide-react";

type Range = "all" | "year" | "month" | "week";
type Group = "day" | "month";

const pad = (n: number) => String(n).padStart(2, "0");
const iso = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

function rangeFrom(range: Range): string | undefined {
  const now = new Date();
  if (range === "year") return `${now.getFullYear()}-01-01`;
  if (range === "month") return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-01`;
  if (range === "week") return iso(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6));
  return undefined; // all: the server starts from the first day of use
}

const dayLabel = (d: string) =>
  new Date(`${d}T00:00:00`).toLocaleDateString("ar-EG", { weekday: "long", day: "numeric", month: "short", year: "numeric" });
const monthLabel = (m: string) =>
  new Date(`${m}-01T00:00:00`).toLocaleDateString("ar-EG", { month: "long", year: "numeric" });

const Money = ({ v, className }: { v: number; className?: string }) => (
  <span className={cn("whitespace-nowrap tabular-nums", v < 0 ? "text-destructive" : "text-emerald-600 dark:text-emerald-400", className)}>
    {signedCurrency(v)}
  </span>
);

/** Profit log: every day (or month) since the shop started, with totals and a chart. */
function ProfitLogDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const [range, setRange] = useState<Range>("all");
  const [group, setGroup] = useState<Group>("day");
  const params = { dateFrom: rangeFrom(range) };
  const { data, isLoading } = useGetProfitLog(params, { query: { enabled: open } as any });
  const log = data as any;
  const totals = log?.totals;

  const rows = useMemo(() => {
    const days: any[] = log?.days || [];
    if (group === "day") return days.map((d) => ({ ...d, key: d.date, label: dayLabel(d.date) }));
    const months = new Map<string, any>();
    for (const d of days) {
      const k = d.date.slice(0, 7);
      const m = months.get(k) || { key: k, label: monthLabel(k), invoiceCount: 0, revenue: 0, cost: 0, commission: 0, profit: 0, expenses: 0, netProfit: 0, zeroCostLines: 0 };
      for (const f of ["invoiceCount", "revenue", "cost", "commission", "profit", "expenses", "netProfit", "zeroCostLines"]) m[f] += d[f] || 0;
      months.set(k, m);
    }
    return [...months.values()].map((m) => ({ ...m, margin: m.revenue > 0 ? Math.round((m.profit / m.revenue) * 10000) / 100 : 0 }));
  }, [log, group]);

  // Oldest → newest for the chart; the table stays newest first.
  const chart = useMemo(() => [...rows].reverse().map((r) => ({ name: r.key, profit: Math.round(r.netProfit * 100) / 100 })), [rows]);

  const ranges: [Range, string][] = [["all", "من أول يوم"], ["year", "السنة دي"], ["month", "الشهر ده"], ["week", "آخر 7 أيام"]];
  const groups: [Group, string][] = [["day", "يومي"], ["month", "شهري"]];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] w-[96vw] max-w-5xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><History className="h-5 w-5" />سجل الأرباح</DialogTitle>
        </DialogHeader>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-1 rounded-lg bg-muted p-1">
            {ranges.map(([k, label]) => (
              <Button key={k} size="sm" variant={range === k ? "default" : "ghost"} className="h-8" onClick={() => setRange(k)}>{label}</Button>
            ))}
          </div>
          <div className="flex gap-1 rounded-lg bg-muted p-1">
            {groups.map(([k, label]) => (
              <Button key={k} size="sm" variant={group === k ? "default" : "ghost"} className="h-8" onClick={() => setGroup(k)}>{label}</Button>
            ))}
          </div>
        </div>
        {log?.firstDate && range === "all" && (
          <p className="text-xs text-muted-foreground">من أول يوم استخدام: {dayLabel(log.firstDate)}</p>
        )}

        {isLoading || !totals ? (
          <div className="p-8 text-center text-muted-foreground">جاري الحساب...</div>
        ) : (
          <>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div className="rounded-lg border p-3">
                <p className="text-xs text-muted-foreground">المبيعات</p>
                <p className="text-lg font-bold tabular-nums">{formatCurrency(totals.revenue)}</p>
                <p className="text-xs text-muted-foreground">{formatNumber(totals.invoiceCount)} فاتورة في {formatNumber(totals.dayCount)} يوم</p>
              </div>
              <div className="rounded-lg border p-3">
                <p className="text-xs text-muted-foreground">صافي ربح المبيعات</p>
                <p className="text-lg font-bold"><Money v={totals.profit} /></p>
                <p className="text-xs text-muted-foreground">نسبة الربح {totals.margin}% — بعد التكلفة والعمولة</p>
              </div>
              <div className="rounded-lg border p-3">
                <p className="text-xs text-muted-foreground">المصروفات</p>
                <p className="text-lg font-bold tabular-nums">{formatCurrency(totals.expenses)}</p>
                <p className="text-xs text-muted-foreground">مرتبات، إيجار، وغيره</p>
              </div>
              <div className="rounded-lg border border-primary/40 bg-primary/5 p-3">
                <p className="text-xs text-muted-foreground">الصافي بعد المصروفات</p>
                <p className="text-lg font-bold"><Money v={totals.netProfit} /></p>
                <p className="text-xs text-muted-foreground">اللي فاضل فعلاً في الفترة</p>
              </div>
            </div>

            {chart.length > 1 && (
              <div className="h-48 w-full" dir="ltr">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={chart} margin={{ top: 8, right: 8, left: 8, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" vertical={false} className="stroke-muted" />
                    <XAxis dataKey="name" tick={{ fontSize: 11 }} minTickGap={24} />
                    <YAxis tick={{ fontSize: 11 }} width={56} />
                    <Tooltip formatter={(v: any) => [formatCurrency(Number(v)), "الصافي بعد المصروفات"]} />
                    <Bar dataKey="profit" radius={[3, 3, 0, 0]}>
                      {chart.map((c) => (
                        <Cell key={c.name} fill={c.profit < 0 ? "hsl(var(--destructive))" : "hsl(160 84% 39%)"} />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}

            <Table className="w-full text-sm">
              <thead className="bg-muted/50">
                <tr className="text-right">
                  <th className="p-2.5">{group === "day" ? "اليوم" : "الشهر"}</th>
                  <th className="p-2.5 text-center">فواتير</th>
                  <th className="p-2.5 text-left">المبيعات</th>
                  <th className="p-2.5 text-left">التكلفة</th>
                  <th className="p-2.5 text-left">العمولة</th>
                  <th className="p-2.5 text-left">صافي ربح المبيعات</th>
                  <th className="p-2.5 text-left">المصروفات</th>
                  <th className="p-2.5 text-left">بعد المصروفات</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.key} className="border-b nav-hover">
                    <td className="p-2.5 whitespace-nowrap">
                      {r.label}
                      {r.zeroCostLines > 0 && (
                        <span title={`${r.zeroCostLines} صنف من غير تكلفة — الربح ممكن يكون أقل`}>
                          <AlertTriangle className="mr-1 inline h-3 w-3 text-amber-600" />
                        </span>
                      )}
                    </td>
                    <td className="p-2.5 text-center tabular-nums">{formatNumber(r.invoiceCount)}</td>
                    <td className="p-2.5 text-left tabular-nums">{formatCurrency(r.revenue)}</td>
                    <td className="p-2.5 text-left tabular-nums text-muted-foreground">{formatCurrency(r.cost)}</td>
                    <td className="p-2.5 text-left tabular-nums text-muted-foreground">{r.commission ? formatCurrency(r.commission) : "—"}</td>
                    <td className="p-2.5 text-left whitespace-nowrap">
                      <Money v={r.profit} className="font-semibold" />
                      <span className="mr-1 text-[11px] text-muted-foreground" dir="ltr">{r.margin}%</span>
                    </td>
                    <td className="p-2.5 text-left tabular-nums text-muted-foreground">{r.expenses ? formatCurrency(r.expenses) : "—"}</td>
                    <td className="p-2.5 text-left whitespace-nowrap"><Money v={r.netProfit} className="font-bold" /></td>
                  </tr>
                ))}
                {rows.length === 0 && (
                  <tr><td colSpan={8} className="p-8 text-center text-muted-foreground">لا توجد مبيعات أو مصروفات في الفترة دي</td></tr>
                )}
              </tbody>
            </Table>
            {totals.zeroCostLines > 0 && (
              <p className="flex items-center gap-1.5 text-xs text-amber-700 dark:text-amber-400">
                <AlertTriangle className="h-3.5 w-3.5" />
                فيه {formatNumber(totals.zeroCostLines)} صنف مباع من غير تكلفة مسجّلة — الربح ظاهر أعلى من الحقيقي. سجّل التكلفة من صفحة المنتجات.
              </p>
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** Dashboard tile: today's net profit, with a button that opens the full profit log. */
export function TodayProfitCard({ summary, loading }: { summary: any; loading: boolean }) {
  const [open, setOpen] = useState(false);
  const profit = Number(summary?.todayProfit) || 0;
  const expenses = Number(summary?.todayExpenses) || 0;
  return (
    <>
      <Card className="border-emerald-500/30">
        <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
          <CardTitle className="flex items-center gap-1.5 text-sm font-medium">
            <Coins className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
            أرباح اليوم
          </CardTitle>
          <Button
            variant="outline"
            size="sm"
            className="h-7 gap-1 px-2 text-xs"
            onClick={() => setOpen(true)}
            title="سجل الأرباح لكل يوم من أول يوم استخدام"
          >
            <History className="h-3.5 w-3.5" />
            السجل
          </Button>
        </CardHeader>
        <CardContent>
          <div className="flex items-baseline gap-2">
            <span className="text-2xl font-bold">{loading ? "..." : <Money v={profit} />}</span>
            {!loading && Number(summary?.todaySales) > 0 && (
              <span dir="ltr" className={cn("rounded-md px-1.5 py-0.5 text-xs font-semibold", profit < 0 ? "bg-destructive/10 text-destructive" : "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400")}>
                {summary?.todayProfitMargin ?? 0}%
              </span>
            )}
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            {expenses > 0
              ? <>بعد مصروفات اليوم ({formatCurrency(expenses)}): <Money v={Number(summary?.todayNetProfit) || 0} className="font-semibold" /></>
              : "بعد خصم التكلفة وعمولة الصنايعي"}
          </p>
          {Number(summary?.todayZeroCostLines) > 0 && (
            <p className="mt-1 flex items-center gap-1 text-[11px] text-amber-700 dark:text-amber-400">
              <AlertTriangle className="h-3 w-3" /> أصناف من غير تكلفة — الربح الحقيقي أقل
            </p>
          )}
        </CardContent>
      </Card>
      <ProfitLogDialog open={open} onOpenChange={setOpen} />
    </>
  );
}

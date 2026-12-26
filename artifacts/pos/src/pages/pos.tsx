import { Table } from "@/components/ui/table";
import { useState, useEffect, useCallback, useRef } from "react";
import { useSearch, useLocation } from "wouter";
import {
  useSearchProducts,
  getSearchProductsQueryKey,
  useCreateSalesInvoice,
  useFinalizeSalesInvoice,
  useAmendSalesInvoice,
  useGetSalesInvoice,
  getGetSalesInvoiceQueryKey,
  useListCustomers,
  useListCraftsmen,
  useSaveDraft,
  useGetDraft,
  useDeleteDraft,
  getProduct,
  getSalesInvoice,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { NumericInput } from "@/components/ui/numeric-input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { formatCurrency } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useBarcodeScanner, findProductByCode } from "@/hooks/use-barcode-scanner";
import { useListKeyboardNav } from "@/hooks/use-list-keyboard-nav";
import { useHotkeys, type Hotkey } from "@/hooks/use-hotkeys";
import { ShortcutHintBar } from "@/components/shortcut-hint-bar";
import { InvoiceProfitCard } from "@/components/invoice-profit-card";
import { dropDraft } from "@/hooks/use-draft-autosave";
import { beep } from "@/lib/feedback";
import { Search, Plus, Minus, Trash2, ShoppingCart, CheckCircle, X, Package, AlertTriangle, Pencil } from "lucide-react";
import { toast } from "sonner";

interface CartItem {
  productId: number;
  productName: string;
  sku: string;
  sellingPrice: number;
  minSellingPrice: number;
  /** The product's own selling price, shown when the cashier sells at another one. */
  basePrice?: number;
  soldByWeight: number;
  quantity: number;
  discount: number;
  /** What the cashier typed in «خصم %». Absent on old drafts/amended lines (derived from `discount`). */
  discountPercent?: number;
  total: number;
  /** Unit cost for the internal profit card. Missing on drafts saved before it existed. */
  cost?: number | null;
}

const r2 = (n: number) => Math.round(n * 100) / 100;

/** The line discount as a % of qty × price (negative = surcharge). 0 when the product has no price. */
function linePercent(i: CartItem): number {
  if (i.discountPercent !== undefined) return i.discountPercent;
  const gross = i.quantity * i.sellingPrice;
  return gross > 0 ? (i.discount / gross) * 100 : 0;
}

/**
 * Change a line's quantity keeping its discount %. The discount is stored and sent
 * as an amount, so it is recomputed here. A product with no price has nothing to
 * take a % of: its amount (typed through the line total) stays as is.
 */
function withQuantity(i: CartItem, quantity: number): CartItem {
  const gross = quantity * i.sellingPrice;
  const discount = gross > 0 ? Math.min(r2((gross * linePercent(i)) / 100), gross) : i.discount;
  return { ...i, quantity, discount, total: gross - discount };
}

/** How «خصم الفاتورة» is typed. It is always stored and sent as an amount. */
type DiscountMode = "amount" | "percent";
const DISCOUNT_MODE_KEY = "pos_invoice_discount_mode";
/** The cashier's last choice on this device (amount until they pick %). */
const preferredDiscountMode = (): DiscountMode => {
  try { return localStorage.getItem(DISCOUNT_MODE_KEY) === "percent" ? "percent" : "amount"; } catch { return "amount"; }
};

export default function POSPage() {
  const [searchQuery, setSearchQuery] = useState("");
  const [cart, setCart] = useState<CartItem[]>([]);
  const [customerId, setCustomerId] = useState<string>("");
  const [craftsmanId, setCraftsmanId] = useState<string>("");
  const [discountMode, setDiscountMode] = useState<DiscountMode>(preferredDiscountMode);
  const [discountValue, setDiscountValue] = useState(0); // as typed: EGP or %, per discountMode
  const [paymentType, setPaymentType] = useState<"cash" | "credit" | "partial">("cash");
  const [paidAmount, setPaidAmount] = useState<string>("");
  const [notes, setNotes] = useState("");
  const [showFinalizeDialog, setShowFinalizeDialog] = useState(false);
  const [showDraftDialog, setShowDraftDialog] = useState(false);
  const [draftData, setDraftData] = useState<any>(null);
  const lastSave = useRef<Promise<unknown>>(Promise.resolve());
  // One submit at a time: a held Ctrl+Enter would otherwise record the sale again and again.
  const submitting = useRef(false);
  // Created but not confirmed finalized (the reply was lost): a retry finishes this one
  // instead of selling the same cart twice.
  const pendingSale = useRef<{ key: string; inv: any } | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  // Amend mode: /pos?amend=<invoiceId> re-opens a closed invoice here with all its
  // details so it can be corrected freely. Saving supersedes the original rather
  // than mutating it (see POST /sales/:id/amend). The param stays in the URL while
  // editing so a refresh resumes the amendment instead of dropping it.
  const searchString = useSearch();
  const [, setLocation] = useLocation();
  const amendId = Number(new URLSearchParams(searchString).get("amend")) || 0;
  const [settlement, setSettlement] = useState<"cash" | "account">("cash");
  const amendLoaded = useRef(0);

  const qc = useQueryClient();
  const { data: amendSource } = useGetSalesInvoice(amendId, {
    query: { enabled: amendId > 0, queryKey: getGetSalesInvoiceQueryKey(amendId) },
  });
  const original: any = amendId ? amendSource : null;
  const amendInvoice = useAmendSalesInvoice();
  const { data: searchResults, isFetching: searching, isError: searchFailed } = useSearchProducts({ q: searchQuery }, { query: { enabled: searchQuery.length >= 1, queryKey: getSearchProductsQueryKey({ q: searchQuery }) } });
  // Only active customers/craftsmen are selectable (archived ones are hidden).
  const { data: customersData } = useListCustomers({ isActive: true });
  const { data: craftsmenData } = useListCraftsmen({ isActive: true });
  const createInvoice = useCreateSalesInvoice();
  const finalizeInvoice = useFinalizeSalesInvoice();
  const saveDraft = useSaveDraft();
  const deleteDraft = useDeleteDraft();
  const { data: existingDraft } = useGetDraft("sales_invoice", "new");

  // Load the invoice being amended into the cart, once. Guarded by id so a
  // background refetch can't wipe out edits already made on this screen.
  useEffect(() => {
    if (!original || amendLoaded.current === original.id) return;
    amendLoaded.current = original.id;
    setCart((original.items || []).map((it: any) => ({
      productId: it.productId,
      productName: it.productName,
      sku: it.sku || "",
      // The line's own price is what was actually charged — not today's list price.
      sellingPrice: it.unitPrice,
      minSellingPrice: it.minSellingPrice || 0,
      soldByWeight: it.soldByWeight ? 1 : 0,
      quantity: it.quantity,
      discount: it.discount || 0,
      total: it.total,
      cost: it.costAtSale ?? null,
    })));
    setCustomerId(original.customerId ? String(original.customerId) : "");
    setCraftsmanId(original.craftsmanId ? String(original.craftsmanId) : "");
    setDiscountMode("amount"); // invoices keep the amount only
    setDiscountValue(original.discount || 0);
    setNotes(original.notes || "");
    // An invoice that already carried a balance most likely settles on account again.
    setSettlement(original.customerId && original.remainingAmount > 0.005 ? "account" : "cash");
  }, [original]);

  useEffect(() => {
    // Held drafts belong to the "new sale" flow — never offer one over an amendment.
    if (amendId) return;
    if (existingDraft && cart.length === 0) {
      try {
        const parsed = JSON.parse(existingDraft.data);
        if (parsed?.cart?.length > 0) {
          setDraftData(parsed);
          setShowDraftDialog(true);
        }
      } catch {}
    }
  }, [existingDraft, amendId]);

  const subtotal = cart.reduce((s, i) => s + i.total, 0);
  // A % follows the cart as items are added; an amount stays as typed.
  const invoiceDiscount = discountMode === "percent" ? r2((subtotal * discountValue) / 100) : discountValue;

  const changeDiscountMode = (mode: DiscountMode) => {
    setDiscountMode(mode);
    // An amount over 100 is no percentage — start from 0 rather than give everything away.
    setDiscountValue((v) => (mode === "percent" ? (v > 100 ? 0 : v) : Math.min(v, subtotal)));
    try { localStorage.setItem(DISCOUNT_MODE_KEY, mode); } catch { /* the choice just isn't remembered */ }
  };

  const autoSave = useCallback(() => {
    // Autosaving an amendment would overwrite an unrelated held new-sale draft.
    if (amendId) return;
    if (cart.length === 0) return;
    lastSave.current = saveDraft.mutateAsync({
      data: {
        type: "sales_invoice",
        entityId: "new",
        data: JSON.stringify({ cart, customerId, craftsmanId, invoiceDiscount, discountMode, discountValue, paymentType, paidAmount, notes }),
      },
    }).catch(() => {});
  }, [cart, customerId, craftsmanId, invoiceDiscount, discountMode, discountValue, paymentType, paidAmount, notes, amendId]);

  useEffect(() => {
    const timer = setTimeout(autoSave, 2000);
    return () => clearTimeout(timer);
  }, [autoSave]);

  // Clamp so an over-discount (or a stale discount after items were removed) can
  // never make the total negative and fabricate customer credit/debt.
  const total = Math.max(0, subtotal - invoiceDiscount);

  const addToCart = (product: any) => {
    setCart(prev => {
      const existing = prev.find(i => i.productId === product.id);
      if (existing) {
        return prev.map(i => i.productId === product.id
          ? withQuantity(i, i.quantity + 1)
          : i
        );
      }
      return [...prev, {
        productId: product.id,
        productName: product.nameAr,
        sku: product.sku,
        sellingPrice: product.sellingPrice,
        minSellingPrice: product.minSellingPrice || 0,
        basePrice: product.sellingPrice,
        soldByWeight: product.soldByWeight ? 1 : 0,
        quantity: 1,
        discount: 0,
        total: product.sellingPrice,
        cost: product.trueCost ?? null,
      }];
    });
    setSearchQuery("");
    beep("add"); // one confirming blip for every add path (click, Enter, scan)
  };

  // Keyboard navigation for the search results (Arrow Up/Down + Enter).
  const productResults: any[] = searchQuery && Array.isArray(searchResults) ? searchResults : [];
  const { activeIndex, onKeyDown: onSearchKeyDown, getItemProps } = useListKeyboardNav<any>({
    items: productResults,
    onSelect: addToCart,
    resetKey: searchQuery,
  });

  // Hardware laser scanner: scan a product barcode anywhere on the page → adds it to the cart.
  useBarcodeScanner(
    async (code) => {
      const p = await findProductByCode(code);
      if (p) addToCart(p);
      else { beep("error"); toast.error(`منتج غير موجود بالباركود: ${code}`); }
    },
    { enabled: !showFinalizeDialog && !showDraftDialog, restoreField: true },
  );

  const updateQty = (idx: number, delta: number) => {
    setCart(prev => prev.map((item, i) => {
      if (i !== idx) return item;
      // By-piece products stay integer (floor 1); by-weight can go fractional.
      const floor = item.soldByWeight ? 0.5 : 1;
      const qty = Math.max(floor, item.quantity + delta);
      return withQuantity(item, qty);
    }));
  };

  // Set an exact quantity (typed) — by-weight products allow fractional; by-piece
  // rounds to whole units. Used by the editable quantity field.
  const setQty = (idx: number, raw: number) => {
    setCart(prev => prev.map((item, i) => {
      if (i !== idx) return item;
      const floor = item.soldByWeight ? 0.001 : 1;
      let qty = item.soldByWeight ? raw : Math.round(raw);
      if (!(qty >= floor)) qty = floor;
      return withQuantity(item, qty);
    }));
  };

  // The discount is typed as a %. A NEGATIVE % is a surcharge (adds to the line);
  // capped at 100% so the line total can never go below zero.
  const updateDiscountPercent = (idx: number, percent: number) => {
    setCart(prev => prev.map((item, i) => (
      i !== idx ? item : withQuantity({ ...item, discountPercent: Math.min(percent, 100) }, item.quantity)
    )));
  };

  // Sell at any unit price. The line keeps its discount %; an amount that was typed
  // over a zero price (see withQuantity) is dropped, the new price replaces it.
  const updateUnitPrice = (idx: number, raw: number) => {
    setCart(prev => prev.map((item, i) => {
      if (i !== idx) return item;
      const discountPercent = item.sellingPrice > 0 ? linePercent(item) : item.discountPercent ?? 0;
      return withQuantity({ ...item, sellingPrice: r2(Math.max(0, raw)), discount: 0, discountPercent }, item.quantity);
    }));
  };

  // Editing the line total directly back-computes the discount (negative = surcharge).
  // Re-derive total from the rounded discount (the server's exact formula) so the
  // cart total is bit-identical to the backend and a cash sale settles to remaining 0.
  const updateLineTotal = (idx: number, t: number) => {
    setCart(prev => prev.map((item, i) => {
      if (i !== idx) return item;
      const gross = item.quantity * item.sellingPrice;
      const d = Math.round((gross - Math.max(0, t)) * 100) / 100;
      return { ...item, discount: d, discountPercent: gross > 0 ? (d / gross) * 100 : undefined, total: Math.max(0, gross - d) };
    }));
  };

  const removeItem = (idx: number) => setCart(prev => prev.filter((_, i) => i !== idx));

  const discardDraft = () =>
    dropDraft(qc, "sales_invoice", "new", lastSave.current, () => deleteDraft.mutateAsync({ type: "sales_invoice", entityId: "new" }));

  const clearCart = async () => {
    pendingSale.current = null;
    setCart([]);
    setCustomerId("");
    setCraftsmanId("");
    setDiscountMode(preferredDiscountMode());
    setDiscountValue(0);
    setPaymentType("cash");
    setPaidAmount("");
    setNotes("");
    // Only the new-sale flow owns the held draft; an amendment must leave it alone.
    if (!amendId) await discardDraft();
  };

  // Money already collected on the original follows the customer to the corrected
  // invoice, so this is what actually changes hands now: > 0 the customer pays the
  // difference, < 0 the shop refunds it.
  const alreadyPaid = original?.paidAmount || 0;
  const difference = Math.round((total - alreadyPaid) * 100) / 100;
  // A leftover balance needs a named customer to hang it on.
  const canSettleOnAccount = !!customerId;

  const exitAmend = () => {
    amendLoaded.current = 0;
    clearCart();
    setLocation("/sales");
  };

  const handleAmend = async () => {
    if (cart.length === 0) { toast.error("السلة فارغة"); return; }
    if (settlement === "account" && !canSettleOnAccount) {
      toast.error("التسوية على الحساب تحتاج عميل مسجّل — اختر العميل أو سوِّ الفرق نقدي");
      return;
    }
    if (submitting.current) return;
    submitting.current = true;
    try {
      const inv = await amendInvoice.mutateAsync({
        id: original.id,
        data: {
          customerId: customerId ? Number(customerId) : undefined,
          craftsmanId: craftsmanId ? Number(craftsmanId) : undefined,
          discount: invoiceDiscount,
          notes: notes || undefined,
          settlement,
          items: cart.map(i => ({ productId: i.productId, quantity: i.quantity, unitPrice: i.sellingPrice, discount: i.discount })),
        },
      });
      // Stock, debt, commission, reports and the invoices list all moved.
      qc.invalidateQueries();
      beep("success");
      toast.success(`تم تعديل ${original.serial} — الفاتورة السارية الآن ${(inv as any).serial}`);
      setShowFinalizeDialog(false);
      amendLoaded.current = 0;
      clearCart();
      setLocation(`/sales?open=${(inv as any).id}`);
    } catch (e: any) {
      beep("error");
      toast.error(e.message || "خطأ أثناء تعديل الفاتورة");
    } finally {
      submitting.current = false;
    }
  };

  const handleFinalize = async () => {
    if (cart.length === 0) { toast.error("السلة فارغة"); return; }
    const fp = paymentType === "cash" ? total : paymentType === "credit" ? 0 : parseFloat(paidAmount) || 0;
    if (submitting.current) return;
    submitting.current = true;
    const data = {
      customerId: customerId ? Number(customerId) : undefined,
      craftsmanId: craftsmanId ? Number(craftsmanId) : undefined,
      paymentType,
      paidAmount: fp,
      discount: invoiceDiscount,
      notes: notes || undefined,
      items: cart.map(i => ({ productId: i.productId, quantity: i.quantity, unitPrice: i.sellingPrice, discount: i.discount })),
    };
    try {
      const key = JSON.stringify(data);
      const retry = pendingSale.current?.key === key;
      const inv = retry ? pendingSale.current!.inv : await createInvoice.mutateAsync({ data });
      pendingSale.current = { key, inv };
      if (!retry || (await getSalesInvoice(inv.id)).status === "draft") {
        await finalizeInvoice.mutateAsync({ id: inv.id, data: { paymentType, paidAmount: fp } });
      }
      beep("success");
      toast.success(`تم إنشاء الفاتورة ${inv.serial} بنجاح`);
      setShowFinalizeDialog(false);
      await clearCart();
      // Stock, customer debt and dashboard all just changed — refresh caches so the
      // next search/customer view isn't stale for up to 30s.
      qc.invalidateQueries();
    } catch (e: any) {
      beep("error");
      toast.error(e.message || "خطأ أثناء إنشاء الفاتورة");
    } finally {
      submitting.current = false;
    }
  };

  const restoreDraft = () => {
    if (!draftData) return;
    setCart(draftData.cart || []);
    setCustomerId(draftData.customerId || "");
    setCraftsmanId(draftData.craftsmanId || "");
    // Drafts saved before the %/amount switch carry the amount only.
    setDiscountMode(draftData.discountMode === "percent" ? "percent" : "amount");
    setDiscountValue(draftData.discountValue ?? draftData.invoiceDiscount ?? 0);
    setPaymentType(draftData.paymentType || "cash");
    setPaidAmount(draftData.paidAmount || "");
    setNotes(draftData.notes || "");
    setShowDraftDialog(false);
    toast.success("تم استعادة المسودة");
  };

  const customers = customersData?.items || [];
  const craftsmen = craftsmenData?.items || [];

  // Internal profit of this invoice — same formula the server stores per invoice:
  // total − cost of goods − craftsman commission (shown on screen only, never printed).
  // Lines restored from a draft saved before costs were tracked carry no cost —
  // look the product up once so the profit isn't shown as the whole total.
  const missingIds = cart.filter((i) => i.cost == null).map((i) => i.productId).join(",");
  useEffect(() => {
    if (!missingIds) return;
    let alive = true;
    const ids = [...new Set(missingIds.split(",").map(Number))];
    Promise.all(ids.map((id) => getProduct(id).then((p: any) => [id, Number(p?.trueCost) || 0] as const).catch(() => [id, 0] as const)))
      .then((pairs) => {
        if (!alive) return;
        const costs = new Map(pairs);
        setCart((prev) => prev.map((i) => (i.cost == null && costs.has(i.productId) ? { ...i, cost: costs.get(i.productId) } : i)));
      });
    return () => { alive = false; };
  }, [missingIds]);

  const costTotal = cart.reduce((s, i) => s + i.quantity * (i.cost || 0), 0);
  const missingCost = cart.filter((i) => i.cost != null && !(Number(i.cost) > 0)).length;
  const commissionPct = Number((craftsmen as any[]).find((c) => String(c.id) === craftsmanId)?.commissionPercent) || 0;
  const commission = (total * commissionPct) / 100;

  // Cross-platform cashier shortcuts. "mod" = ⌘ on macOS / Ctrl on Windows, so
  // every binding works on both the dev Mac and the shop PC. Modifier + F-key
  // combos fire even while a field is focused; plain "/" only when not typing.
  const openFinalize = () => {
    if (showFinalizeDialog || showDraftDialog) return;
    if (cart.length === 0) { beep("warn"); toast.info("السلة فارغة"); return; }
    setShowFinalizeDialog(true);
  };
  const hotkeys: Hotkey[] = [
    { combo: "mod+k", label: "بحث", allowInInput: true, run: () => searchRef.current?.focus() },
    { combo: "/", label: "بحث", run: () => searchRef.current?.focus() },
    { combo: "f2", label: original ? "حفظ التعديل" : "إنهاء الفاتورة", allowInInput: true, run: openFinalize },
    { combo: "mod+enter", label: "تأكيد", allowInInput: true, run: () => { if (showFinalizeDialog) { original ? handleAmend() : handleFinalize(); } else openFinalize(); } },
    { combo: "mod+backspace", label: "مسح السلة", allowInInput: true, run: () => { if (cart.length) { clearCart(); beep("warn"); } } },
  ];
  useHotkeys(hotkeys);

  const shortcutHints = [
    { combo: "mod+k", label: "بحث" },
    { combo: "f2", label: "إنهاء" },
    { combo: "mod+enter", label: "تأكيد الدفع" },
    { combo: "mod+backspace", label: "مسح السلة" },
  ];

  return (
    <div className="pos-workspace flex flex-col gap-4 lg:h-[calc(100dvh-7rem)] lg:flex-row">
      <Dialog open={showDraftDialog} onOpenChange={setShowDraftDialog}>
        <DialogContent>
          <DialogHeader><DialogTitle>مسودة غير مكتملة</DialogTitle></DialogHeader>
          <p className="text-muted-foreground">تم العثور على مسودة غير مكتملة. هل تريد استكمالها أم حذفها؟</p>
          <DialogFooter className="flex gap-2">
            <Button onClick={restoreDraft}>استكمال المسودة</Button>
            <Button variant="outline" onClick={() => { void discardDraft(); setShowDraftDialog(false); }}>حذف وبدء جديد</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={showFinalizeDialog} onOpenChange={setShowFinalizeDialog}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>{original ? `تعديل الفاتورة ${original.serial}` : "إنهاء الفاتورة"}</DialogTitle></DialogHeader>
          <div className="space-y-4">
            <div className="bg-muted/50 p-4 rounded-lg space-y-1">
              <div className="flex justify-between text-sm"><span>الإجمالي الفرعي:</span><span>{formatCurrency(subtotal)}</span></div>
              <div className="flex justify-between text-sm"><span>الخصم{discountMode === "percent" && discountValue ? ` (${discountValue}%)` : ""}:</span><span>- {formatCurrency(invoiceDiscount)}</span></div>
              <div className="flex justify-between font-bold text-lg border-t pt-2"><span>الإجمالي:</span><span className="text-primary">{formatCurrency(total)}</span></div>
            </div>

            {original ? (
              /* Amend: what changed, and where the difference goes. */
              <>
                <div className="rounded-lg border p-4 space-y-1 text-sm">
                  <div className="flex justify-between text-muted-foreground"><span>إجمالي الفاتورة الأصلية:</span><span>{formatCurrency(original.total)}</span></div>
                  <div className="flex justify-between text-muted-foreground"><span>المدفوع فعلاً:</span><span>{formatCurrency(alreadyPaid)}</span></div>
                  <div className="flex justify-between"><span>الإجمالي بعد التعديل:</span><span className="font-semibold">{formatCurrency(total)}</span></div>
                  <div className="flex justify-between border-t pt-2 font-bold">
                    {difference > 0.005 ? (
                      <><span className="text-destructive">مطلوب من العميل:</span><span className="text-destructive">{formatCurrency(difference)}</span></>
                    ) : difference < -0.005 ? (
                      <><span className="text-emerald-600 dark:text-emerald-400">يُرد للعميل:</span><span className="text-emerald-600 dark:text-emerald-400">{formatCurrency(-difference)}</span></>
                    ) : (
                      <><span>لا يوجد فرق مالي</span><span>—</span></>
                    )}
                  </div>
                </div>

                {Math.abs(difference) > 0.005 && (
                  <div className="space-y-2">
                    <Label>تسوية الفرق</Label>
                    <Select value={settlement} onValueChange={(v: any) => setSettlement(v)}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="cash">{difference > 0 ? "استلمت الفرق نقدي الآن" : "رديت الفرق نقدي الآن"}</SelectItem>
                        <SelectItem value="account" disabled={!canSettleOnAccount}>
                          على حساب العميل{!canSettleOnAccount && " (يحتاج عميل مسجّل)"}
                        </SelectItem>
                      </SelectContent>
                    </Select>
                    <p className="text-xs text-muted-foreground">
                      {settlement === "cash"
                        ? "الفاتورة الجديدة هتطلع مسددة بالكامل."
                        : difference > 0
                          ? "الفرق هيتضاف على مديونية العميل."
                          : "الفرق هيتحسب رصيد للعميل (ينقص مديونيته)."}
                    </p>
                  </div>
                )}

                <p className="text-xs text-muted-foreground border-t pt-3">
                  الفاتورة {original.serial} هتتقفل كـ «معدّلة» وتفضل في السجل، وهتتعمل فاتورة جديدة بالبنود دي.
                  المخزون والعمولة هيتعاد حسابهم على الفاتورة الجديدة.
                </p>
              </>
            ) : (
              <>
                <div className="space-y-2">
                  <Label>طريقة الدفع</Label>
                  <Select value={paymentType} onValueChange={(v: any) => setPaymentType(v)}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="cash">نقدي</SelectItem>
                      <SelectItem value="credit">آجل</SelectItem>
                      <SelectItem value="partial">جزئي</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                {paymentType === "partial" && (
                  <div className="space-y-2">
                    <Label>المبلغ المدفوع</Label>
                    <Input type="number" value={paidAmount} onChange={e => setPaidAmount(e.target.value)} placeholder="0.00" />
                    <p className="text-xs text-muted-foreground">المتبقي: {formatCurrency(total - parseFloat(paidAmount || "0"))}</p>
                  </div>
                )}
              </>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowFinalizeDialog(false)}>إلغاء</Button>
            {original ? (
              <Button onClick={handleAmend} disabled={amendInvoice.isPending}>
                <CheckCircle className="h-4 w-4 ml-2" />
                {amendInvoice.isPending ? "جاري الحفظ..." : "حفظ التعديل"}
              </Button>
            ) : (
              <Button onClick={handleFinalize} disabled={createInvoice.isPending || finalizeInvoice.isPending}>
                <CheckCircle className="h-4 w-4 ml-2" />
                {createInvoice.isPending || finalizeInvoice.isPending ? "جاري الإنشاء..." : "إنهاء الفاتورة"}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Search Panel */}
      <div className="w-full min-w-0 flex flex-col gap-3 lg:w-72 lg:shrink-0 xl:w-80">
        <Card>
          <CardContent className="p-3">
            <div className="relative">
              <Search className="absolute right-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input
                ref={searchRef}
                className="pr-9"
                placeholder="ابحث بالاسم أو الكود أو الباركود..."
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                onKeyDown={onSearchKeyDown}
                autoFocus={window.matchMedia("(min-width: 1024px) and (pointer: fine)").matches}
              />
            </div>
          </CardContent>
        </Card>
        <div className="max-h-60 overflow-y-auto space-y-2 lg:max-h-none lg:flex-1">
          {productResults.map((p: any, i: number) => (
            <Card
              key={p.id}
              {...getItemProps(i)}
              className={cn(
                "cursor-pointer transition-colors",
                activeIndex === i ? "nav-active" : "hover:border-primary",
              )}
              onClick={() => addToCart(p)}
            >
              <CardContent className="p-3">
                <div className="flex justify-between items-start">
                  <div className="flex-1 min-w-0">
                    <p className="font-semibold text-sm leading-tight">{p.nameAr}</p>
                    <p className="text-xs text-muted-foreground">{p.sku}</p>
                    {p.categoryName && <Badge variant="secondary" className="text-xs mt-1">{p.categoryName}</Badge>}
                  </div>
                  <div className="text-left mr-2">
                    <p className="font-bold text-primary text-sm">{formatCurrency(p.sellingPrice)}</p>
                    <p className={`text-xs ${p.currentStock <= p.minStock ? "text-destructive" : "text-muted-foreground"}`}>
                      مخزون: {p.currentStock}
                    </p>
                  </div>
                </div>
              </CardContent>
            </Card>
          ))}
          {searchQuery && !(searchResults as any[])?.length && (
            <div className="text-center py-8 text-muted-foreground">
              <Package className="h-10 w-10 mx-auto mb-2 opacity-30" />
              <p>{searching ? "جاري البحث..." : searchFailed ? "البحث ما اشتغلش — راجع الإنترنت وجرّب تاني" : "لا توجد منتجات"}</p>
            </div>
          )}
          {productResults.length >= 200 && (
            <p className="py-2 text-center text-xs text-muted-foreground">ظاهر أول 200 صنف — اكتب كلمة كمان لتحديد البحث</p>
          )}
          {!searchQuery && (
            <div className="text-center py-8 text-muted-foreground">
              <Search className="h-10 w-10 mx-auto mb-2 opacity-30" />
              <p>ابحث عن منتج لإضافته</p>
            </div>
          )}
        </div>
      </div>

      {/* Cart Panel */}
      <div className="min-w-0 flex-1 flex flex-col gap-3">
        {original && (
          <div className="flex items-center gap-3 rounded-lg border border-amber-500/40 bg-amber-50 px-4 py-2.5 text-sm dark:bg-amber-950/30">
            <Pencil className="h-4 w-4 shrink-0 text-amber-700 dark:text-amber-400" />
            <div className="flex-1">
              <p className="font-semibold text-amber-900 dark:text-amber-200">
                تعديل الفاتورة <span className="font-mono">{original.serial}</span>
              </p>
              <p className="text-xs text-amber-800/80 dark:text-amber-300/80">
                عدّل الأصناف والأسعار براحتك — الحفظ هيعمل فاتورة جديدة ويقفل القديمة كـ «معدّلة».
              </p>
            </div>
            <Button variant="ghost" size="sm" onClick={exitAmend}>
              <X className="h-4 w-4 ml-1" /> إلغاء التعديل
            </Button>
          </div>
        )}
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <Select value={customerId || "__none__"} onValueChange={(v) => setCustomerId(v === "__none__" ? "" : v)}>
            <SelectTrigger className="flex-1">
              <SelectValue placeholder="اختر العميل (اختياري)" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__none__">عميل نقدي</SelectItem>
              {customers.map((c: any) => <SelectItem key={c.id} value={String(c.id)}>{c.name}</SelectItem>)}
            </SelectContent>
          </Select>
          <Select value={craftsmanId || "__none__"} onValueChange={(v) => setCraftsmanId(v === "__none__" ? "" : v)}>
            <SelectTrigger className="flex-1">
              <SelectValue placeholder="صنايعي (اختياري)" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__none__">بدون صنايعي</SelectItem>
              {craftsmen.map((c: any) => <SelectItem key={c.id} value={String(c.id)}>{c.name}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>

        <Card className="flex-1 flex flex-col overflow-hidden">
          <CardHeader className="pb-3 flex-row items-center justify-between">
            <CardTitle className="flex items-center gap-2">
              <ShoppingCart className="h-5 w-5" />
              السلة ({cart.length} صنف)
            </CardTitle>
            {cart.length > 0 && (
              <Button variant="ghost" size="sm" onClick={clearCart}>
                <X className="h-4 w-4 ml-1" />
                مسح الكل
              </Button>
            )}
          </CardHeader>
          <CardContent className="flex-1 overflow-y-auto p-0">
            {cart.length === 0 ? (
              <div className="text-center py-16 text-muted-foreground">
                <ShoppingCart className="h-12 w-12 mx-auto mb-3 opacity-20" />
                <p>السلة فارغة</p>
              </div>
            ) : (
              <Table className="pos-cart-table w-full">
                <thead className="bg-muted/50 sticky top-0">
                  <tr className="text-xs text-muted-foreground">
                    <th className="p-3 text-right">المنتج</th>
                    <th className="p-3 text-center w-32">الكمية</th>
                    <th className="p-3 text-center w-28">السعر</th>
                    <th className="p-3 text-center w-24">خصم %</th>
                    <th className="p-3 text-left w-28">الإجمالي</th>
                    <th className="p-3 w-10"></th>
                  </tr>
                </thead>
                <tbody>
                  {cart.map((item, idx) => {
                    const unitNet = item.quantity > 0 ? item.total / item.quantity : item.sellingPrice;
                    const belowMin = item.minSellingPrice > 0 && unitNet < item.minSellingPrice;
                    return (
                    <tr key={idx} className="border-b nav-hover">
                      <td className="cart-product p-3">
                        <p className="font-medium text-sm">{item.productName}</p>
                        <p className="text-xs text-muted-foreground">{item.sku}</p>
                        {belowMin && (
                          <p className="mt-1 flex items-center gap-1 text-xs text-amber-600 dark:text-amber-400">
                            <AlertTriangle className="h-3 w-3 shrink-0" />
                            السعر أقل من الحد المسموح ({formatCurrency(item.minSellingPrice)})
                          </p>
                        )}
                      </td>
                      <td className="cart-quantity p-3" data-label="الكمية">
                        <div className="flex items-center justify-center gap-1">
                          <Button variant="outline" size="icon" className="h-7 w-7" aria-label={`تقليل كمية ${item.productName}`} onClick={() => updateQty(idx, -1)}>
                            <Minus className="h-3 w-3" />
                          </Button>
                          {/* Editable so weight products (or large counts) can be typed directly. */}
                          <NumericInput
                            className="h-7 w-14 text-center font-semibold px-1"
                            value={item.quantity}
                            decimals={3}
                            inputMode="decimal"
                            aria-label={`كمية ${item.productName}`}
                            onValue={n => setQty(idx, n)}
                            title={item.soldByWeight ? "الكمية (تقبل الكسور)" : "العدد"}
                          />
                          <Button variant="outline" size="icon" className="h-7 w-7" aria-label={`زيادة كمية ${item.productName}`} onClick={() => updateQty(idx, 1)}>
                            <Plus className="h-3 w-3" />
                          </Button>
                        </div>
                      </td>
                      <td className="p-3 text-center text-sm" data-label="سعر الوحدة">
                        <NumericInput
                          className="h-7 text-sm text-center"
                          value={item.sellingPrice}
                          inputMode="decimal"
                          aria-label={`سعر ${item.productName}`}
                          onFocus={e => e.currentTarget.select()}
                          onValue={n => updateUnitPrice(idx, n)}
                          placeholder="0"
                          title="سعر البيع للوحدة — تقدر تعدّله للفاتورة دي بس"
                        />
                        {item.basePrice !== undefined && item.basePrice > 0 && item.basePrice !== item.sellingPrice && (
                          <span className="whitespace-nowrap text-[11px] text-muted-foreground">سعر البيع: {item.basePrice.toFixed(2)}</span>
                        )}
                      </td>
                      <td className="p-3" data-label="خصم / إضافة %">
                        <div className="flex items-center gap-1">
                        <NumericInput
                          className={`h-7 text-xs text-center ${belowMin ? "border-amber-500 focus-visible:ring-amber-500" : ""}`}
                          value={linePercent(item)}
                          disabled={!(item.sellingPrice > 0)}
                          aria-label={`نسبة خصم ${item.productName}`}
                          onValue={n => updateDiscountPercent(idx, n)}
                          placeholder={item.sellingPrice > 0 ? "0" : "—"}
                          title={item.sellingPrice > 0
                            ? "نسبة خصم % — قيمة سالبة تعني إضافة على السعر"
                            : "الصنف ده من غير سعر — اكتب السعر في خانة السعر"}
                        />
                        <span className="text-xs text-muted-foreground">%</span>
                        </div>
                      </td>
                      <td className="p-3" data-label="الإجمالي">
                        <NumericInput
                          className="h-7 text-sm text-left font-bold text-primary"
                          value={item.total}
                          inputMode="decimal"
                          aria-label={`إجمالي ${item.productName}`}
                          onValue={n => updateLineTotal(idx, n)}
                          placeholder="0"
                          title="عدّل الإجمالي مباشرة — الفرق يتسجل كخصم أو إضافة على الصنف"
                        />
                      </td>
                      <td className="cart-remove p-3">
                        <Button variant="ghost" size="icon" className="h-7 w-7 text-destructive hover:text-destructive" aria-label={`حذف ${item.productName} من السلة`} onClick={() => removeItem(idx)}>
                          <Trash2 className="h-3 w-3" />
                        </Button>
                      </td>
                    </tr>
                    );
                  })}
                </tbody>
              </Table>
            )}
          </CardContent>
        </Card>

        {/* Totals & Actions + the separate internal profit card (left side in RTL) */}
        <div className="flex flex-col gap-3 xl:flex-row xl:items-stretch">
        <Card className="min-w-0 flex-1">
          <CardContent className="p-4">
            <div className="flex flex-col gap-4 xl:flex-row xl:items-end">
              <div className="w-full min-w-0 flex-1 space-y-2">
                <div className="flex justify-between text-sm"><span className="text-muted-foreground">الإجمالي الفرعي:</span><span className="font-medium">{formatCurrency(subtotal)}</span></div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm text-muted-foreground">خصم الفاتورة:</span>
                  <NumericInput className="h-8 w-24 text-sm" aria-label="خصم الفاتورة" value={discountValue} onValue={(n) => setDiscountValue(Math.min(n, discountMode === "percent" ? 100 : subtotal))} placeholder="0" title="خصم على الفاتورة كلها — قيمة سالبة تعني إضافة" />
                  <div className="flex shrink-0 rounded-md border p-0.5" role="group" aria-label="نوع خصم الفاتورة">
                    {([["percent", "%", "نسبة مئوية"], ["amount", "ج.م", "مبلغ بالجنيه"]] as const).map(([mode, label, title]) => (
                      <Button key={mode} type="button" size="sm" variant={discountMode === mode ? "default" : "ghost"} aria-pressed={discountMode === mode}
                        aria-label={title} title={title} className="h-7 min-w-10 px-2" onClick={() => changeDiscountMode(mode)}>
                        {label}
                      </Button>
                    ))}
                  </div>
                  {discountMode === "percent" && invoiceDiscount !== 0 && (
                    <span className="whitespace-nowrap text-sm font-medium">= {formatCurrency(invoiceDiscount)}</span>
                  )}
                </div>
                <div className="flex justify-between text-lg font-bold border-t pt-2">
                  <span>الإجمالي:</span>
                  <span className="text-primary">{formatCurrency(total)}</span>
                </div>
              </div>
              <div className="flex w-full gap-2 xl:w-auto">
                <Button size="lg" className="h-14 w-full px-8 text-base" onClick={() => setShowFinalizeDialog(true)} disabled={cart.length === 0}>
                  <CheckCircle className="h-5 w-5 ml-2" />
                  {original ? "حفظ التعديل" : "إنهاء الفاتورة"}
                </Button>
              </div>
            </div>
            <ShortcutHintBar items={shortcutHints} className="mt-3 border-t pt-3 no-print" />
          </CardContent>
        </Card>
        {cart.length > 0 && (
          <InvoiceProfitCard
            className="w-full sm:w-64 sm:self-end xl:w-60 xl:shrink-0 xl:self-auto"
            total={total}
            cost={costTotal}
            commission={commission}
            missingCost={missingCost}
            lineCount={cart.length}
          />
        )}
        </div>
      </div>
    </div>
  );
}

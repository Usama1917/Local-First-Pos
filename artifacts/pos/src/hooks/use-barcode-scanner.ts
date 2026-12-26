import { useEffect, useRef } from "react";
import { searchProducts } from "@workspace/api-client-react";

/**
 * Detects input from a hardware (laser) barcode scanner anywhere on the page.
 *
 * A scanner behaves like a keyboard that types a code very fast and ends with
 * Enter. We capture that rapid burst regardless of which element is focused, so
 * the cashier never has to click into a field first. Slow human typing never
 * triggers it (the buffer resets whenever the gap between keys is too large).
 */
export function useBarcodeScanner(
  onScan: (code: string) => void,
  options?: {
    enabled?: boolean; minLength?: number; maxGapMs?: number;
    /** Undo what the scanner typed into the focused field (a price or quantity would become the barcode). */
    restoreField?: boolean;
  },
) {
  const enabled = options?.enabled ?? true;
  const minLength = options?.minLength ?? 3;
  const maxGapMs = options?.maxGapMs ?? 50;

  const restoreField = options?.restoreField ?? false;

  const buffer = useRef("");
  const field = useRef<{ el: HTMLInputElement; value: string } | null>(null);
  const lastTime = useRef(0);
  const onScanRef = useRef(onScan);
  onScanRef.current = onScan;

  useEffect(() => {
    if (!enabled) return;
    const handler = (e: KeyboardEvent) => {
      const now = performance.now();
      if (now - lastTime.current > maxGapMs) buffer.current = "";
      lastTime.current = now;

      if (e.key === "Enter") {
        const code = buffer.current.trim();
        buffer.current = "";
        if (code.length >= minLength) {
          e.preventDefault();
          const f = field.current;
          if (restoreField && f && f.el.isConnected && f.el.value !== f.value) {
            // Through the native setter + an input event, so React state follows.
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(f.el, f.value);
            f.el.dispatchEvent(new Event("input", { bubbles: true }));
          }
          onScanRef.current(code);
        }
        return;
      }
      // Accumulate printable single characters only (ignore Shift, Arrows, ...).
      if (e.key.length === 1) {
        // keydown runs before the character lands, so this is the untouched value.
        if (!buffer.current) field.current = e.target instanceof HTMLInputElement ? { el: e.target, value: e.target.value } : null;
        buffer.current += e.key;
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [enabled, minLength, maxGapMs, restoreField]);
}

/**
 * Looks up a product by a scanned code. Only an exact barcode/SKU
 * match counts: the search itself is fuzzy, and guessing would sell the wrong item.
 * Returns null when nothing matches.
 */
export async function findProductByCode(code: string): Promise<any | null> {
  try {
    const results = await searchProducts({ q: code });
    if (!results?.length) return null;
    const same = (v: any) => String(v ?? "").toLowerCase() === code.toLowerCase();
    return results.find((r: any) => same(r.barcode)) ?? results.find((r: any) => same(r.sku)) ?? null;
  } catch {
    return null;
  }
}

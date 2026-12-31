import { useMemo, useState } from "react";
import { trpc } from "@/_core/trpc";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { Market } from "@shared/stock";

/**
 * 新增股票：輸入代號或名稱 → 搜尋建議 → 點選加入自選清單。
 * 也可以直接輸入代號後 Enter（例如 2330）。
 */
export function AddStockForm({ onAdded }: { onAdded: (code: string, market: Market) => void }) {
  const utils = trpc.useUtils();
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);

  const trimmed = query.trim();
  const search = trpc.stock.search.useQuery(
    { query: trimmed, limit: 8 },
    { enabled: trimmed.length >= 1, staleTime: 60_000, retry: false },
  );

  const add = trpc.stock.add.useMutation({
    onSuccess: async (row) => {
      setError(null);
      setQuery("");
      setOpen(false);
      await utils.stock.board.invalidate();
      onAdded(row.code, row.market as Market);
    },
    onError: (e) => setError(e.message),
  });

  const hits = useMemo(() => search.data ?? [], [search.data]);

  const submit = (code: string) => {
    const value = code.trim().toUpperCase();
    if (!value) return;
    setError(null);
    add.mutate({ code: value });
  };

  return (
    <div className="relative">
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          submit(trimmed);
        }}
      >
        <div className="relative flex-1">
          <Input
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setOpen(true);
              setError(null);
            }}
            onFocus={() => setOpen(true)}
            onBlur={() => window.setTimeout(() => setOpen(false), 160)}
            placeholder="輸入股票代號或名稱，例：2330 / 台積電 / 6488"
            className="h-11 border-border bg-input pl-10 text-base placeholder:text-muted-foreground/70"
            aria-label="搜尋股票代號或名稱"
            autoComplete="off"
          />
          <svg
            className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
          >
            <circle cx="11" cy="11" r="7" />
            <path d="m20 20-3.5-3.5" strokeLinecap="round" />
          </svg>
        </div>
        <Button
          type="submit"
          disabled={!trimmed || add.isPending}
          className="h-11 shrink-0 bg-amber px-5 font-bold text-[#14181f] hover:bg-amber/90"
        >
          {add.isPending ? "加入中…" : "加入監控"}
        </Button>
      </form>

      {open && trimmed.length >= 1 && (
        <div className="absolute z-30 mt-2 w-full overflow-hidden rounded-lg border border-border bg-card shadow-2xl shadow-black/50">
          {search.isLoading && <div className="px-4 py-3 text-sm text-muted-foreground">搜尋中…</div>}
          {!search.isLoading && hits.length === 0 && (
            <div className="px-4 py-3 text-sm text-muted-foreground">
              查無「{trimmed}」的上市／上櫃股票
            </div>
          )}
          {hits.map((h) => (
            <button
              key={h.code}
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => (h.watched ? onAdded(h.code, h.market) : submit(h.code))}
              className="flex w-full items-center gap-3 border-b border-border/60 px-4 py-2.5 text-left transition-colors last:border-0 hover:bg-accent"
            >
              <span className="num w-16 shrink-0 text-sm font-bold text-amber">{h.code}</span>
              <span className="flex-1 truncate text-sm text-foreground">{h.name}</span>
              <span className="shrink-0 rounded border border-border px-1.5 py-0.5 text-[10px] tracking-wide text-muted-foreground">
                {h.market === "tse" ? "上市" : "上櫃"}
              </span>
              <span className={cn("shrink-0 text-xs", h.watched ? "text-down" : "text-cyan")}>
                {h.watched ? "已監控" : "+ 加入"}
              </span>
            </button>
          ))}
        </div>
      )}

      {error && (
        <p className="mt-2 flex items-center gap-1.5 text-sm text-destructive">
          <span className="inline-block h-1.5 w-1.5 rounded-full bg-destructive" />
          {error}
        </p>
      )}
    </div>
  );
}

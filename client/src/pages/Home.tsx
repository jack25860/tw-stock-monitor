import { useMemo, useState } from "react";
import { trpc } from "@/_core/trpc";
import { AddStockForm } from "@/components/AddStockForm";
import { QuoteTable, SORT_OPTIONS, type SortKey } from "@/components/QuoteTable";
import { InstitutionPanel } from "@/components/InstitutionPanel";
import { TrendChart } from "@/components/TrendChart";
import { cn } from "@/lib/utils";
import { fmtLots, type Quote, type VolumeStat } from "@shared/stock";

const REFRESH_MS = 3_000;

function StatTile({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: string }) {
  return (
    <div className="rounded-lg border border-border bg-card/70 px-4 py-3">
      <div className="text-[11px] tracking-wide text-muted-foreground">{label}</div>
      <div className={cn("num mt-1 text-2xl font-bold leading-none", tone ?? "text-foreground")}>{value}</div>
      {sub && <div className="mt-1.5 text-[11px] text-muted-foreground">{sub}</div>}
    </div>
  );
}

export default function Home() {
  const utils = trpc.useUtils();
  const board = trpc.stock.board.useQuery(undefined, {
    refetchInterval: REFRESH_MS,
    refetchOnWindowFocus: true,
    retry: false,
  });

  const [selected, setSelected] = useState<{ code: string; market: string } | null>(null);
  const [sort, setSort] = useState<SortKey>("default");
  const [removeError, setRemoveError] = useState<string | null>(null);

  const items = useMemo(() => board.data?.items ?? [], [board.data]);
  const quotes = useMemo(() => (board.data?.quotes ?? []) as (Quote | null)[], [board.data]);
  const volume = useMemo(() => (board.data?.volume ?? []) as (VolumeStat | null)[], [board.data]);
  const sparklines = useMemo(
    () => (board.data?.sparklines ?? []) as (number[] | null)[],
    [board.data],
  );

  const remove = trpc.stock.remove.useMutation({
    onSuccess: async (row) => {
      setRemoveError(null);
      await utils.stock.board.invalidate();
      await utils.stock.search.invalidate();
      void row;
    },
    onError: (e) => setRemoveError(e.message),
  });

  // 目前選中的股票：選中的還在清單裡就用它，否則退回第一檔（不需 effect）
  const active = useMemo(() => {
    if (items.length === 0) return null;
    if (selected && items.some((i) => i.code === selected.code)) return selected;
    return { code: items[0].code, market: items[0].market };
  }, [items, selected]);

  const select = (code: string, market: string) => setSelected({ code, market });

  // 統計：上漲 / 下跌 / 平盤、總成交量、爆量檔數
  const stats = useMemo(() => {
    let up = 0, down = 0, flat = 0, totalVol = 0, burst = 0, heavy = 0;
    for (let i = 0; i < quotes.length; i++) {
      const q = quotes[i];
      if (q) {
        if ((q.change ?? 0) > 0) up++;
        else if ((q.change ?? 0) < 0) down++;
        else flat++;
        totalVol += q.volumeLots ?? 0;
      }
      const lv = volume[i]?.level;
      if (lv === "explosive") burst++;
      else if (lv === "heavy" || lv === "elevated") heavy++;
    }
    return { up, down, flat, totalVol, burst, heavy };
  }, [quotes, volume]);

  const maxRatio = useMemo(() => {
    let m = 0;
    for (const v of volume) if (v && v.ratio > m) m = v.ratio;
    return m;
  }, [volume]);

  const fetchedAt = board.data?.fetchedAt ? new Date(board.data.fetchedAt) : null;
  const timeLabel = fetchedAt
    ? fetchedAt.toLocaleTimeString("zh-TW", { hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" })
    : "—";

  return (
    <div className="min-h-screen bg-background bg-grid">
      {/* 頂部列 */}
      <header className="sticky top-0 z-20 border-b border-border bg-background/85 backdrop-blur-md">
        <div className="mx-auto flex max-w-[1400px] items-center justify-between gap-4 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-md border border-amber/40 bg-amber/10">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#f5a524" strokeWidth="2.2">
                <path d="M3 17l5-6 4 3 5-8 4 4" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </div>
            <div>
              <h1 className="text-base font-black leading-tight tracking-tight text-foreground sm:text-lg">
                台股監控看板
              </h1>
              <p className="text-[10px] tracking-wider text-muted-foreground">TW STOCK MONITOR</p>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <div className="hidden items-center gap-2 text-[11px] text-muted-foreground sm:flex">
              <span className={cn("inline-block h-1.5 w-1.5 rounded-full", board.isFetching ? "animate-pulse bg-amber" : "bg-down")} />
              <span className="num">{board.isFetching ? "更新中…" : `更新 ${timeLabel}`}</span>
            </div>
            <button
              type="button"
              onClick={() => {
                void utils.stock.board.invalidate();
              }}
              className="rounded-md border border-border bg-card px-3 py-1.5 text-xs font-medium text-foreground/80 transition-colors hover:border-amber/50 hover:text-amber"
            >
              重新整理
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-[1400px] space-y-5 px-4 py-5 sm:px-6 sm:py-6">
        {/* 新增股票 */}
        <section className="rounded-xl border border-border bg-card/80 p-4 sm:p-5">
          <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-sm font-bold tracking-wide text-foreground">新增監控股票</h2>
            <span className="text-[11px] text-muted-foreground">
              輸入代號或名稱，從交易所清單搜尋 · 目前 <span className="num text-amber">{items.length}</span> 檔
            </span>
          </div>
          <AddStockForm onAdded={(code, market) => setSelected({ code, market })} />
        </section>

        {/* 統計列 */}
        {items.length > 0 && (
          <section className="grid grid-cols-2 gap-3 lg:grid-cols-5">
            <StatTile label="監控檔數" value={String(items.length)} sub="上市 / 上櫃" />
            <StatTile
              label="漲跌家數"
              value={`${stats.up} / ${stats.down}`}
              sub={`平盤 ${stats.flat} 檔`}
              tone={stats.up > stats.down ? "text-up" : stats.down > stats.up ? "text-down" : "text-flat"}
            />
            <StatTile label="合計成交量" value={fmtLots(stats.totalVol)} sub="張（清單內個股加總）" />
            <StatTile
              label="異常爆量"
              value={String(stats.burst)}
              sub={stats.burst > 0 ? `另有 ${stats.heavy} 檔量增 · 最高 ${maxRatio.toFixed(2)}x` : `量增 ${stats.heavy} 檔 · 最高 ${maxRatio ? maxRatio.toFixed(2) + "x" : "—"}`}
              tone={stats.burst > 0 ? "text-up" : stats.heavy > 0 ? "text-amber" : "text-foreground"}
            />
            <StatTile
              label="資料時間"
              value={timeLabel}
              sub={quotes.some((q) => q?.live) ? "盤中即時報價" : "收盤行情"}
            />
          </section>
        )}

        {/* 自選清單 */}
        <section className="overflow-hidden rounded-xl border border-border bg-card/80">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3 sm:px-5">
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-bold tracking-wide text-foreground">自選清單</h2>
              <span className="rounded border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground">
                點選一檔看法人動態 · 每檔可移除
              </span>
            </div>

            {/* 排序切換 */}
            <div className="flex items-center gap-2">
              <span className="text-[11px] text-muted-foreground">排序</span>
              <div className="flex overflow-hidden rounded-md border border-border">
                {SORT_OPTIONS.map((o) => (
                  <button
                    key={o.key}
                    type="button"
                    onClick={() => setSort(o.key)}
                    title={o.hint}
                    className={cn(
                      "px-2.5 py-1 text-[11px] font-medium transition-colors",
                      sort === o.key
                        ? "bg-amber text-[#14181f]"
                        : "bg-transparent text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {o.label}
                  </button>
                ))}
              </div>
              <span className="hidden text-[11px] text-muted-foreground sm:inline">每 3 秒自動更新</span>
            </div>
          </div>

          {removeError && (
            <div className="border-b border-destructive/30 bg-destructive/10 px-4 py-2 text-xs text-destructive">
              移除失敗：{removeError}
            </div>
          )}

          {board.isLoading ? (
            <div className="p-5">
              <QuoteTable
                quotes={[]}
                volume={[]}
                items={[]}
                activeCode={null}
                onSelect={() => {}}
                onRemove={() => {}}
                loading
                sort="default"
              />
            </div>
          ) : board.isError ? (
            <div className="flex flex-col items-center gap-2 px-6 py-14 text-center">
              <p className="text-sm text-foreground/80">無法取得報價資料</p>
              <p className="text-xs text-muted-foreground">請確認網路連線後點「重新整理」</p>
            </div>
          ) : items.length === 0 ? (
            <div className="flex flex-col items-center gap-3 px-6 py-16 text-center">
              <div className="rounded-full border border-border bg-muted/40 p-3 text-muted-foreground">
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                  <path d="M4 19V5m0 14h16M8 15l3-4 3 2 4-6" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </div>
              <p className="text-sm font-medium text-foreground/90">監控清單還是空的</p>
              <p className="max-w-sm text-xs leading-relaxed text-muted-foreground">
                在上方輸入框輸入股票代號（例如 2330）或名稱（台積電），加入後就會出現在這裡，
                並顯示即時報價、當日成交量與量比。
              </p>
            </div>
          ) : (
            <QuoteTable
              quotes={quotes}
              volume={volume}
              sparklines={sparklines}
              items={items}
              activeCode={active?.code ?? null}
              onSelect={select}
              onRemove={(code) => remove.mutate({ code })}
              removingCode={remove.isPending ? remove.variables?.code ?? null : null}
              loading={false}
              sort={sort}
            />
          )}
        </section>

        {/* 個股走勢圖 */}
        <section className="overflow-hidden rounded-xl border border-border bg-card/80">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3 sm:px-5">
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-bold tracking-wide text-foreground">個股走勢</h2>
              <span className="rounded border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground">
                每日 / 每週 / 每月 · 收盤價與成交量
              </span>
            </div>
            <span className="text-[11px] text-muted-foreground">點選清單任一檔切換</span>
          </div>
          <TrendChart
            code={active?.code ?? null}
            market={active?.market ?? null}
            name={items.find((i) => i.code === active?.code)?.name}
          />
        </section>

        {/* 法人買賣動態 */}
        <section className="overflow-hidden rounded-xl border border-border bg-card/80">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3 sm:px-5">
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-bold tracking-wide text-foreground">法人買賣動態</h2>
              <span className="rounded border border-amber/30 bg-amber/10 px-1.5 py-0.5 text-[10px] text-amber">
                外資 · 投信 · 自營商
              </span>
            </div>
            <span className="text-[11px] text-muted-foreground">盤後公布 · 單位：張</span>
          </div>
          <InstitutionPanel
            code={active?.code ?? null}
            market={active?.market ?? null}
            onSelect={select}
            items={items}
          />
        </section>

        <footer className="pb-4 pt-2 text-center text-[10px] leading-relaxed text-muted-foreground/70">
          資料來源：臺灣證券交易所（TWSE）與證券櫃檯買賣中心（TPEx）公開資料 · 量比 = 估計全日量 ÷ 近 20 日均量 ·
          報價僅供參考，不構成投資建議
        </footer>
      </main>
    </div>
  );
}

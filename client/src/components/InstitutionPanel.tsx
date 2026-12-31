import { cn } from "@/lib/utils";
import { fmtLots, fmtSigned, type InstitutionPayload } from "@shared/stock";
import { trpc } from "@/_core/trpc";

interface Props {
  code: string | null;
  market: string | null;
  onSelect: (code: string, market: string) => void;
  items: { code: string; name: string; market: string }[];
}

type Side = { buy: number; sell: number; net: number };

/** 法人列：買進 / 賣出 / 買賣超 */
function InstRow({
  label,
  hint,
  side,
  maxAbs,
  emphasis,
}: {
  label: string;
  hint?: string;
  side: Side;
  maxAbs: number;
  emphasis?: boolean;
}) {
  const positive = side.net > 0;
  const negative = side.net < 0;
  const width = maxAbs > 0 ? Math.min(100, (Math.abs(side.net) / maxAbs) * 100) : 0;

  return (
    <div className={cn("grid grid-cols-[minmax(120px,1.1fr)_1fr_1fr_1.2fr] items-center gap-3 border-b border-border/40 py-3 last:border-0", emphasis && "bg-amber/[0.035]")}>
      <div className="min-w-0">
        <div className={cn("truncate text-sm", emphasis ? "font-bold text-foreground" : "font-medium text-foreground/90")}>
          {label}
        </div>
        {hint && <div className="truncate text-[10px] text-muted-foreground">{hint}</div>}
      </div>
      <div className="num text-right text-sm text-foreground/80">{fmtLots(side.buy)}</div>
      <div className="num text-right text-sm text-foreground/80">{fmtLots(side.sell)}</div>
      <div className="text-right">
        <div
          className={cn(
            "num text-sm font-bold",
            positive ? "text-up" : negative ? "text-down" : "text-flat",
          )}
        >
          {positive ? "+" : ""}
          {fmtLots(side.net)}
        </div>
        <div className="mt-1 flex h-[3px] justify-end overflow-hidden rounded-full bg-muted">
          <div className={cn("h-full", positive ? "bg-up" : negative ? "bg-down" : "bg-flat")} style={{ width: `${width}%` }} />
        </div>
      </div>
    </div>
  );
}

/** 法人買賣超總覽卡片（外資 / 投信 / 自營商 / 合計） */
function InstCard({
  label,
  side,
  tone,
}: {
  label: string;
  side: Side;
  tone: "amber" | "cyan" | "neutral" | "strong";
}) {
  const positive = side.net > 0;
  const negative = side.net < 0;
  return (
    <div
      className={cn(
        "relative overflow-hidden rounded-lg border bg-card/60 px-3.5 py-3",
        tone === "strong" ? "border-amber/40" : "border-border",
      )}
    >
      <div className="text-[11px] tracking-wide text-muted-foreground">{label}</div>
      <div
        className={cn(
          "num mt-1 text-xl font-bold leading-tight",
          positive ? "text-up" : negative ? "text-down" : "text-flat",
        )}
      >
        {positive ? "+" : ""}
        {fmtLots(side.net)}
      </div>
      <div className="num mt-1 text-[10px] text-muted-foreground">
        買 {fmtLots(side.buy)} / 賣 {fmtLots(side.sell)}
      </div>
    </div>
  );
}

export function InstitutionPanel({ code, market, onSelect, items }: Props) {
  const query = trpc.stock.institution.useQuery(
    { code: code ?? "", market: (market as "tse" | "otc") ?? undefined },
    { enabled: !!code, staleTime: 5 * 60_000, retry: false },
  );

  if (!code) {
    return (
      <div className="flex flex-col items-center justify-center gap-2 px-6 py-16 text-center">
        <div className="rounded-full border border-border bg-muted/40 p-3 text-muted-foreground">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
            <path d="M3 17V7m18 10V7M7 17v-4m5 4V9m5 8v-6" strokeLinecap="round" />
          </svg>
        </div>
        <p className="text-sm text-foreground/80">請先從上方清單點選一檔股票</p>
        <p className="text-xs text-muted-foreground">點選後這裡會顯示外資、投信、自營商的買進／賣出／買賣超</p>
      </div>
    );
  }

  if (query.isLoading) {
    return (
      <div className="space-y-2 p-5">
        <div className="h-4 w-40 animate-pulse rounded bg-muted/50" />
        <div className="h-20 animate-pulse rounded bg-muted/30" />
        <div className="h-6 animate-pulse rounded bg-muted/20" />
      </div>
    );
  }

  if (query.isError || !query.data) {
    return (
      <div className="px-6 py-12 text-center text-sm text-muted-foreground">
        無法取得法人資料，請稍後重新整理。
      </div>
    );
  }

  const data = query.data;
  if (!data.available) {
    return (
      <div className="flex flex-col items-center gap-2 px-6 py-14 text-center">
        <p className="text-sm text-foreground/80">{data.code} 尚無法人資料</p>
        <p className="max-w-sm text-xs leading-relaxed text-muted-foreground">{data.message}</p>
      </div>
    );
  }

  const payload = data as InstitutionPayload & { available: true; name: string };
  const row = payload.row;
  const maxAbs = Math.max(
    Math.abs(row.foreign.net),
    Math.abs(row.trust.net),
    Math.abs(row.dealer.net),
    Math.abs(row.foreignDealer.net),
    1,
  );
  const name = payload.name || items.find((i) => i.code === payload.code)?.name || payload.code;

  return (
    <div className="p-4 sm:p-5">
      {/* 標頭 */}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="flex items-baseline gap-2">
            <span className="num text-lg font-bold text-amber">{payload.code}</span>
            <span className="text-lg font-bold text-foreground">{name}</span>
            <span className="rounded border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground">
              {payload.market === "tse" ? "上市" : "上櫃"}
            </span>
          </div>
          <p className="mt-1 text-[11px] text-muted-foreground">
            資料日期 <span className="num text-foreground/80">{payload.date ?? "—"}</span> · {payload.source}
          </p>
        </div>
        {payload.netRatioPercent != null && (
          <div className="rounded-md border border-border bg-muted/40 px-3 py-1.5 text-right">
            <div className="text-[10px] text-muted-foreground">三大法人佔成交量</div>
            <div
              className={cn(
                "num text-base font-bold",
                payload.netRatioPercent > 0 ? "text-up" : payload.netRatioPercent < 0 ? "text-down" : "text-flat",
              )}
            >
              {fmtSigned(payload.netRatioPercent)}%
            </div>
          </div>
        )}
      </div>

      {/* 四張總結卡 */}
      <div className="mb-4 grid grid-cols-2 gap-2.5 lg:grid-cols-4">
        <InstCard label="外資及陸資" side={row.foreign} tone="amber" />
        <InstCard label="投信" side={row.trust} tone="cyan" />
        <InstCard label="自營商" side={row.dealer} tone="neutral" />
        <InstCard label="三大法人合計" side={{ buy: row.foreign.buy + row.trust.buy + row.dealer.buy, sell: row.foreign.sell + row.trust.sell + row.dealer.sell, net: row.total }} tone="strong" />
      </div>

      {/* 明細表 */}
      <div className="overflow-hidden rounded-lg border border-border bg-[#0d141c]/60">
        <div className="grid grid-cols-[minmax(120px,1.1fr)_1fr_1fr_1.2fr] items-center gap-3 border-b border-border bg-[#0d141c] px-4 py-2 text-[11px] tracking-wider text-muted-foreground">
          <span>法人</span>
          <span className="text-right">買進(張)</span>
          <span className="text-right">賣出(張)</span>
          <span className="text-right">買賣超(張)</span>
        </div>
        <div className="px-4">
          <InstRow label="外資及陸資" hint="不含外資自營商" side={row.foreign} maxAbs={maxAbs} />
          <InstRow label="外資自營商" side={row.foreignDealer} maxAbs={maxAbs} />
          <InstRow label="投信" side={row.trust} maxAbs={maxAbs} />
          <InstRow label="自營商（自行買賣）" side={row.dealerSelf} maxAbs={maxAbs} />
          <InstRow label="自營商（避險）" side={row.dealerHedge} maxAbs={maxAbs} />
          <InstRow label="自營商合計" side={row.dealer} maxAbs={maxAbs} emphasis />
        </div>
      </div>

      {/* 快速切換 */}
      {items.length > 1 && (
        <div className="mt-4 flex flex-wrap items-center gap-1.5">
          <span className="mr-1 text-[11px] text-muted-foreground">切換個股</span>
          {items.map((it) => (
            <button
              key={it.code}
              type="button"
              onClick={() => onSelect(it.code, it.market)}
              className={cn(
                "num rounded border px-2 py-1 text-[11px] transition-colors",
                it.code === payload.code
                  ? "border-amber/60 bg-amber/15 text-amber"
                  : "border-border text-muted-foreground hover:border-border hover:bg-accent hover:text-foreground",
              )}
            >
              {it.code}
            </button>
          ))}
        </div>
      )}

      <p className="mt-4 text-[10px] leading-relaxed text-muted-foreground/80">
        資料來源：臺灣證券交易所 T86 三大法人買賣超日報、證券櫃檯買賣中心三大法人買賣明細。單位為張（1 張 = 1,000 股）。
        交易所僅公布三大法人（外資、投信、自營商）之買賣超，未公布個別投顧公司之進出名細。
      </p>
    </div>
  );
}

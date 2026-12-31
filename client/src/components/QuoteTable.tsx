import { useMemo, useState } from "react";
import { cn } from "@/lib/utils";
import { Sparkline } from "@/components/Sparkline";
import {
  fmtLots,
  fmtPrice,
  fmtSigned,
  fmtValue,
  toneClass,
  VOLUME_LEVEL_LABEL,
  type Quote,
  type VolumeLevel,
  type VolumeStat,
} from "@shared/stock";

export type SortKey = "default" | "ratio" | "volume" | "change";

export const SORT_OPTIONS: { key: SortKey; label: string; hint: string }[] = [
  { key: "default", label: "加入順序", hint: "依加入監控的時間" },
  { key: "ratio", label: "量比", hint: "估計全日量 ÷ 20 日均量，由高到低" },
  { key: "volume", label: "成交量", hint: "當日成交量由高到低" },
  { key: "change", label: "漲跌幅", hint: "漲跌幅由高到低" },
];

interface Props {
  quotes: (Quote | null)[];
  volume: (VolumeStat | null)[];
  sparklines?: (number[] | null)[];
  items: { code: string; name: string; market: string }[];
  activeCode: string | null;
  onSelect: (code: string, market: string) => void;
  onRemove: (code: string, name: string) => void;
  removingCode?: string | null;
  loading: boolean;
  sort: SortKey;
}

function Th({ children, align = "right" }: { children: React.ReactNode; align?: "left" | "right" }) {
  return (
    <th
      scope="col"
      className={cn(
        "whitespace-nowrap border-b border-border bg-[#0d141c] px-3 py-2.5 text-[11px] font-medium tracking-wider text-muted-foreground",
        align === "left" ? "text-left" : "text-right",
      )}
    >
      {children}
    </th>
  );
}

/** 爆量徽章：顏色依等級加深（explosive 紅 → heavy 琥珀 → elevated 藍） */
export function VolumeBadge({ level, ratio }: { level: VolumeLevel; ratio?: number }) {
  const style: Record<VolumeLevel, string> = {
    explosive: "border-up/60 bg-up/15 text-up",
    heavy: "border-amber/60 bg-amber/15 text-amber",
    elevated: "border-cyan/50 bg-cyan/10 text-cyan",
  };
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-bold leading-none",
        style[level],
      )}
      title={ratio != null ? `量比 ${ratio.toFixed(2)} 倍` : undefined}
    >
      {level === "explosive" && <span className="inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-up" />}
      {VOLUME_LEVEL_LABEL[level]}
    </span>
  );
}

/** 自選清單報價表：代號、名稱、價格、漲跌、成交量、量比（爆量）、成交值 */
export function QuoteTable({
  quotes,
  volume,
  sparklines,
  items,
  activeCode,
  onSelect,
  onRemove,
  removingCode,
  loading,
  sort,
}: Props) {
  const [confirmCode, setConfirmCode] = useState<string | null>(null);

  // 依排序方式重排（保持原本 index 以對應 quotes / volume）
  const order = useMemo(() => {
    const idx = items.map((_, i) => i);
    if (sort === "default") return idx;
    const val = (i: number) => {
      if (sort === "ratio") return volume[i]?.ratio ?? -1;
      if (sort === "volume") return quotes[i]?.volumeLots ?? -1;
      return quotes[i]?.changePercent ?? -1;
    };
    return idx.sort((a, b) => val(b) - val(a));
  }, [items, quotes, volume, sort]);

  if (loading) {
    return (
      <div className="space-y-px">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="h-14 animate-pulse rounded bg-muted/40" />
        ))}
      </div>
    );
  }

  return (
    <div className="scroll-thin overflow-x-auto">
      <table className="w-full border-collapse text-sm">
        <thead>
          <tr>
            <Th align="left">代號</Th>
            <Th align="left">名稱</Th>
            <Th>成交價</Th>
            <Th>漲跌</Th>
            <Th>漲跌幅</Th>
            <Th>當日成交量(張)</Th>
            <Th>量比</Th>
            <Th>走勢</Th>
            <Th>成交值</Th>
            <Th>更新</Th>
            <Th align="left">移除</Th>
          </tr>
        </thead>
        <tbody>
          {order.map((i) => {
            const item = items[i];
            const q = quotes[i];
            const v = volume[i];
            const up = (q?.change ?? 0) > 0;
            const down = (q?.change ?? 0) < 0;
            const isActive = activeCode === item.code;
            const confirming = confirmCode === item.code;
            const removing = removingCode === item.code;
            return (
              <tr
                key={item.code}
                onClick={() => onSelect(item.code, item.market)}
                className={cn(
                  "cursor-pointer border-b border-border/50 transition-colors hover:bg-accent/60",
                  isActive && "bg-amber/[0.07]",
                  v?.level === "explosive" && "bg-up/[0.045]",
                  removing && "opacity-40",
                )}
              >
                <td className="relative px-3 py-3">
                  {isActive && <span className="absolute inset-y-0 left-0 w-[2px] bg-amber" />}
                  <div className="num text-[13px] font-bold text-amber">{item.code}</div>
                </td>
                <td className="px-3 py-3">
                  <div className="flex items-center gap-2">
                    <span className="font-medium text-foreground">{q?.name || item.name}</span>
                    <span className="shrink-0 rounded border border-border px-1 text-[10px] text-muted-foreground">
                      {item.market === "tse" ? "市" : "櫃"}
                    </span>
                    {v?.level && <VolumeBadge level={v.level} ratio={v.ratio} />}
                  </div>
                </td>
                <td className={cn("num px-3 py-3 text-right text-base font-bold", toneClass(q?.change))}>
                  {fmtPrice(q?.price)}
                </td>
                <td className={cn("num px-3 py-3 text-right", toneClass(q?.change))}>
                  {q?.change == null ? "—" : fmtSigned(q.change, q.price != null && q.price >= 100 ? 1 : 2)}
                </td>
                <td className={cn("num px-3 py-3 text-right", toneClass(q?.change))}>
                  {q?.changePercent == null ? "—" : `${fmtSigned(q.changePercent)}%`}
                </td>
                <td className="px-3 py-3 text-right">
                  <div className="num font-medium text-foreground">{fmtLots(q?.volumeLots)}</div>
                  <div className="mt-1 h-[3px] w-full overflow-hidden rounded-full bg-muted">
                    <div
                      className={cn(
                        "h-full",
                        v?.level ? "bg-amber" : up ? "bg-up" : down ? "bg-down" : "bg-flat",
                      )}
                      style={{ width: `${volumeBarWidth(q?.volumeLots, quotes)}%` }}
                    />
                  </div>
                </td>
                <td className="px-3 py-3 text-right">
                  {v ? (
                    <div className="flex flex-col items-end gap-0.5">
                      <span
                        className={cn(
                          "num text-[13px] font-bold",
                          v.level === "explosive"
                            ? "text-up"
                            : v.level === "heavy"
                              ? "text-amber"
                              : v.level === "elevated"
                                ? "text-cyan"
                                : "text-muted-foreground",
                        )}
                      >
                        {v.ratio.toFixed(2)}x
                      </span>
                      <span className="num text-[10px] text-muted-foreground">
                        均量 {fmtLots(v.avgLots)}
                        {v.sessionProgress != null ? ` · 推估中` : ""}
                      </span>
                    </div>
                  ) : (
                    <span className="text-muted-foreground">—</span>
                  )}
                </td>
                <td className="px-3 py-3 text-right">
                  <Sparkline data={sparklines?.[i] ?? null} />
                </td>
                <td className="num px-3 py-3 text-right text-muted-foreground">{fmtValue(q?.tradeValue)}</td>
                <td className="num px-3 py-3 text-right text-[11px] text-muted-foreground">
                  {q?.time ?? "—"}
                </td>
                <td className="px-3 py-3">
                  <div onClick={(e) => e.stopPropagation()}>
                    {confirming ? (
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={removing}
                          onClick={() => {
                            setConfirmCode(null);
                            onRemove(item.code, item.name);
                          }}
                          className="rounded border border-destructive/70 bg-destructive/15 px-2 py-1 text-[11px] font-bold text-destructive transition-colors hover:bg-destructive/25 disabled:opacity-50"
                        >
                          {removing ? "移除中…" : "確定移除"}
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmCode(null)}
                          className="rounded border border-border px-2 py-1 text-[11px] text-muted-foreground hover:text-foreground"
                        >
                          取消
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmCode(item.code)}
                        title={`移除 ${item.code} ${item.name}`}
                        aria-label={`移除 ${item.code} ${item.name}`}
                        className="rounded border border-border px-2 py-1 text-[11px] text-muted-foreground transition-colors hover:border-destructive/60 hover:text-destructive"
                      >
                        移除
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** 成交量長條：以清單中最大量為滿格 */
function volumeBarWidth(vol: number | null | undefined, quotes: (Quote | null)[]): number {
  if (!vol) return 0;
  const max = Math.max(...quotes.map((q) => q?.volumeLots ?? 0), 1);
  return Math.max(2, Math.round((vol / max) * 100));
}

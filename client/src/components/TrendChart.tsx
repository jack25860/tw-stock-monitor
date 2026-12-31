import { useMemo, useState } from "react";
import { trpc } from "@/_core/trpc";
import { cn } from "@/lib/utils";
import {
  fmtLots,
  fmtPrice,
  hhmmToMinutes,
  INTRADAY_TICKS,
  SESSION_END_MIN,
  SESSION_START_MIN,
  TREND_INTERVAL_LABEL,
  type TrendInterval,
  type TrendPoint,
} from "@shared/stock";

const INTERVALS: TrendInterval[] = ["intraday", "day", "week", "month"];

/** X 軸刻度文字：日／週顯示 MM-DD，月顯示 YYYY-MM */
function fmtAxisDate(date: string, interval: TrendInterval): string {
  if (interval === "month") return date.slice(0, 7);
  return date.slice(5);
}

interface Props {
  code: string | null;
  market: string | null;
  name?: string;
}

const W = 720;
const H = 200;
const VOL_H = 46;
const PAD_L = 8;
const PAD_R = 8;
const PAD_T = 10;
const PAD_B = 18;

/**
 * 個股走勢圖：收盤價折線 + 下方成交量長條（純 SVG）。
 * 分時模式的 X 軸為固定交易時段 09:00 ~ 13:30，刻度依時間定位；
 * 每日 / 每週 / 每月則依資料點等距排列，刻度為日期。
 */
export function TrendChart({ code, market, name }: Props) {
  const [interval, setInterval] = useState<TrendInterval>("intraday");
  const query = trpc.stock.trend.useQuery(
    { code: code ?? "", market: (market as "tse" | "otc") ?? undefined, interval },
    {
      enabled: !!code,
      staleTime: interval === "intraday" ? 2_000 : 5 * 60_000,
      refetchInterval: interval === "intraday" ? 3_000 : undefined,
      retry: false,
    },
  );

  const points: TrendPoint[] = useMemo(
    () => (query.data && query.data.available ? query.data.points : []),
    [query.data],
  );

  const isIntraday = interval === "intraday";

  const geom = useMemo(() => {
    if (points.length < 2) return null;
    const closes = points.map((p) => p.close);
    const min = Math.min(...closes);
    const max = Math.max(...closes);
    const span = max - min || 1;
    const plotW = W - PAD_L - PAD_R;
    const plotH = H - PAD_T - PAD_B;
    const spanMin = SESSION_END_MIN - SESSION_START_MIN;

    // 分時：X 依「距 09:00 的分鐘數」定位（09:00 在最左、13:30 在最右）
    const x = isIntraday
      ? (i: number) => {
          const m = hhmmToMinutes(points[i].time ?? "09:00");
          const clamped = Math.min(SESSION_END_MIN, Math.max(SESSION_START_MIN, m));
          return PAD_L + ((clamped - SESSION_START_MIN) / spanMin) * plotW;
        }
      : (i: number) => PAD_L + (i / (points.length - 1)) * plotW;
    const y = (v: number) => PAD_T + (1 - (v - min) / span) * plotH;
    const line = points.map((p, i) => `${x(i).toFixed(1)},${y(p.close).toFixed(1)}`).join(" ");
    const area = `${PAD_L},${PAD_T + plotH} ${line} ${PAD_L + plotW},${PAD_T + plotH}`;
    const maxLots = Math.max(...points.map((p) => p.lots), 1);
    const barW = Math.max(1.5, plotW / points.length - 1.2);
    const bars = points.map((p, i) => ({
      x: x(i) - barW / 2,
      h: Math.max(1, (p.lots / maxLots) * VOL_H),
      up: i === 0 ? p.close >= points[0].close : p.close >= points[i - 1].close,
    }));
    const first = points[0];
    const last = points[points.length - 1];
    const changePct = ((last.close - first.close) / first.close) * 100;

    // X 軸刻度：分時固定 09:00 / 10:00 / 11:00 / 12:00 / 13:00 / 13:30；
    // 其他週期最多 5 格（含頭尾）的日期刻度。
    const ticks = isIntraday
      ? INTRADAY_TICKS.map((label, k) => ({
          key: label,
          x: PAD_L + ((hhmmToMinutes(label) - SESSION_START_MIN) / spanMin) * plotW,
          label,
          anchor: (k === 0 ? "start" : k === INTRADAY_TICKS.length - 1 ? "end" : "middle") as
            | "start"
            | "middle"
            | "end",
        }))
      : (() => {
          const tickCount = Math.min(points.length, 5);
          const idx: number[] = [];
          for (let t = 0; t < tickCount; t++) {
            const i = tickCount === 1 ? 0 : Math.round((t * (points.length - 1)) / (tickCount - 1));
            if (!idx.includes(i)) idx.push(i);
          }
          return idx.map((i) => ({
            key: points[i].date,
            x: x(i),
            label: fmtAxisDate(points[i].date, interval),
            anchor: (i === 0 ? "start" : i === points.length - 1 ? "end" : "middle") as
              | "start"
              | "middle"
              | "end",
          }));
        })();

    return { min, max, line, area, bars, barW, first, last, changePct, plotH, ticks };
  }, [points, interval, isIntraday]);

  if (!code) {
    return (
      <div className="flex flex-col items-center justify-center gap-2 px-6 py-12 text-center">
        <p className="text-sm text-foreground/80">請先從上方清單點選一檔股票</p>
        <p className="text-xs text-muted-foreground">
          點選後這裡會顯示走勢與成交量，可切換分時 / 每日 / 每週 / 每月
        </p>
      </div>
    );
  }

  if (query.isLoading) {
    return (
      <div className="space-y-2 p-5">
        <div className="h-4 w-40 animate-pulse rounded bg-muted/50" />
        <div className="h-48 animate-pulse rounded bg-muted/30" />
      </div>
    );
  }

  if (query.isError || !query.data) {
    return (
      <div className="px-6 py-12 text-center text-sm text-muted-foreground">
        無法取得走勢資料，請稍後重新整理。
      </div>
    );
  }

  if (!query.data.available || !geom) {
    return (
      <div className="flex flex-col items-center gap-2 px-6 py-12 text-center">
        <p className="text-sm text-foreground/80">
          {code} 尚無{isIntraday ? "當日分時" : "日線"}走勢資料
        </p>
        <p className="max-w-sm text-xs leading-relaxed text-muted-foreground">
          {"message" in query.data ? query.data.message : "交易所尚未提供此檔的走勢資料"}
        </p>
      </div>
    );
  }

  const up = geom.changePct >= 0;
  const stroke = up ? "var(--up)" : "var(--down)";

  return (
    <div className="p-4 sm:p-5">
      <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
        <div>
          <div className="flex items-baseline gap-2">
            <span className="num text-lg font-bold text-amber">{code}</span>
            <span className="text-lg font-bold text-foreground">{name || code}</span>
            <span className="rounded border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground">
              {query.data.market === "tse" ? "上市" : "上櫃"}
            </span>
          </div>
          <p className="mt-1 text-[11px] text-muted-foreground">
            {isIntraday ? (
              <>
                當日分時 ·{" "}
                <span className="num text-foreground/80">{geom.first.time}</span> ~{" "}
                <span className="num text-foreground/80">{geom.last.time}</span> ·{" "}
                <span className="num text-foreground/80">{geom.last.date}</span> ·{" "}
                {query.data.source}
              </>
            ) : (
              <>
                近 <span className="num text-foreground/80">{points.length}</span>{" "}
                {interval === "day" ? "個交易日" : interval === "week" ? "週" : "個月"} ·{" "}
                <span className="num text-foreground/80">{geom.first.date}</span> ~{" "}
                <span className="num text-foreground/80">{geom.last.date}</span> ·{" "}
                {query.data.source}
              </>
            )}
          </p>
        </div>
        <div className="flex items-center gap-3">
          <div
            className="flex overflow-hidden rounded-md border border-border"
            role="group"
            aria-label="走勢週期"
          >
            {INTERVALS.map((iv) => (
              <button
                key={iv}
                type="button"
                onClick={() => setInterval(iv)}
                aria-pressed={interval === iv}
                className={cn(
                  "px-2.5 py-1 text-[11px] font-medium transition-colors",
                  interval === iv
                    ? "bg-amber text-[#14181f]"
                    : "bg-transparent text-muted-foreground hover:text-foreground",
                )}
              >
                {TREND_INTERVAL_LABEL[iv]}
              </button>
            ))}
          </div>
          <div className="text-right">
            <div className="num text-xl font-bold text-foreground">{fmtPrice(geom.last.close)}</div>
            <div className={cn("num text-xs font-bold", up ? "text-up" : "text-down")}>
              區間 {up ? "+" : ""}
              {geom.changePct.toFixed(2)}%
            </div>
          </div>
        </div>
      </div>

      <div className="overflow-hidden rounded-lg border border-border bg-[#0d141c]/60 p-2">
        <svg
          viewBox={`0 0 ${W} ${H + VOL_H + 26}`}
          className="block h-auto w-full"
          role="img"
          aria-label={
            isIntraday
              ? `${code} 當日分時走勢（09:00 ~ 13:30）`
              : `${code} 近 ${points.length} 期走勢`
          }
        >
          {/* 分時：每個時間刻度的垂直參考線 */}
          {isIntraday &&
            geom.ticks.map((t) => (
              <line
                key={`grid-${t.key}`}
                x1={t.x}
                x2={t.x}
                y1={PAD_T}
                y2={H + 4 + VOL_H}
                stroke="var(--border)"
                strokeWidth="1"
                strokeDasharray="2 5"
                opacity="0.45"
              />
            ))}
          {/* 價格區間參考線 */}
          {[0, 0.5, 1].map((t) => {
            const yy = PAD_T + t * geom.plotH;
            return (
              <g key={t}>
                <line
                  x1={PAD_L}
                  x2={W - PAD_R}
                  y1={yy}
                  y2={yy}
                  stroke="var(--border)"
                  strokeWidth="1"
                  strokeDasharray="3 4"
                  opacity="0.7"
                />
                <text
                  x={W - PAD_R}
                  y={yy - 3}
                  textAnchor="end"
                  fontSize="9"
                  fill="var(--muted-foreground)"
                  className="num"
                >
                  {fmtPrice(geom.max - t * (geom.max - geom.min))}
                </text>
              </g>
            );
          })}
          <polygon points={geom.area} fill={stroke} opacity="0.08" />
          <polyline
            points={geom.line}
            fill="none"
            stroke={stroke}
            strokeWidth="1.8"
            strokeLinejoin="round"
            strokeLinecap="round"
          />
          <circle
            cx={PAD_L + (W - PAD_L - PAD_R)}
            cy={PAD_T + (1 - (geom.last.close - geom.min) / (geom.max - geom.min || 1)) * geom.plotH}
            r="3"
            fill={stroke}
          />
          {/* 成交量長條 */}
          {geom.bars.map((b, i) => (
            <rect
              key={i}
              x={b.x}
              y={H + 4 + (VOL_H - b.h)}
              width={geom.barW}
              height={b.h}
              fill={b.up ? "var(--up)" : "var(--down)"}
              opacity="0.45"
            />
          ))}
          <text x={PAD_L} y={H + 2} fontSize="9" fill="var(--muted-foreground)">
            成交量（張）· 最大 {fmtLots(Math.max(...points.map((p) => p.lots)))}
          </text>
          {/* X 軸時間刻度 */}
          {geom.ticks.map((t) => (
            <g key={t.key}>
              <line
                x1={t.x}
                x2={t.x}
                y1={H + 4 + VOL_H}
                y2={H + 4 + VOL_H + 4}
                stroke="var(--border)"
                strokeWidth="1"
              />
              <text
                x={t.x}
                y={H + VOL_H + 18}
                fontSize="9"
                fill="var(--muted-foreground)"
                textAnchor={t.anchor}
                className="num"
              >
                {t.label}
              </text>
            </g>
          ))}
        </svg>
      </div>
    </div>
  );
}

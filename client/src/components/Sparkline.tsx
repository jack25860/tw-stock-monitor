import { cn } from "@/lib/utils";

interface Props {
  /** 近 N 個交易日收盤價（由舊到新）；null / 少於 2 點時不畫 */
  data: number[] | null | undefined;
  width?: number;
  height?: number;
  className?: string;
}

/** 清單用迷你走勢線：純 SVG polyline，紅漲綠跌（依區間首尾比較） */
export function Sparkline({ data, width = 88, height = 26, className }: Props) {
  if (!data || data.length < 2) {
    return <span className={cn("num text-[11px] text-muted-foreground", className)}>—</span>;
  }
  const min = Math.min(...data);
  const max = Math.max(...data);
  const span = max - min || 1;
  const pad = 2;
  const w = width - pad * 2;
  const h = height - pad * 2;
  const pts = data
    .map((v, i) => {
      const x = pad + (i / (data.length - 1)) * w;
      const y = pad + (1 - (v - min) / span) * h;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
  const up = data[data.length - 1] >= data[0];
  const stroke = up ? "var(--up)" : "var(--down)";
  const last = data[data.length - 1];
  const lastX = pad + w;
  const lastY = pad + (1 - (last - min) / span) * h;

  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      className={cn("block overflow-visible", className)}
      role="img"
      aria-label={`近 ${data.length} 日走勢`}
    >
      <polyline
        points={pts}
        fill="none"
        stroke={stroke}
        strokeWidth="1.4"
        strokeLinejoin="round"
        strokeLinecap="round"
        opacity="0.9"
      />
      <circle cx={lastX} cy={lastY} r="1.8" fill={stroke} />
    </svg>
  );
}

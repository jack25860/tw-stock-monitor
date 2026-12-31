// ── 共用型別與格式化工具（client / server 皆可使用）

export type Market = "tse" | "otc";

export interface Quote {
  code: string;
  name: string;
  market: Market;
  /** 最新成交價；盤後或未成交時為 null（改用昨收） */
  price: number | null;
  /** 昨收 */
  prevClose: number | null;
  /** 開盤 */
  open: number | null;
  high: number | null;
  low: number | null;
  /** 漲跌 */
  change: number | null;
  /** 漲跌幅 % */
  changePercent: number | null;
  /** 當日累計成交量（張） */
  volumeLots: number | null;
  /** 當日累計成交值（元），MIS 不提供，用均價 × 量估算 */
  tradeValue: number | null;
  /** 當盤成交量（張） */
  lastVolumeLots: number | null;
  /** 揭示時間 HH:MM:SS */
  time: string | null;
  /** 交易日 yyyymmdd */
  date: string | null;
  /** 是否為盤中即時報價（false = 收盤後沿用最後成交價） */
  live: boolean;
  /** 資料來源標記 */
  source: "mis" | "close";
}

export interface InstitutionRow {
  /** 外資及陸資（不含外資自營商） */
  foreign: { buy: number; sell: number; net: number };
  /** 外資自營商 */
  foreignDealer: { buy: number; sell: number; net: number };
  /** 投信 */
  trust: { buy: number; sell: number; net: number };
  /** 自營商（自行買賣 + 避險） */
  dealer: { buy: number; sell: number; net: number };
  /** 自營商自行買賣 */
  dealerSelf: { buy: number; sell: number; net: number };
  /** 自營商避險 */
  dealerHedge: { buy: number; sell: number; net: number };
  /** 三大法人合計買賣超 */
  total: number;
}

export interface InstitutionPayload {
  code: string;
  name: string;
  /** 資料日期 yyyy-mm-dd */
  date: string | null;
  market: Market;
  row: InstitutionRow;
  /** 三大法人合計佔當日成交量比率 %（需 quote 才計算） */
  netRatioPercent: number | null;
  source: string;
}

/** 成交量異常爆量判定 */
export type VolumeLevel = "explosive" | "heavy" | "elevated";

export interface VolumeStat {
  /** 近 N 個交易日平均成交量（張）；不含當日 */
  avgLots: number;
  /** 取樣的交易日數（最多 20） */
  days: number;
  /** 估計全日成交量（張）：盤中依交易時間進度推估；收盤後 = 當日量 */
  estLots: number;
  /** 量比 = 估計全日量 ÷ 均量 */
  ratio: number;
  /** 爆量等級：explosive ≥3 倍、heavy ≥2 倍、elevated ≥1.5 倍 */
  level: VolumeLevel | null;
  /** 盤中交易時間進度 0~1（非盤中為 null） */
  sessionProgress: number | null;
}

/** 日線走勢的一點：收盤價 + 成交量 */
export interface TrendPoint {
  /** 交易日 yyyy-mm-dd */
  date: string;
  /** 分時走勢的時刻 HH:MM（僅 interval = intraday 時提供） */
  time?: string;
  /** 收盤價（元） */
  close: number;
  /** 成交量（張） */
  lots: number;
}

export interface TrendPayload {
  code: string;
  market: Market;
  points: TrendPoint[];
  source: string;
}

/** 走勢圖週期：分時 / 每日 / 每週 / 每月 */
export type TrendInterval = "intraday" | "day" | "week" | "month";

export const TREND_INTERVAL_LABEL: Record<TrendInterval, string> = {
  intraday: "分時",
  day: "每日",
  week: "每週",
  month: "每月",
};

/** 台股盤中交易時段（分鐘，自 00:00 起算）：09:00 ~ 13:30 */
export const SESSION_START_MIN = 9 * 60;
export const SESSION_END_MIN = 13 * 60 + 30;

/** 分時走勢的 X 軸刻度（HH:MM） */
export const INTRADAY_TICKS = ["09:00", "10:00", "11:00", "12:00", "13:00", "13:30"];

/** "HH:MM" → 自 00:00 起算的分鐘數 */
export function hhmmToMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
}

/** 每個週期需要的回溯月數（日線 3 個月、週線 12 個月、月線 36 個月） */
export const TREND_INTERVAL_MONTHS: Record<TrendInterval, number> = {
  intraday: 0,
  day: 3,
  week: 12,
  month: 36,
};

/** 每個週期顯示的點數上限 */
export const TREND_INTERVAL_POINTS: Record<TrendInterval, number> = {
  intraday: 300,
  day: 60,
  week: 52,
  month: 36,
};

/** 取該日期所屬週的星期一（yyyy-mm-dd） */
function weekKey(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  const dow = (d.getUTCDay() + 6) % 7; // 週一 = 0
  d.setUTCDate(d.getUTCDate() - dow);
  return d.toISOString().slice(0, 10);
}

/**
 * 把日線資料聚合成週線或月線：
 * 收盤價取該期間最後一個交易日收盤，成交量為期間加總，日期標在期間最後一個交易日。
 */
export function aggregateTrend(points: TrendPoint[], interval: TrendInterval): TrendPoint[] {
  if (interval === "day" || interval === "intraday") return points;
  const buckets = new Map<string, TrendPoint>();
  for (const p of points) {
    const key = interval === "week" ? weekKey(p.date) : p.date.slice(0, 7);
    const cur = buckets.get(key);
    if (cur) {
      cur.close = p.close;
      cur.lots += p.lots;
      cur.date = p.date;
    } else {
      buckets.set(key, { date: p.date, close: p.close, lots: p.lots });
    }
  }
  return [...buckets.values()].sort((a, b) => a.date.localeCompare(b.date));
}

export const VOLUME_LEVEL_LABEL: Record<VolumeLevel, string> = {
  explosive: "爆量",
  heavy: "大量",
  elevated: "量增",
};

/** 量比門檻（倍） */
export const VOLUME_BURST_MIN_RATIO = 1.5;

export interface SearchHit {
  code: string;
  name: string;
  market: Market;
  industry: string | null;
  watched: boolean;
}

/** 張數（千股）→ 顯示字串 */
export function fmtLots(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return "—";
  return Math.round(v).toLocaleString("en-US");
}

/** 元 → 億/萬 */
export function fmtValue(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v) || v === 0) return "—";
  if (Math.abs(v) >= 1e8) return `${(v / 1e8).toFixed(2)} 億`;
  if (Math.abs(v) >= 1e4) return `${(v / 1e4).toFixed(0)} 萬`;
  return Math.round(v).toLocaleString("en-US");
}

export function fmtPrice(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return "—";
  return v >= 100 ? v.toFixed(1) : v.toFixed(2);
}

export function fmtSigned(v: number | null | undefined, digits = 2): string {
  if (v == null || !Number.isFinite(v)) return "—";
  const s = v.toFixed(digits);
  return v > 0 ? `+${s}` : s;
}

/** 台股慣例：紅漲、綠跌、平盤灰 */
export function toneClass(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v) || v === 0) return "text-flat";
  return v > 0 ? "text-up" : "text-down";
}

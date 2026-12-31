// ── GitHub Pages 版：以瀏覽器直接向證交所公開端點取資料的資料層 ────────────────
// 這個檔案只在 static 版本被使用（vite.pages.config.ts 把 `@/_core/trpc` 指向這裡），
// 讓既有頁面元件不用改一行就能跑在沒有後端／沒有資料庫的 GitHub Pages 上。
//
// 可用的端點（實測都有 Access-Control-Allow-Origin: *，瀏覽器可直連）：
//   • 收盤行情清單  openapi.twse.com.tw/v1/exchangeReport/STOCK_DAY_ALL
//   • 個股日線      www.twse.com.tw/rwd/zh/afterTrading/STOCK_DAY
//   • 三大法人      www.twse.com.tw/rwd/zh/fund/T86
//   • 上市股票清單  openapi.twse.com.tw/v1/opendata/t187ap03_L
//   • 盤中即時報價  鉅亨網 ws.api.cnyes.com（quote/quotes、charting/history）
// 無法直連的：mis.twse.com.tw（即時報價，沒有 CORS 標頭）、櫃買中心（沒有 CORS 標頭）。
// 因此本版上櫃個股與其法人資料顯示為無法取得（不造假）。
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { aggregateTrend, TREND_INTERVAL_MONTHS, TREND_INTERVAL_POINTS } from "@shared/stock";
import type {
  InstitutionRow,
  Market,
  Quote,
  SearchHit,
  TrendInterval,
  TrendPoint,
  VolumeLevel,
  VolumeStat,
} from "@shared/stock";

export const UNREACHABLE_MESSAGE = "無法連線到證交所公開資料，請確認網路連線後再試。";

interface QueryOpts {
  enabled?: boolean;
  staleTime?: number;
  retry?: boolean;
  refetchInterval?: number;
  refetchOnWindowFocus?: boolean;
}

// ── 快取（記憶體；同一分頁內共用） ────────────────────────────────────────────
const memo = new Map<string, { at: number; value: unknown }>();

async function cached<T>(key: string, ttl: number, load: () => Promise<T>): Promise<T> {
  const hit = memo.get(key);
  if (hit && Date.now() - hit.at < ttl) return hit.value as T;
  const value = await load();
  memo.set(key, { at: Date.now(), value });
  return value;
}

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { headers: { Accept: "application/json" } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as T;
}

// ── 數值 / 日期解析 ─────────────────────────────────────────────────────────
function num(v: unknown): number | null {
  if (v == null) return null;
  const s = (typeof v === "string" || typeof v === "number" ? String(v) : "").replace(/,/g, "").trim();
  if (!s || s === "-" || s === "--") return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** 民國年 115/12/01 或 1151230 → yyyy-mm-dd */
function rocDate(input: string | null | undefined): string | null {
  if (!input) return null;
  const digits = input.replace(/[^0-9]/g, "");
  if (digits.length !== 7 && digits.length !== 8) return null;
  const year = digits.length === 7 ? Number(digits.slice(0, 3)) + 1911 : Number(digits.slice(0, 4));
  const mm = digits.slice(-4, -2);
  const dd = digits.slice(-2);
  return `${year}-${mm}-${dd}`;
}

function todayTaipei(): string {
  const taipei = new Date(Date.now() + 8 * 3600 * 1000);
  return taipei.toISOString().slice(0, 10);
}

function shiftDate(date: string, days: number): string {
  const dt = new Date(`${date}T00:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

function monthList(anchor: string, count: number): string[] {
  const [y, m] = anchor.split("-").map(Number);
  const out: string[] = [];
  for (let k = 0; k < count; k++) {
    let yy = y;
    let mm = m - k;
    while (mm <= 0) {
      mm += 12;
      yy -= 1;
    }
    out.push(`${yy}-${String(mm).padStart(2, "0")}`);
  }
  return out;
}

// ── 自選清單（localStorage） ─────────────────────────────────────────────────
export interface WatchItem {
  id: string;
  code: string;
  name: string;
  market: string;
}

const STORAGE_KEY = "tw-stock-monitor:watchlist:v1";
export const WATCHLIST_MAX = 60;

/** 第一次開啟時給的預設清單（使用者隨手可移除） */
const SEED: WatchItem[] = [
  { id: "225f1f1e-0000-4000-8000-000000000001", code: "2330", name: "台積電", market: "tse" },
  { id: "225f1f1e-0000-4000-8000-000000000002", code: "2317", name: "鴻海", market: "tse" },
  { id: "225f1f1e-0000-4000-8000-000000000003", code: "2454", name: "聯發科", market: "tse" },
];

function readWatch(): WatchItem[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw == null) {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(SEED));
      return [...SEED];
    }
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((x): x is WatchItem => !!x && typeof (x as WatchItem).code === "string")
      .map((x) => ({ id: x.id, code: x.code, name: x.name ?? x.code, market: x.market ?? "tse" }));
  } catch {
    return [];
  }
}

function writeWatch(items: WatchItem[]): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
  } catch {
    // 無痕模式或空間不足時忽略：至少本分頁的查詢會失效重讀
  }
}

// ── 上市股票清單（搜尋用） ───────────────────────────────────────────────────
interface SymRow {
  公司代號?: string;
  公司簡稱?: string;
  產業別?: string;
}

async function loadSymbols(): Promise<SearchHit[]> {
  return cached("symbols", 6 * 3600_000, async () => {
    const rows = await getJson<SymRow[]>("https://openapi.twse.com.tw/v1/opendata/t187ap03_L");
    const out: SearchHit[] = [];
    for (const r of rows ?? []) {
      const code = (r["公司代號"] ?? "").trim();
      const name = (r["公司簡稱"] ?? "").trim();
      if (!code || !name) continue;
      out.push({ code, name, market: "tse", industry: (r["產業別"] ?? "").trim() || null, watched: false });
    }
    return out;
  });
}

async function searchSymbols(query: string, limit: number): Promise<SearchHit[]> {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const rows = await loadSymbols();
  const watched = new Set(readWatch().map((w) => w.code));
  const exact: SearchHit[] = [];
  const prefix: SearchHit[] = [];
  const loose: SearchHit[] = [];
  for (const r of rows) {
    const code = r.code.toLowerCase();
    const name = r.name.toLowerCase();
    if (code === q) exact.push(r);
    else if (code.startsWith(q) || name.startsWith(q)) prefix.push(r);
    else if (code.includes(q) || name.includes(q)) loose.push(r);
    if (exact.length + prefix.length >= limit * 4) break;
  }
  return [...exact, ...prefix, ...loose].slice(0, limit).map((r) => ({ ...r, watched: watched.has(r.code) }));
}

// ── 收盤行情（STOCK_DAY_ALL） ────────────────────────────────────────────────
interface SdaRow {
  Date?: string;
  Code?: string;
  Name?: string;
  TradeVolume?: string;
  TradeValue?: string;
  OpeningPrice?: string;
  HighestPrice?: string;
  LowestPrice?: string;
  ClosingPrice?: string;
  Change?: string;
}

interface CloseBook {
  date: string | null;
  map: Map<string, Quote>;
}

function parseChange(v: unknown): number | null {
  if (v == null) return null;
  const s = (typeof v === "string" || typeof v === "number" ? String(v) : "").trim();
  if (s.startsWith("X")) return 0; // X0.00 = 除權息，漲跌以 0 計
  return num(s);
}

async function loadCloseBook(): Promise<CloseBook> {
  return cached("close", 10_000, async () => {
    const rows = await getJson<SdaRow[]>("https://openapi.twse.com.tw/v1/exchangeReport/STOCK_DAY_ALL");
    const map = new Map<string, Quote>();
    let latest: string | null = null;
    for (const r of rows ?? []) {
      const code = (r.Code ?? "").trim();
      if (!code) continue;
      const date = rocDate(r.Date);
      if (date && (!latest || date > latest)) latest = date;
      const price = num(r.ClosingPrice);
      const change = parseChange(r.Change);
      const prevClose = price != null && change != null ? price - change : null;
      const volumeRaw = num(r.TradeVolume);
      const volumeLots = volumeRaw != null ? volumeRaw / 1000 : null;
      map.set(code, {
        code,
        name: (r.Name ?? "").trim(),
        market: "tse",
        price: price ?? prevClose,
        prevClose,
        open: num(r.OpeningPrice),
        high: num(r.HighestPrice),
        low: num(r.LowestPrice),
        change: change ?? null,
        changePercent: change != null && prevClose ? (change / prevClose) * 100 : null,
        volumeLots,
        tradeValue: num(r.TradeValue),
        lastVolumeLots: null,
        time: null,
        date,
        live: false,
        source: "close",
      });
    }
    return { date: latest, map };
  });
}

// ── 個股日線（STOCK_DAY） ────────────────────────────────────────────────────
interface DayRow {
  date: string;
  lots: number;
  close: number | null;
}

async function loadMonth(code: string, ym: string): Promise<DayRow[]> {
  return cached(`hist:${code}:${ym}`, 15 * 60_000, async () => {
    const url = `https://www.twse.com.tw/rwd/zh/afterTrading/STOCK_DAY?date=${ym.replace("-", "")}01&stockNo=${encodeURIComponent(code)}&response=json`;
    const body = await getJson<{ stat?: string; data?: string[][] }>(url);
    if (body.stat !== "OK" || !Array.isArray(body.data)) return [];
    const rows: DayRow[] = [];
    for (const r of body.data) {
      const date = rocDate(r[0]);
      const shares = num(r[1]);
      if (!date || shares == null) continue;
      const close = num(r[6]);
      rows.push({ date, lots: shares / 1000, close: close != null && close > 0 ? close : null });
    }
    return rows;
  });
}

async function loadHistory(code: string, anchor: string, months: number): Promise<DayRow[]> {
  const chunks = await Promise.all(monthList(anchor, months).map((ym) => loadMonth(code, ym)));
  const byDate = new Map<string, DayRow>();
  for (const r of chunks.flat()) byDate.set(r.date, r);
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

// ── 三大法人（T86） ─────────────────────────────────────────────────────────
async function loadInstiDay(date: string): Promise<Map<string, InstitutionRow> | null> {
  return cached(`t86:${date}`, 20 * 60_000, async () => {
    const body = await getJson<{ stat?: string; data?: string[][] }>(
      `https://www.twse.com.tw/rwd/zh/fund/T86?date=${date.replace(/-/g, "")}&selectType=ALLBUT0999&response=json`,
    );
    if (body.stat !== "OK" || !Array.isArray(body.data)) return null;
    const map = new Map<string, InstitutionRow>();
    for (const r of body.data) {
      const code = (r[0] ?? "").trim();
      if (!code) continue;
      const fBuy = num(r[2]) ?? 0, fSell = num(r[3]) ?? 0, fNet = num(r[4]) ?? 0;
      const fdBuy = num(r[5]) ?? 0, fdSell = num(r[6]) ?? 0, fdNet = num(r[7]) ?? 0;
      const tBuy = num(r[8]) ?? 0, tSell = num(r[9]) ?? 0, tNet = num(r[10]) ?? 0;
      const dNet = num(r[11]) ?? 0;
      const dsBuy = num(r[12]) ?? 0, dsSell = num(r[13]) ?? 0, dsNet = num(r[14]) ?? 0;
      const dhBuy = num(r[15]) ?? 0, dhSell = num(r[16]) ?? 0, dhNet = num(r[17]) ?? 0;
      const total = num(r[18]) ?? fNet + tNet + dNet;
      map.set(code, {
        foreign: { buy: fBuy / 1000, sell: fSell / 1000, net: fNet / 1000 },
        foreignDealer: { buy: fdBuy / 1000, sell: fdSell / 1000, net: fdNet / 1000 },
        trust: { buy: tBuy / 1000, sell: tSell / 1000, net: tNet / 1000 },
        dealer: { buy: (dsBuy + dhBuy) / 1000, sell: (dsSell + dhSell) / 1000, net: dNet / 1000 },
        dealerSelf: { buy: dsBuy / 1000, sell: dsSell / 1000, net: dsNet / 1000 },
        dealerHedge: { buy: dhBuy / 1000, sell: dhSell / 1000, net: dhNet / 1000 },
        total: total / 1000,
      });
    }
    return map;
  });
}

async function loadInstitutionFor(
  code: string,
  anchor: string,
): Promise<{ date: string; row: InstitutionRow } | null> {
  let date = anchor;
  for (let i = 0; i < 7; i++) {
    const map = await loadInstiDay(date);
    const row = map?.get(code);
    if (row) return { date, row };
    date = shiftDate(date, -1);
  }
  return null;
}

// ── 資料組裝 ────────────────────────────────────────────────────────────────
export interface BoardData {
  items: { id: string; code: string; name: string; market: string }[];
  quotes: (Quote | null)[];
  volume: (VolumeStat | null)[];
  sparklines: (number[] | null)[];
  fetchedAt: string;
}

// ── 盤中即時報價（鉅亨網公開 API，有 CORS 標頭，盤中會更新） ──────────────────
// 證交所 MIS 沒有 CORS 標頭，瀏覽器無法直連；鉅亨網的報價端點可以，
// 因此靜態版改用它取盤中即時價，抓不到時退回 STOCK_DAY_ALL 收盤行情。
interface CnyesQuote {
  "0"?: string;
  "6"?: number;
  "11"?: number;
  "12"?: number;
  "13"?: number;
  "19"?: number;
  "21"?: number;
  "56"?: number;
  "200007"?: number;
  "200009"?: string;
  "200010"?: string;
  "200013"?: number;
  "200067"?: number;
}

async function loadLiveQuotes(codes: string[]): Promise<Map<string, Quote>> {
  const out = new Map<string, Quote>();
  if (codes.length === 0) return out;
  const symbols = codes.map((c) => `TWS:${c}:STOCK`).join(",");
  const url = `https://ws.api.cnyes.com/ws/api/v1/quote/quotes/${encodeURIComponent(symbols)}`;
  const body = await getJson<{ statusCode?: number; data?: CnyesQuote[] }>(url);
  if (body?.statusCode !== 200 || !Array.isArray(body.data)) return out;

  for (const d of body.data) {
    const code = (d["200010"] ?? "").trim();
    if (!code) continue;
    const price = num(d["6"]);
    const prevClose = num(d["21"]);
    const change = num(d["11"]);
    const volumeLots = num(d["200013"]);
    const ts = num(d["200007"]);
    const date = ts ? new Date(ts * 1000 + 8 * 3600 * 1000).toISOString().slice(0, 10) : null;
    const time = ts
      ? new Date(ts * 1000 + 8 * 3600 * 1000).toISOString().slice(11, 19)
      : null;
    out.set(code, {
      code,
      name: (d["200009"] ?? "").trim(),
      market: "tse",
      price: price ?? prevClose,
      prevClose,
      open: num(d["19"]),
      high: num(d["12"]),
      low: num(d["13"]),
      change: change ?? null,
      changePercent: num(d["56"]),
      volumeLots,
      tradeValue: num(d["200067"]),
      lastVolumeLots: null,
      time,
      date,
      live: true,
      source: "mis",
    });
  }
  return out;
}

/** 台股盤中交易時間進度 0~1（09:00–13:30）；非盤中回傳 null */
function sessionProgressNow(now = new Date()): number | null {
  const taipei = new Date(now.getTime() + 8 * 3600 * 1000);
  const day = taipei.getUTCDay();
  if (day === 0 || day === 6) return null;
  const mins = taipei.getUTCHours() * 60 + taipei.getUTCMinutes();
  if (mins < 9 * 60 || mins >= 13 * 60 + 30) return null;
  return Math.min(1, Math.max(0.06, (mins - 9 * 60) / 270));
}

async function fetchBoard(): Promise<BoardData> {
  const items = readWatch();
  if (items.length === 0) {
    return { items: [], quotes: [], volume: [], sparklines: [], fetchedAt: new Date().toISOString() };
  }
  const book = await loadCloseBook();
  const anchor = book.date ?? todayTaipei();

  // 先取盤中即時報價（每次重新整理都重新抓，不快取），失敗才退回收盤行情
  let live = new Map<string, Quote>();
  try {
    live = await loadLiveQuotes(items.map((it) => it.code));
  } catch {
    // 即時報價失敗時退回收盤行情
  }

  const quotes: (Quote | null)[] = items.map((it) => {
    const lq = live.get(it.code);
    if (lq) return lq;
    return it.market === "tse" ? (book.map.get(it.code) ?? null) : null;
  });
  const volume: (VolumeStat | null)[] = items.map(() => null);
  const sparklines: (number[] | null)[] = items.map(() => null);
  const progress = sessionProgressNow();

  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      const it = items[i];
      const q = quotes[i];
      if (it.market !== "tse" || !q) continue;
      try {
        const rows = await loadHistory(it.code, anchor, 2);
        const prior = rows.filter((r) => r.date < (q.date ?? anchor)).slice(-20);
        if (prior.length >= 5) {
          const avg = prior.reduce((s, r) => s + r.lots, 0) / prior.length;
          const liveProgress = q.live ? progress : null;
          const est = liveProgress != null ? (q.volumeLots ?? 0) / liveProgress : (q.volumeLots ?? 0);
          const ratio = avg > 0 ? est / avg : 0;
          const level: VolumeLevel | null =
            ratio >= 3 ? "explosive" : ratio >= 2 ? "heavy" : ratio >= 1.5 ? "elevated" : null;
          volume[i] = { avgLots: avg, days: prior.length, estLots: est, ratio, level, sessionProgress: liveProgress };
        }
        const closes = rows
          .filter((r) => r.close != null)
          .slice(-20)
          .map((r) => r.close as number);
        if (closes.length >= 2) sparklines[i] = closes;
      } catch {
        // 單檔失敗不影響其他
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, items.length) }, worker));
  return { items, quotes, volume, sparklines, fetchedAt: new Date().toISOString() };
}

type TrendResult =
  | { available: true; code: string; market: Market; points: TrendPoint[]; source: string }
  | { available: false; code: string; market: Market; message: string };

/** 分時走勢（當日盤中，1 分鐘一根）：鉅亨網公開 charting history，有 CORS 標頭 */
async function fetchIntraday(code: string, market: Market): Promise<TrendResult> {
  const now = Math.floor(Date.now() / 1000);
  const from = now - 5 * 86400;
  const symbol = `TWS:${code}:STOCK`;
  try {
    const body = await getJson<{
      statusCode?: number;
      data?: { s?: string; t?: number[]; c?: number[]; v?: number[] };
    }>(
      `https://ws.api.cnyes.com/ws/api/v1/charting/history?resolution=1&symbol=${encodeURIComponent(symbol)}&from=${from}&to=${now}`,
    );
    const d = body?.data;
    if (!d || d.s !== "ok" || !Array.isArray(d.t) || d.t.length === 0) {
      return { available: false, code, market, message: "此檔尚無當日分時走勢資料" };
    }
    const rows = d.t
      .map((ts, i) => ({ ts, close: d.c?.[i] ?? null, lots: d.v?.[i] ?? 0 }))
      .filter((r) => r.close != null && r.close > 0)
      .sort((a, b) => a.ts - b.ts);
    if (rows.length < 2) {
      return { available: false, code, market, message: "此檔尚無當日分時走勢資料" };
    }
    const dayOf = (ts: number) => new Date(ts * 1000 + 8 * 3600 * 1000).toISOString().slice(0, 10);
    const lastDay = dayOf(rows[rows.length - 1].ts);
    const points: TrendPoint[] = rows
      .filter((r) => dayOf(r.ts) === lastDay)
      .map((r) => ({
        date: lastDay,
        time: new Date(r.ts * 1000 + 8 * 3600 * 1000).toISOString().slice(11, 16),
        close: r.close as number,
        lots: Math.round(r.lots),
      }));
    if (points.length < 2) {
      return { available: false, code, market, message: "此檔尚無當日分時走勢資料" };
    }
    return { available: true, code, market, points, source: "鉅亨網 分時走勢（1 分鐘）" };
  } catch {
    return { available: false, code, market, message: "無法取得分時走勢資料" };
  }
}

async function fetchTrend(
  code: string,
  market: Market | undefined,
  interval: TrendInterval = "day",
): Promise<TrendResult> {
  const mkt: Market = market ?? "tse";
  if (interval === "intraday") return fetchIntraday(code, mkt);
  const book = await loadCloseBook();
  const anchor = book.date ?? todayTaipei();
  try {
    const rows = await loadHistory(code, anchor, TREND_INTERVAL_MONTHS[interval]);
    const daily: TrendPoint[] = rows
      .filter((r) => r.close != null)
      .map((r) => ({ date: r.date, close: r.close as number, lots: Math.round(r.lots) }));
    const points = aggregateTrend(daily, interval).slice(-TREND_INTERVAL_POINTS[interval]);
    if (points.length < 2) {
      return { available: false, code, market: mkt, message: "證交所尚未提供此檔的日線資料" };
    }
    return { available: true, code, market: mkt, points, source: "證交所 STOCK_DAY 每日行情" };
  } catch {
    return { available: false, code, market: mkt, message: "無法取得證交所日線資料" };
  }
}

type InstitutionResult =
  | {
      available: true;
      code: string;
      name: string;
      date: string | null;
      market: Market;
      row: InstitutionRow;
      netRatioPercent: number | null;
      source: string;
    }
  | { available: false; code: string; market: Market; message: string };

async function fetchInstitution(code: string, market: Market | undefined): Promise<InstitutionResult> {
  const mkt: Market = market ?? "tse";
  if (mkt !== "tse") {
    return {
      available: false,
      code,
      market: mkt,
      message: "GitHub Pages 版由瀏覽器直接向證交所取資料；櫃買中心未開放跨網域讀取，上櫃個股暫無三大法人資料。",
    };
  }
  const book = await loadCloseBook();
  const anchor = book.date ?? todayTaipei();
  const hit = await loadInstitutionFor(code, anchor);
  if (!hit) {
    return {
      available: false,
      code,
      market: "tse",
      message: "證交所尚未公布此檔的三大法人買賣超（可能為新上市，或當日資料尚未公布）。",
    };
  }
  const q = book.map.get(code);
  const volumeLots = q?.volumeLots ?? null;
  return {
    available: true,
    code,
    name: q?.name ?? "",
    date: hit.date,
    market: "tse",
    row: hit.row,
    netRatioPercent: volumeLots && volumeLots > 0 ? (hit.row.total / volumeLots) * 100 : null,
    source: "證交所 T86 三大法人買賣超日報",
  };
}

// ── 新增 / 移除 ─────────────────────────────────────────────────────────────
async function addWatch(codeInput: string): Promise<WatchItem> {
  const code = codeInput.trim().toUpperCase();
  if (!/^[0-9]{4,6}[A-Z]?$/.test(code)) throw new Error("股票代號格式不正確（例如 2330、2454）");
  const items = readWatch();
  if (items.some((i) => i.code === code)) throw new Error(`監控清單中已經有 ${code}`);
  if (items.length >= WATCHLIST_MAX) throw new Error(`自選清單最多 ${WATCHLIST_MAX} 檔`);
  const syms = await loadSymbols();
  const hit = syms.find((s) => s.code === code);
  if (!hit) throw new Error(`找不到上市股票代號 ${code}（GitHub Pages 版僅支援上市股票）`);
  const item: WatchItem = { id: crypto.randomUUID(), code, name: hit.name, market: "tse" };
  writeWatch([item, ...items]);
  return item;
}

function removeWatch(code: string): WatchItem {
  const items = readWatch();
  const hit = items.find((i) => i.code === code);
  if (!hit) throw new Error(`監控清單中找不到 ${code}`);
  writeWatch(items.filter((i) => i.code !== code));
  return hit;
}

// ── React Query 掛勾（介面刻意與 tRPC 的用法一致，頁面元件不用改） ────────────
const BOARD_KEY = ["static", "board"] as const;

function useBoardQuery(_input: undefined, opts: QueryOpts = {}) {
  return useQuery({
    queryKey: BOARD_KEY,
    queryFn: fetchBoard,
    enabled: opts.enabled ?? true,
    staleTime: opts.staleTime,
    retry: opts.retry ?? false,
    refetchInterval: opts.refetchInterval,
    refetchOnWindowFocus: opts.refetchOnWindowFocus ?? true,
  });
}

function useSearchQuery(input: { query: string; limit?: number }, opts: QueryOpts = {}) {
  const limit = input.limit ?? 10;
  return useQuery({
    queryKey: ["static", "search", input.query, limit],
    queryFn: () => searchSymbols(input.query, limit),
    enabled: (opts.enabled ?? true) && input.query.trim().length > 0,
    staleTime: opts.staleTime ?? 60_000,
    retry: false,
  });
}

function useTrendQuery(
  input: { code: string; market?: Market; interval?: TrendInterval },
  opts: QueryOpts = {},
) {
  const interval = input.interval ?? "day";
  return useQuery({
    queryKey: ["static", "trend", input.code, input.market ?? "", interval],
    queryFn: () => fetchTrend(input.code, input.market, interval),
    enabled: !!input.code && (opts.enabled ?? true),
    staleTime: opts.staleTime ?? (interval === "intraday" ? 2_000 : 5 * 60_000),
    refetchInterval: opts.refetchInterval ?? (interval === "intraday" ? 3_000 : undefined),
    retry: false,
  });
}

function useInstitutionQuery(input: { code: string; market?: Market }, opts: QueryOpts = {}) {
  return useQuery({
    queryKey: ["static", "institution", input.code, input.market ?? ""],
    queryFn: () => fetchInstitution(input.code, input.market),
    enabled: !!input.code && (opts.enabled ?? true),
    staleTime: opts.staleTime ?? 5 * 60_000,
    retry: false,
  });
}

function useAddMutation(opts: {
  onSuccess?: (row: WatchItem) => void | Promise<void>;
  onError?: (e: Error) => void;
} = {}) {
  const qc = useQueryClient();
  return useMutation<WatchItem, Error, { code: string }>({
    mutationFn: ({ code }) => addWatch(code),
    onSuccess: async (row) => {
      await qc.invalidateQueries({ queryKey: BOARD_KEY });
      await qc.invalidateQueries({ queryKey: ["static", "search"] });
      await opts.onSuccess?.(row);
    },
    onError: (e) => opts.onError?.(e),
  });
}

function useRemoveMutation(opts: {
  onSuccess?: (row: WatchItem) => void | Promise<void>;
  onError?: (e: Error) => void;
} = {}) {
  const qc = useQueryClient();
  return useMutation<WatchItem, Error, { code: string }>({
    mutationFn: ({ code }) => Promise.resolve(removeWatch(code)),
    onSuccess: async (row) => {
      await qc.invalidateQueries({ queryKey: BOARD_KEY });
      await opts.onSuccess?.(row);
    },
    onError: (e) => opts.onError?.(e),
  });
}

function useUtils() {
  const qc = useQueryClient();
  return {
    stock: {
      board: { invalidate: () => qc.invalidateQueries({ queryKey: BOARD_KEY }) },
      search: { invalidate: () => qc.invalidateQueries({ queryKey: ["static", "search"] }) },
    },
  };
}

export const trpc = {
  useUtils,
  stock: {
    board: { useQuery: useBoardQuery },
    search: { useQuery: useSearchQuery },
    add: { useMutation: useAddMutation },
    remove: { useMutation: useRemoveMutation },
    trend: { useQuery: useTrendQuery },
    institution: { useQuery: useInstitutionQuery },
  },
};

// ── 台灣證券交易所 / 櫃買中心：公開資料抓取與正規化 ────────────────────────
// 全部為官方免費公開端點，伺服器端 outbound HTTP：
//   • 即時報價：mis.twse.com.tw getStockInfo.jsp（上市 tse_ / 上櫃 otc_）
//   • 收盤行情：TWSE OpenAPI STOCK_DAY_ALL、TPEx OpenAPI daily close quotes
//   • 三大法人：TWSE T86、TPEx insti/dailyTrade（或 openapi 備援）
//   • 股票清單：TWSE t187ap03_L、TPEx mopsfin_t187ap03_O
//   • 分時走勢：鉅亨網 ws.api.cnyes.com charting/history（1 分鐘）
import { outboundFetch } from "../_core/fetch";
import { aggregateTrend, TREND_INTERVAL_MONTHS, TREND_INTERVAL_POINTS } from "../../shared/stock";
import type { InstitutionPayload, InstitutionRow, Market, Quote, SearchHit, TrendInterval, TrendPoint, VolumeLevel, VolumeStat } from "../../shared/stock";

const UA = "Mozilla/5.0 (compatible; TwStockBoard/1.0)";
const TIMEOUT = 12_000;

async function getJson<T>(url: string): Promise<T | null> {
  try {
    const res = await outboundFetch(url, { timeoutMs: TIMEOUT, headers: { "User-Agent": UA, Accept: "application/json" } });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

async function getText(url: string): Promise<string | null> {
  try {
    const res = await outboundFetch(url, { timeoutMs: TIMEOUT, headers: { "User-Agent": UA } });
    if (!res.ok) return null;
    return await res.text();
  } catch {
    return null;
  }
}

// ── 數值解析 ────────────────────────────────────────────────────────────────
function num(v: unknown): number | null {
  if (v == null) return null;
  const s = (typeof v === "string" || typeof v === "number" ? String(v) : "")
    .replace(/,/g, "")
    .trim();
  if (!s || s === "-" || s === "--") return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** 民國年 yyyymmdd（如 1151230）→ 西元 yyyy-mm-dd */
function rocToDate(roc: string | number | null | undefined): string | null {
  if (roc == null) return null;
  const s = String(roc).replace(/[^0-9]/g, "");
  if (s.length !== 7 && s.length !== 8) return null;
  const year = s.length === 7 ? Number(s.slice(0, 3)) + 1911 : Number(s.slice(0, 4));
  const mm = s.slice(-4, -2);
  const dd = s.slice(-2);
  return `${year}-${mm}-${dd}`;
}

/** TPEx 日期 "115/12/30" → 2026-12-30 */
function tpexDate(s: string | null | undefined): string | null {
  if (!s) return null;
  const m = /^(\d{2,3})\/(\d{1,2})\/(\d{1,2})$/.exec(s.trim());
  if (!m) return null;
  return `${Number(m[1]) + 1911}-${String(m[2]).padStart(2, "0")}-${String(m[3]).padStart(2, "0")}`;
}

// ── 股票清單（代號 → 名稱 / 市場 / 產業） ──────────────────────────────────
let symbolCache: { at: number; rows: SearchHit[]; byCode: Map<string, SearchHit> } | null = null;
const SYMBOL_TTL = 6 * 60 * 60 * 1000;

interface TwRow { "公司代號"?: string; "公司簡稱"?: string; "產業別"?: string }
interface OtcRow { SecuritiesCompanyCode?: string; CompanyAbbreviation?: string; SecuritiesIndustryCode?: string }

export async function loadSymbols(): Promise<Map<string, SearchHit>> {
  if (symbolCache && Date.now() - symbolCache.at < SYMBOL_TTL) return symbolCache.byCode;

  const [tw, otc] = await Promise.all([
    getJson<TwRow[]>("https://openapi.twse.com.tw/v1/opendata/t187ap03_L"),
    getJson<OtcRow[]>("https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap03_O"),
  ]);

  const rows: SearchHit[] = [];
  for (const r of tw ?? []) {
    const code = (r["公司代號"] ?? "").trim();
    const name = (r["公司簡稱"] ?? "").trim();
    if (!code || !name) continue;
    rows.push({ code, name, market: "tse", industry: (r["產業別"] ?? "").trim() || null, watched: false });
  }
  for (const r of otc ?? []) {
    const code = (r.SecuritiesCompanyCode ?? "").trim();
    const name = (r.CompanyAbbreviation ?? "").trim();
    if (!code || !name) continue;
    rows.push({ code, name, market: "otc", industry: (r.SecuritiesIndustryCode ?? "").trim() || null, watched: false });
  }

  // 清單抓不到時不要覆寫既有快取
  if (rows.length === 0) return symbolCache?.byCode ?? new Map();

  const byCode = new Map(rows.map((r) => [r.code, r]));
  symbolCache = { at: Date.now(), rows, byCode };
  return byCode;
}

export async function searchSymbols(query: string, limit: number): Promise<SearchHit[]> {
  const byCode = await loadSymbols();
  const q = query.trim().toLowerCase();
  if (!q) return [];

  const exact: SearchHit[] = [];
  const prefix: SearchHit[] = [];
  const loose: SearchHit[] = [];

  for (const row of byCode.values()) {
    const code = row.code.toLowerCase();
    const name = row.name.toLowerCase();
    if (code === q) exact.push(row);
    else if (code.startsWith(q) || name.startsWith(q)) prefix.push(row);
    else if (code.includes(q) || name.includes(q)) loose.push(row);
    if (exact.length + prefix.length >= limit * 4) break;
  }

  return [...exact, ...prefix, ...loose].slice(0, limit);
}

export async function findSymbol(code: string): Promise<SearchHit | null> {
  const byCode = await loadSymbols();
  return byCode.get(code.trim()) ?? null;
}

/** 查無清單資料時（清單 API 掛掉）用即時報價確認代號存在 */
export async function probeSymbol(code: string): Promise<SearchHit | null> {
  for (const market of ["tse", "otc"] as const) {
    const q = await fetchMis([{ code, market }]);
    const hit = q[0];
    if (hit && hit.name) return { code, name: hit.name, market, industry: null, watched: false };
  }
  return null;
}

// ── 即時報價（MIS） ─────────────────────────────────────────────────────────
interface MisMsg {
  c?: string; n?: string; z?: string; y?: string; o?: string; h?: string; l?: string;
  v?: string; tv?: string; t?: string; d?: string; ex?: string;
}

function toMarketKey(market: Market, code: string): string {
  return `${market}_${code}.tw`;
}

/**
 * 批次抓 MIS 即時報價。MIS 單次請求可容納數十檔，這裡以 40 檔為一批。
 */
export async function fetchMis(items: { code: string; market: Market }[]): Promise<(Quote | null)[]> {
  if (items.length === 0) return [];
  const result: (Quote | null)[] = [];
  for (let i = 0; i < items.length; i++) result.push(null);
  const BATCH = 40;

  for (let start = 0; start < items.length; start += BATCH) {
    const slice = items.slice(start, start + BATCH);
    const exCh = slice.map((it) => toMarketKey(it.market, it.code)).join("|");
    const url = `https://mis.twse.com.tw/stock/api/getStockInfo.jsp?ex_ch=${encodeURIComponent(exCh)}&json=1&delay=0&_=${Date.now()}`;
    const body = await getText(url);
    if (!body) continue;

    // MIS 會在 JSON 前補幾個換行/空白，直接 indexOf("{") 切出 JSON
    const jsonStart = body.indexOf("{");
    if (jsonStart < 0) continue;
    let parsed: { msgArray?: MisMsg[] };
    try {
      parsed = JSON.parse(body.slice(jsonStart)) as { msgArray?: MisMsg[] };
    } catch {
      continue;
    }

    for (const msg of parsed.msgArray ?? []) {
      const code = (msg.c ?? "").trim();
      if (!code) continue; // 無效代號 MIS 會回空物件
      const idx = slice.findIndex((it) => it.code === code);
      if (idx < 0) continue;

      const market = slice[idx].market;
      const prevClose = num(msg.y);
      // 盤中 z 常為 "-"（尚無最新成交價），實際成交價在 trade.z；tv 同理在 trade.v
      const trade = (msg as { trade?: { z?: string; v?: string | number; t?: string } }).trade;
      const price = num(msg.z) ?? num(trade?.z) ?? null;
      const volumeLots = num(msg.v); // v = 當日累計成交量（張）
      const lastVolumeLots = num(msg.tv) ?? num(trade?.v); // tv = 當盤成交量（張）
      const change = price != null && prevClose != null ? price - prevClose : null;
      const changePercent = change != null && prevClose ? (change / prevClose) * 100 : null;

      result[start + idx] = {
        code,
        name: (msg.n ?? "").trim(),
        market,
        price: price ?? prevClose,
        prevClose,
        open: num(msg.o),
        high: num(msg.h),
        low: num(msg.l),
        change: change ?? (price == null ? 0 : null),
        changePercent,
        volumeLots,
        // MIS 沒有成交值欄位；以最新價 × 累計量（張 × 1000）估算
        tradeValue: price != null && volumeLots != null ? price * volumeLots * 1000 : null,
        lastVolumeLots,
        time: msg.t ?? null,
        date: msg.d ?? null,
        live: true,
        source: "mis",
      };
    }
  }

  return result;
}

// ── 收盤行情備援（MIS 失敗或被阻擋時） ─────────────────────────────────────
interface SdaRow {
  Date?: string; Code?: string; Name?: string; TradeVolume?: string;
  TradeValue?: string; ClosingPrice?: string; Change?: string;
  OpeningPrice?: string; HighestPrice?: string; LowestPrice?: string;
}

let closeCache: { at: number; map: Map<string, Quote> } | null = null;
const CLOSE_TTL = 10 * 60 * 1000;

async function loadCloseQuotes(): Promise<Map<string, Quote>> {
  if (closeCache && Date.now() - closeCache.at < CLOSE_TTL) return closeCache.map;

  const tw = await getJson<SdaRow[]>("https://openapi.twse.com.tw/v1/exchangeReport/STOCK_DAY_ALL");
  const map = new Map<string, Quote>();

  for (const r of tw ?? []) {
    const code = (r.Code ?? "").trim();
    if (!code) continue;
    const price = num(r.ClosingPrice);
    const change = num(r.Change);
    const prevClose = price != null && change != null ? price - change : null;
    const volumeRaw = num(r.TradeVolume);
    map.set(code, {
      code,
      name: (r.Name ?? "").trim(),
      market: "tse",
      price,
      prevClose,
      open: num(r.OpeningPrice),
      high: num(r.HighestPrice),
      low: num(r.LowestPrice),
      change,
      changePercent: change != null && prevClose ? (change / prevClose) * 100 : null,
      volumeLots: volumeRaw != null ? volumeRaw / 1000 : null,
      tradeValue: num(r.TradeValue),
      lastVolumeLots: null,
      time: null,
      date: rocToDate(r.Date),
      live: false,
      source: "close",
    });
  }

  if (map.size > 0) closeCache = { at: Date.now(), map };
  return map;
}

/**
 * 取得報價：先試 MIS 即時，缺漏的（或整批失敗）再用收盤行情補。
 */
export async function getQuotes(items: { code: string; market: Market }[]): Promise<(Quote | null)[]> {
  if (items.length === 0) return [];
  const mis = await fetchMis(items);
  const missing = mis.map((q, i) => (q ? -1 : i)).filter((i) => i >= 0);
  if (missing.length === 0) return mis;

  const close = await loadCloseQuotes();
  for (const i of missing) {
    const it = items[i];
    if (it.market === "tse") {
      mis[i] = close.get(it.code) ?? null;
    }
  }
  return mis;
}

// ── 三大法人買賣超 ─────────────────────────────────────────────────────────
interface T86Body {
  stat?: string;
  date?: string;
  data?: string[][];
}

/** TWSE T86：上市個股三大法人（23 欄，單位：股） */
async function fetchT86(date: string): Promise<{ date: string | null; map: Map<string, InstitutionRow> } | null> {
  // TWSE T86 的 date 參數必須是 yyyymmdd（不是 yyyy-mm-dd）
  const compact = date.replace(/-/g, "");
  const url = `https://www.twse.com.tw/rwd/zh/fund/T86?date=${compact}&selectType=ALLBUT0999&response=json`;
  const body = await getJson<T86Body>(url);
  if (!body || body.stat !== "OK" || !Array.isArray(body.data)) return null;

  const map = new Map<string, InstitutionRow>();
  for (const r of body.data) {
    const code = (r[0] ?? "").trim();
    if (!code) continue;
    // 0 代號 1 名稱 2-4 外資 5-7 外資自營商 8-10 投信 11 自營商買賣超
    // 12-14 自營商自行買賣 15-17 自營商避險 18 三大法人合計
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
  return { date: rocToDate(body.date), map };
}

interface TpexBody {
  tables?: { fields?: string[]; data?: string[][]; date?: string }[];
  date?: string;
}

/** TPEx 三大法人日報（24 欄，單位：股） */
async function fetchTpexInsti(date: string): Promise<{ date: string | null; map: Map<string, InstitutionRow> } | null> {
  const [y, m, d] = date.split("-");
  const url = `https://www.tpex.org.tw/www/zh-tw/insti/dailyTrade?type=Daily&sect=EW&date=${y}/${m}/${d}&response=json`;
  const body = await getJson<TpexBody>(url);
  const table = body?.tables?.[0];
  if (!table || !Array.isArray(table.data) || table.data.length === 0) return null;

  const map = new Map<string, InstitutionRow>();
  for (const r of table.data) {
    const code = (r[0] ?? "").trim();
    if (!code) continue;
    // 欄位順序（TPEx 日報的 fields 名稱重複，以數值區塊為準）：
    // 2-4 外資及陸資(不含外資自營商) · 5-7 外資自營商 · 8-10 外資及陸資(含自營商)
    // 11-13 投信 · 14-16 自營商(自行買賣) · 17-19 自營商(避險) · 20-22 自營商合計 · 23 三大法人合計
    const fBuy = num(r[2]), fSell = num(r[3]), fNet = num(r[4]);
    const fdBuy = num(r[5]) ?? 0, fdSell = num(r[6]) ?? 0, fdNet = num(r[7]) ?? 0;
    const tBuy = num(r[11]) ?? 0, tSell = num(r[12]) ?? 0, tNet = num(r[13]) ?? 0;
    const dsBuy = num(r[14]) ?? 0, dsSell = num(r[15]) ?? 0, dsNet = num(r[16]) ?? 0;
    const dhBuy = num(r[17]) ?? 0, dhSell = num(r[18]) ?? 0, dhNet = num(r[19]) ?? 0;
    const dBuy = num(r[20]) ?? dsBuy + dhBuy;
    const dSell = num(r[21]) ?? dsSell + dhSell;
    const dNet = num(r[22]) ?? dsNet + dhNet;
    const total = num(r[23]) ?? (fNet ?? 0) + tNet + dNet;

    map.set(code, {
      foreign: { buy: (fBuy ?? 0) / 1000, sell: (fSell ?? 0) / 1000, net: (fNet ?? 0) / 1000 },
      foreignDealer: { buy: fdBuy / 1000, sell: fdSell / 1000, net: fdNet / 1000 },
      trust: { buy: tBuy / 1000, sell: tSell / 1000, net: tNet / 1000 },
      dealer: { buy: dBuy / 1000, sell: dSell / 1000, net: dNet / 1000 },
      dealerSelf: { buy: dsBuy / 1000, sell: dsSell / 1000, net: dsNet / 1000 },
      dealerHedge: { buy: dhBuy / 1000, sell: dhSell / 1000, net: dhNet / 1000 },
      total: total / 1000,
    });
  }
  return { date: tpexDate(table.date ?? body?.date), map };
}

/** yyyy-mm-dd 往前往後移動 n 天 */
function shiftDate(date: string, days: number): string {
  const dt = new Date(`${date}T00:00:00+08:00`);
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

function todayTaipei(): string {
  const now = new Date();
  const taipei = new Date(now.getTime() + 8 * 3600 * 1000);
  return taipei.toISOString().slice(0, 10);
}

const instiCache = new Map<string, { at: number; data: { date: string | null; map: Map<string, InstitutionRow> } }>();
const INSTI_TTL = 20 * 60 * 1000;

/**
 * 取法人資料。先試當天，再往前找最近有資料的交易日（最多 7 天，跳過週末）。
 * 上市用 T86，上櫃用 TPEx 日報。
 */
async function loadInstitutionDay(market: Market, from: string): Promise<{ date: string | null; map: Map<string, InstitutionRow> } | null> {
  let date = from;
  for (let i = 0; i < 7; i++) {
    const cached = instiCache.get(`${market}:${date}`);
    if (cached && Date.now() - cached.at < INSTI_TTL) {
      return cached.data;
    }
    const day = await (market === "tse" ? fetchT86(date) : fetchTpexInsti(date));
    if (day && day.map.size > 0) {
      instiCache.set(`${market}:${date}`, { at: Date.now(), data: day });
      return day;
    }
    date = shiftDate(date, -1);
  }
  return null;
}

// ── 成交量爆量：近 20 日均量 + 盤中推估 ────────────────────────────────
// 均量取當月與前一個月的每日成交量（證交所 STOCK_DAY / 櫃買中心 tradingStock），
// 排除當日，最多取最近 20 個交易日。盤中則以交易時間進度推估全日量。
interface DayVolume {
  date: string; // yyyy-mm-dd
  lots: number; // 張
  /** 收盤價（元）；交易所當日無成交時為 null */
  close: number | null;
}

const monthVolCache = new Map<string, { at: number; rows: DayVolume[] }>();
const MONTH_VOL_TTL = 15 * 60 * 1000;

async function fetchMonthVolumes(code: string, market: Market, year: number, month: number): Promise<DayVolume[]> {
  const mm = String(month).padStart(2, "0");
  const key = `${market}:${code}:${year}-${mm}`;
  const cached = monthVolCache.get(key);
  if (cached && Date.now() - cached.at < MONTH_VOL_TTL) return cached.rows;

  const rows: DayVolume[] = [];
  if (market === "tse") {
    const url = `https://www.twse.com.tw/rwd/zh/afterTrading/STOCK_DAY?date=${year}${mm}01&stockNo=${encodeURIComponent(code)}&response=json`;
    const body = await getJson<{ stat?: string; data?: string[][] }>(url);
    if (body?.stat === "OK" && Array.isArray(body.data)) {
      for (const r of body.data) {
        const date = rocToDate(r[0]);
        const shares = num(r[1]);
        if (!date || shares == null) continue;
        rows.push({ date, lots: shares / 1000, close: num(r[6]) }); // 證交所給股數；r[6] = 收盤價
      }
    }
  } else {
    const url = `https://www.tpex.org.tw/www/zh-tw/afterTrading/tradingStock?code=${encodeURIComponent(code)}&date=${year}/${month}/01&response=json`;
    const body = await getJson<{ tables?: { data?: string[][] }[] }>(url);
    const data = body?.tables?.[0]?.data;
    if (Array.isArray(data)) {
      for (const r of data) {
        const date = tpexDate(r[0]);
        const lots = num(r[1]); // 櫃買給的是張數
        if (!date || lots == null) continue;
        rows.push({ date, lots, close: num(r[6]) }); // r[6] = 收盤價
      }
    }
  }

  if (rows.length > 0) monthVolCache.set(key, { at: Date.now(), rows });
  return rows;
}

async function avgLotsBefore(
  code: string,
  market: Market,
  beforeDate: string | null,
  take = 20,
): Promise<{ avgLots: number; days: number } | null> {
  const today = beforeDate && /^\d{4}-\d{2}-\d{2}$/.test(beforeDate) ? beforeDate : todayTaipei();
  const [y, m] = today.split("-").map(Number);
  const thisMonth = await fetchMonthVolumes(code, market, y, m);
  let rows = thisMonth.filter((r) => r.date < today);
  if (rows.length < take) {
    const py = m === 1 ? y - 1 : y;
    const pm = m === 1 ? 12 : m - 1;
    const prev = await fetchMonthVolumes(code, market, py, pm);
    rows = [...prev.filter((r) => r.date < today), ...rows];
  }
  const picked = rows.sort((a, b) => a.date.localeCompare(b.date)).slice(-take);
  if (picked.length < 5) return null; // 資料太少不判定，避免誤報
  const sum = picked.reduce((s, r) => s + r.lots, 0);
  return { avgLots: sum / picked.length, days: picked.length };
}

/** 台股盤中交易時間進度 0~1（09:00–13:30）；非盤中回傳 null */
function sessionProgressNow(now = new Date()): number | null {
  const taipei = new Date(now.getTime() + 8 * 3600 * 1000);
  const day = taipei.getUTCDay();
  if (day === 0 || day === 6) return null;
  const mins = taipei.getUTCHours() * 60 + taipei.getUTCMinutes();
  if (mins < 9 * 60 || mins >= 13 * 60 + 30) return null;
  // 開盤前 20 分鐘量能最集中，下限 0.06 避免推估爆衝
  return Math.min(1, Math.max(0.06, (mins - 9 * 60) / 270));
}

function ymdToISO(d: string | null): string | null {
  if (!d) return null;
  const s = d.replace(/[^0-9]/g, "");
  if (s.length !== 8) return null;
  return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
}

/**
 * 每檔計算量比（估計全日量 ÷ 近 20 日均量）與爆量等級。
 * 盤中（live）以交易時間進度推估全日量；收盤後直接用當日成交量。
 */
export async function getVolumeStats(
  items: { code: string; market: Market }[],
  quotes: (Quote | null)[],
): Promise<(VolumeStat | null)[]> {
  const out: (VolumeStat | null)[] = items.map(() => null);
  if (items.length === 0) return out;

  const progress = sessionProgressNow();
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      const it = items[i];
      const q = quotes[i];
      if (!q || q.volumeLots == null || q.volumeLots <= 0) continue;
      const avg = await avgLotsBefore(it.code, it.market, ymdToISO(q.date));
      if (!avg || avg.avgLots <= 0) continue;

      const liveProgress = q.live ? progress : null;
      const estLots = liveProgress != null ? q.volumeLots / liveProgress : q.volumeLots;
      const ratio = estLots / avg.avgLots;
      const level: VolumeLevel | null =
        ratio >= 3 ? "explosive" : ratio >= 2 ? "heavy" : ratio >= 1.5 ? "elevated" : null;

      out[i] = { avgLots: avg.avgLots, days: avg.days, estLots, ratio, level, sessionProgress: liveProgress };
    }
  };
  await Promise.all(Array.from({ length: Math.min(6, items.length) }, worker));
  return out;
}

/**
 * 個股日線走勢：近 N 個交易日的收盤價與成交量（張）。
 * 資料來源同量比：證交所 STOCK_DAY / 櫃買中心 tradingStock（含收盤價），
 * 取當月與前兩個月，依日期排序後取最後 N 筆有收盤價的交易日。
 */
export async function getTrend(
  code: string,
  market: Market,
  interval: TrendInterval = "day",
): Promise<{ code: string; market: Market; points: TrendPoint[]; source: string } | null> {
  const today = todayTaipei();
  const [y, m] = today.split("-").map(Number);
  const months: [number, number][] = [];
  for (let k = 0; k < TREND_INTERVAL_MONTHS[interval]; k++) {
    let yy = y;
    let mm = m - k;
    while (mm <= 0) {
      mm += 12;
      yy -= 1;
    }
    months.push([yy, mm]);
  }
  const chunks = await Promise.all(months.map(([yy, mm]) => fetchMonthVolumes(code, market, yy, mm)));
  const byDate = new Map<string, TrendPoint>();
  for (const r of chunks.flat()) {
    if (r.close == null || r.close <= 0) continue;
    byDate.set(r.date, { date: r.date, close: r.close, lots: Math.round(r.lots) });
  }
  const daily = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
  const points = aggregateTrend(daily, interval).slice(-TREND_INTERVAL_POINTS[interval]);
  if (points.length < 2) return null;
  return {
    code,
    market,
    points,
    source: market === "tse" ? "證交所 STOCK_DAY 每日行情" : "櫃買中心 個股日成交資訊",
  };
}

/**
 * 個股分時走勢（當日盤中，1 分鐘一根）：收盤價 + 成交量（張）。
 * 資料來源：鉅亨網公開 charting history（resolution=1），取最近一個交易時段。
 * 抓不到時回傳 null（介面顯示無資料，不造假）。
 */
export async function getIntraday(
  code: string,
  market: Market,
): Promise<{ code: string; market: Market; points: TrendPoint[]; source: string } | null> {
  const now = Math.floor(Date.now() / 1000);
  const from = now - 5 * 86400;
  const symbol = `TWS:${code}:STOCK`;
  const url = `https://ws.api.cnyes.com/ws/api/v1/charting/history?resolution=1&symbol=${encodeURIComponent(symbol)}&from=${from}&to=${now}`;
  const body = await getJson<{
    statusCode?: number;
    data?: { s?: string; t?: number[]; c?: number[]; v?: number[] };
  }>(url);
  const d = body?.data;
  if (!d || d.s !== "ok" || !Array.isArray(d.t) || d.t.length === 0) return null;

  const rows = d.t
    .map((ts, i) => ({ ts, close: d.c?.[i] ?? null, lots: d.v?.[i] ?? 0 }))
    .filter((r) => r.close != null && r.close > 0)
    .sort((a, b) => a.ts - b.ts);
  if (rows.length < 2) return null;

  // 只留最後一個交易日（台北時間）
  const dayOf = (ts: number) => new Date(ts * 1000 + 8 * 3600 * 1000).toISOString().slice(0, 10);
  const lastDay = dayOf(rows[rows.length - 1].ts);
  const points: TrendPoint[] = rows
    .filter((r) => dayOf(r.ts) === lastDay)
    .map((r) => {
      const iso = new Date(r.ts * 1000 + 8 * 3600 * 1000).toISOString();
      return {
        date: lastDay,
        time: iso.slice(11, 16),
        close: r.close as number,
        lots: Math.round(r.lots),
      };
    });
  if (points.length < 2) return null;
  return { code, market, points, source: "鉅亨網 分時走勢（1 分鐘）" };
}

/**
 * 清單用迷你走勢：每檔近 N 個交易日收盤價（只用當月與前一個月，與量比共用快取）。
 * 抓不到資料時該檔回傳 null，不影響其他欄位。
 */
export async function getSparklines(
  items: { code: string; market: Market }[],
  days = 20,
): Promise<(number[] | null)[]> {
  const today = todayTaipei();
  const [y, m] = today.split("-").map(Number);
  const py = m === 1 ? y - 1 : y;
  const pm = m === 1 ? 12 : m - 1;
  const out: (number[] | null)[] = items.map(() => null);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      const it = items[i];
      const [cur, prev] = await Promise.all([
        fetchMonthVolumes(it.code, it.market, y, m),
        fetchMonthVolumes(it.code, it.market, py, pm),
      ]);
      const byDate = new Map<string, number>();
      for (const r of [...prev, ...cur]) if (r.close != null && r.close > 0) byDate.set(r.date, r.close);
      const closes = [...byDate.entries()]
        .sort((a, b) => a[0].localeCompare(b[0]))
        .slice(-days)
        .map(([, c]) => c);
      if (closes.length >= 2) out[i] = closes;
    }
  };
  await Promise.all(Array.from({ length: Math.min(6, items.length) }, worker));
  return out;
}

export async function getInstitution(code: string, market: Market, volumeLots?: number | null): Promise<InstitutionPayload | null> {
  const day = await loadInstitutionDay(market, todayTaipei());
  const row = day?.map.get(code) ?? null;
  if (!row) return null;

  return {
    code,
    name: "",
    date: day?.date ?? null,
    market,
    row,
    netRatioPercent:
      volumeLots && volumeLots > 0 ? (row.total / volumeLots) * 100 : null,
    source: market === "tse" ? "證交所 T86 三大法人買賣超日報" : "櫃買中心 三大法人買賣明細",
  };
}

/** 清除快取（測試用） */
export function __resetCaches() {
  symbolCache = null;
  closeCache = null;
  instiCache.clear();
  monthVolCache.clear();
}

export { num as __parseNumber, rocToDate as __rocToDate, tpexDate as __tpexDate };

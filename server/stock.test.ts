import { describe, expect, it, vi } from "vitest";
import { makeCaller } from "./_core/test-caller";
import { aggregateTrend } from "../shared/stock";

vi.mock("./_core/auth", () => {
  class AuthError extends Error {}
  return {
    authProvider: () => ({ login: vi.fn(), logout: vi.fn(), getSession: vi.fn() }),
    registerLocalUser: vi.fn(),
    AuthError,
    EmailTakenError: class EmailTakenError extends AuthError {},
  };
});

vi.mock("./_core/storage", () => ({
  storageCommit: vi.fn(),
  storageDeleteAnonymous: vi.fn(),
  storagePutUrl: vi.fn(),
  storageUploadToken: (key: string) => `token-for:${key}`,
  verifyStorageUploadToken: (key: string, token: string) => token === `token-for:${key}`,
  StorageError: class StorageError extends Error {
    code: string;
    constructor(message: string, code: string) {
      super(message);
      this.code = code;
    }
  },
}));

vi.mock("./db", () => ({
  listItems: vi.fn(),
  createItem: vi.fn(),
  listWatchlist: vi.fn(),
  findWatchByCode: vi.fn(),
  addWatch: vi.fn(),
  countWatchlist: vi.fn(),
  removeWatch: vi.fn(),
  WATCHLIST_MAX: 60,
}));

vi.mock("./services/twstock", () => ({
  getQuotes: vi.fn(),
  searchSymbols: vi.fn(),
  findSymbol: vi.fn(),
  probeSymbol: vi.fn(),
  getInstitution: vi.fn(),
  getVolumeStats: vi.fn(async (items: unknown[]) => items.map(() => null)),
  getSparklines: vi.fn(async (items: unknown[]) => items.map(() => null)),
  getTrend: vi.fn(),
}));

const { appRouter } = await import("./routers");
const q = await import("./db");
const ts = await import("./services/twstock");

const anonymous = { c: {} as never, db: {} as never, user: null };

const quote = {
  code: "2330",
  name: "台積電",
  market: "tse" as const,
  price: 2175,
  prevClose: 2140,
  open: 2135,
  high: 2180,
  low: 2130,
  change: 35,
  changePercent: 1.64,
  volumeLots: 14791,
  tradeValue: 32170000000,
  lastVolumeLots: 2891,
  time: "13:30:00",
  date: "20261230",
  live: true,
  source: "mis" as const,
};

describe("stock.board", () => {
  it("returns an empty board without calling the exchange when the watchlist is empty", async () => {
    vi.mocked(q.listWatchlist).mockResolvedValueOnce([]);
    const caller = makeCaller(anonymous);

    const res = await caller.stock.board();
    expect(res.items).toEqual([]);
    expect(res.quotes).toEqual([]);
    expect(ts.getQuotes).not.toHaveBeenCalled();
  });

  it("returns watchlist rows paired with live quotes", async () => {
    vi.mocked(q.listWatchlist).mockResolvedValueOnce([
      { id: "w1", code: "2330", name: "台積電", market: "tse", createdAt: new Date() } as never,
    ]);
    vi.mocked(ts.getQuotes).mockResolvedValueOnce([quote]);
    const caller = makeCaller(anonymous);

    const res = await caller.stock.board();
    expect(res.items).toHaveLength(1);
    expect(res.quotes[0]?.volumeLots).toBe(14791);
    expect(ts.getQuotes).toHaveBeenCalledWith([{ code: "2330", market: "tse" }]);
  });

  it("attaches volume stats (量比) alongside the quotes", async () => {
    vi.mocked(q.listWatchlist).mockResolvedValueOnce([
      { id: "w1", code: "2330", name: "台積電", market: "tse", createdAt: new Date() } as never,
    ]);
    vi.mocked(ts.getQuotes).mockResolvedValueOnce([quote]);
    vi.mocked(ts.getVolumeStats).mockResolvedValueOnce([
      { avgLots: 20000, days: 20, estLots: 14791, ratio: 0.74, level: null, sessionProgress: null },
    ]);
    const caller = makeCaller(anonymous);

    const res = await caller.stock.board();
    expect(res.volume[0]).toMatchObject({ ratio: 0.74, level: null });
  });
});

describe("stock.add", () => {
  it("rejects a malformed code before touching the exchange", async () => {
    const caller = makeCaller(anonymous);
    await expect(caller.stock.add({ code: "abc" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(ts.findSymbol).not.toHaveBeenCalled();
  });

  it("rejects an unknown code with NOT_FOUND", async () => {
    vi.mocked(q.countWatchlist).mockResolvedValueOnce(0);
    vi.mocked(ts.findSymbol).mockResolvedValueOnce(null);
    vi.mocked(ts.probeSymbol).mockResolvedValueOnce(null);
    const caller = makeCaller(anonymous);

    await expect(caller.stock.add({ code: "9999" })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("rejects a duplicate with CONFLICT", async () => {
    vi.mocked(q.countWatchlist).mockResolvedValueOnce(1);
    vi.mocked(ts.findSymbol).mockResolvedValueOnce({
      code: "2330",
      name: "台積電",
      market: "tse",
      industry: "24",
      watched: false,
    });
    vi.mocked(q.addWatch).mockResolvedValueOnce(null as never);
    const caller = makeCaller(anonymous);

    await expect(caller.stock.add({ code: "2330" })).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("adds a valid code and returns the stored row", async () => {
    vi.mocked(q.countWatchlist).mockResolvedValueOnce(0);
    vi.mocked(ts.findSymbol).mockResolvedValueOnce({
      code: "6488",
      name: "環球晶",
      market: "otc",
      industry: "24",
      watched: false,
    });
    vi.mocked(q.addWatch).mockResolvedValueOnce({
      id: "w2",
      code: "6488",
      name: "環球晶",
      market: "otc",
      createdAt: new Date(),
    } as never);
    const caller = makeCaller(anonymous);

    await expect(caller.stock.add({ code: " 6488 " })).resolves.toMatchObject({ code: "6488", market: "otc" });
    expect(q.addWatch).toHaveBeenCalledWith({ code: "6488", name: "環球晶", market: "otc" });
  });

  it("refuses once the watchlist is full", async () => {
    vi.mocked(q.countWatchlist).mockResolvedValueOnce(60);
    const caller = makeCaller(anonymous);

    await expect(caller.stock.add({ code: "2330" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
});

describe("stock.institution", () => {
  it("reports unavailable when the exchange has no row for the stock", async () => {
    vi.mocked(ts.findSymbol).mockResolvedValueOnce({
      code: "2330",
      name: "台積電",
      market: "tse",
      industry: "24",
      watched: false,
    });
    vi.mocked(ts.getQuotes).mockResolvedValueOnce([quote]);
    vi.mocked(ts.getInstitution).mockResolvedValueOnce(null);
    const caller = makeCaller(anonymous);

    const res = await caller.stock.institution({ code: "2330" });
    expect(res.available).toBe(false);
  });

  it("returns the institution payload with the quote's volume for the ratio", async () => {
    vi.mocked(ts.findSymbol).mockResolvedValueOnce({
      code: "2330",
      name: "台積電",
      market: "tse",
      industry: "24",
      watched: false,
    });
    vi.mocked(ts.getQuotes).mockResolvedValueOnce([quote]);
    vi.mocked(ts.getInstitution).mockResolvedValueOnce({
      code: "2330",
      name: "",
      date: "2026-12-30",
      market: "tse",
      row: {
        foreign: { buy: 9941, sell: 9814, net: 127 },
        foreignDealer: { buy: 0, sell: 0, net: 0 },
        trust: { buy: 314, sell: 39, net: 275 },
        dealer: { buy: 1219, sell: 1196, net: 102 },
        dealerSelf: { buy: 1094, sell: 192, net: 125 },
        dealerHedge: { buy: 125, sell: 66, net: 59 },
        total: 1622,
      },
      netRatioPercent: 10.9,
      source: "證交所 T86 三大法人買賣超日報",
    });
    const caller = makeCaller(anonymous);

    const res = await caller.stock.institution({ code: "2330" });
    expect(res.available).toBe(true);
    if (res.available) {
      expect(res.name).toBe("台積電");
      expect(res.row.foreign.net).toBe(127);
    }
    expect(ts.getInstitution).toHaveBeenCalledWith("2330", "tse", 14791);
  });
});

describe("stock.remove", () => {
  it("removes a watched stock and returns its row", async () => {
    vi.mocked(q.removeWatch).mockResolvedValueOnce({
      id: "w1",
      code: "2330",
      name: "台積電",
      market: "tse",
      createdAt: new Date(),
    } as never);
    const caller = makeCaller(anonymous);

    await expect(caller.stock.remove({ code: " 2330 " })).resolves.toMatchObject({ code: "2330", name: "台積電" });
    expect(q.removeWatch).toHaveBeenCalledWith("2330");
  });

  it("answers NOT_FOUND for a code that is not on the watchlist", async () => {
    vi.mocked(q.removeWatch).mockResolvedValueOnce(null as never);
    const caller = makeCaller(anonymous);

    await expect(caller.stock.remove({ code: "9999" })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("stock.trend", () => {
  it("returns the daily close series for a watched stock", async () => {
    vi.mocked(q.findWatchByCode).mockResolvedValueOnce({
      id: "w1",
      code: "2330",
      name: "台積電",
      market: "tse",
      createdAt: new Date(),
    } as never);
    vi.mocked(ts.getTrend).mockResolvedValueOnce({
      code: "2330",
      market: "tse",
      points: [
        { date: "2026-12-29", close: 2140, lots: 20000 },
        { date: "2026-12-30", close: 2175, lots: 14791 },
      ],
      source: "證交所 STOCK_DAY 每日行情",
    });
    const caller = makeCaller(anonymous);

    const res = await caller.stock.trend({ code: "2330" });
    expect(res.available).toBe(true);
    if (res.available) expect(res.points).toHaveLength(2);
    expect(ts.getTrend).toHaveBeenCalledWith("2330", "tse", "day");
  });

  it("passes the requested interval (week / month) through to the service", async () => {
    vi.mocked(q.findWatchByCode).mockResolvedValueOnce(null as never);
    vi.mocked(ts.findSymbol).mockResolvedValueOnce({ code: "2330", name: "台積電", market: "tse", industry: null } as never);
    vi.mocked(ts.getTrend).mockResolvedValueOnce({
      code: "2330",
      market: "tse",
      points: [
        { date: "2026-11-28", close: 2100, lots: 90000 },
        { date: "2026-12-26", close: 2175, lots: 80000 },
      ],
      source: "證交所 STOCK_DAY 每日行情",
    });
    const caller = makeCaller(anonymous);

    const res = await caller.stock.trend({ code: "2330", interval: "month" });
    expect(res.available).toBe(true);
    expect(ts.getTrend).toHaveBeenCalledWith("2330", "tse", "month");
  });

  it("aggregates daily points into weekly and monthly bars", () => {
    const daily = [
      { date: "2026-12-21", close: 100, lots: 10 },
      { date: "2026-12-22", close: 105, lots: 20 },
      { date: "2026-12-28", close: 110, lots: 30 },
      { date: "2026-12-29", close: 120, lots: 40 },
    ];
    const weekly = aggregateTrend(daily, "week");
    expect(weekly).toEqual([
      { date: "2026-12-22", close: 105, lots: 30 },
      { date: "2026-12-29", close: 120, lots: 70 },
    ]);
    const monthly = aggregateTrend(daily, "month");
    expect(monthly).toEqual([{ date: "2026-12-29", close: 120, lots: 100 }]);
    expect(aggregateTrend(daily, "day")).toEqual(daily);
  });

  it("reports unavailable when the exchange has no daily data", async () => {
    vi.mocked(q.findWatchByCode).mockResolvedValueOnce(null as never);
    vi.mocked(ts.findSymbol).mockResolvedValueOnce(null);
    vi.mocked(ts.getTrend).mockResolvedValueOnce(null);
    vi.mocked(ts.getTrend).mockResolvedValueOnce(null);
    const caller = makeCaller(anonymous);

    const res = await caller.stock.trend({ code: "9999" });
    expect(res.available).toBe(false);
  });
});

describe("stock router surface", () => {
  it("exposes add / board / remove / trend", () => {
    const procedures = Object.keys(appRouter._def.procedures);
    expect(procedures).toContain("stock.add");
    expect(procedures).toContain("stock.board");
    expect(procedures).toContain("stock.remove");
    expect(procedures).toContain("stock.trend");
  });
});

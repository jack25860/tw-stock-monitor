# 台股監控看板 · TW Stock Monitor

自選清單、即時報價、當日成交量、量比爆量標示、三大法人買賣超、個股走勢圖。
React + Vite + tRPC + Drizzle/Postgres（全端 Web App）。

## 功能

- **新增／移除監控股票**：輸入代號或名稱（2330 / 台積電 / 6488），即時搜尋上市櫃清單後加入；每列可移除（兩段確認）。清單存於 Postgres。
- **即時報價表**：成交價、漲跌、漲跌幅、當日成交量（張）、量比、成交值、更新時間，**每 3 秒自動更新**。
- **成交量異常爆量**：量比 = 估計全日量 ÷ 近 20 日均量；≥3 倍「爆量」、≥2 倍「大量」、≥1.5 倍「量增」。可依量比／成交量／漲跌幅排序。
- **個股走勢**：清單內迷你走勢線（近 20 日）＋ 個股走勢大圖（近 60 日收盤價與成交量）。
- **法人買賣動態**：外資及陸資、外資自營商、投信、自營商（自行買賣／避險／合計）、三大法人合計與佔成交量比率。

## 資料來源（即時抓取，非模擬資料）

| 資料 | 來源 |
|---|---|
| 即時報價 | TWSE MIS `getStockInfo.jsp`（上市 `tse_` / 上櫃 `otc_`） |
| 盤後備援 | TWSE OpenAPI `STOCK_DAY_ALL` |
| 三大法人 | TWSE `T86`（上市）、TPEx 三大法人買賣明細（上櫃） |
| 日線／均量 | TWSE `STOCK_DAY`、TPEx `tradingStock` |
| 股票清單 | TWSE `t187ap03_L`、TPEx `mopsfin_t187ap03_O` |

> 交易所僅公布三大法人（外資、投信、自營商）買賣超，未公布個別投顧公司進出名細。

## 本機執行

需要 Node.js ≥ 22.12、pnpm 11、PostgreSQL。

```bash
pnpm install
cp .env.example .env   # 填入 DATABASE_URL 等環境變數
pnpm db:migrate        # 套用 drizzle/migrations
pnpm dev               # API :3001 + Vite :3000
```

環境變數（見 `server/_core/env.ts`）：`DATABASE_URL`、`JWT_SECRET`、`APP_SLUG` 等。
正式環境以 `pnpm build && pnpm start` 啟動單一 Hono 程序（同時提供 API 與前端）。

## 目錄

- `client/src/pages/Home.tsx` — 看板主頁（3 秒輪詢）
- `client/src/components/` — QuoteTable、InstitutionPanel、TrendChart、Sparkline、AddStockForm
- `server/routers.ts` — tRPC `stock.*`（board / search / add / remove / trend / institution）
- `server/services/twstock.ts` — 交易所資料抓取與快取
- `drizzle/schema.ts` — `watchlist` 資料表

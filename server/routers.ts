// ── AGENT-OWNED: tRPC API surface ────────────────────────────────────────────
// Compose the app's procedures here. Keep them thin: validate input with zod,
// call server/db.ts for data and server/services/* for external integrations.
// This app ships WITHOUT user accounts: use publicProcedure only. Do not use
// protectedProcedure / adminProcedure / ctx.user unless accounts are enabled —
// see AGENT.md › Accounts. Auth is provided by _core — do NOT reimplement sessions.
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { router, publicProcedure } from "./_core/trpc";
import { authProvider, registerLocalUser, AuthError, EmailTakenError } from "./_core/auth";
import {
  storageCommit,
  storageDeleteAnonymous,
  storagePutUrl,
  storageUploadToken,
  verifyStorageUploadToken,
  StorageError,
} from "./_core/storage";
import * as q from "./db";
import * as ts from "./services/twstock";
import type { Market } from "../shared/stock";

// Auth: login/logout are provider-agnostic (go through the AuthProvider).
// signup is LOCAL-only (SSO signup happens at the IdP) — guard if you switch.
const authRouter = router({
  me: publicProcedure.query(({ ctx }) => ctx.user),

  signup: publicProcedure
    // .max(): bcrypt only reads 72 bytes, so a longer password buys an attacker
    // nothing but buffering. 1024 is far above any real password.
    .input(z.object({ email: z.email(), password: z.string().min(8).max(1024), name: z.string().max(200).optional() }))
    .mutation(async ({ ctx, input }) => {
      try {
        const user = await registerLocalUser(input.email, input.password, input.name);
        await authProvider().login(ctx.c, input.email, input.password); // set session cookie
        return user;
      } catch (e: unknown) {
        // CONFLICT, not a 500: the request was well-formed, the address is just
        // taken. registerLocalUser has already turned the driver's SQLSTATE
        // 23505 into this type — never pattern-match a DB error message here,
        // Drizzle hides it behind a "Failed query: <sql>" wrapper.
        if (e instanceof EmailTakenError) throw new TRPCError({ code: "CONFLICT", message: e.message });
        throw e;
      }
    }),

  login: publicProcedure
    .input(z.object({ email: z.email(), password: z.string().max(1024) }))
    .mutation(async ({ ctx, input }) => {
      try {
        return await authProvider().login(ctx.c, input.email, input.password);
      } catch (e) {
        if (e instanceof AuthError) throw new TRPCError({ code: "UNAUTHORIZED", message: e.message });
        throw e;
      }
    }),

  logout: publicProcedure.mutation(async ({ ctx }) => {
    await authProvider().logout(ctx.c);
    return { ok: true };
  }),
});

// Example business router (items). No accounts: anyone can list and add. There
// is deliberately no public update/delete — see AGENT.md › Accounts.
//
// Anonymous writes are read back by EVERY visitor, so both ends are bounded:
// each field has a max length, and list returns at most ITEMS_PAGE_MAX rows.
// Without these, one visitor could insert megabytes that every later page
// load downloads (2026-12 audit). Keep a .max() on every string an anonymous
// procedure stores.
export const ITEMS_PAGE_MAX = 100;
const itemsRouter = router({
  list: publicProcedure
    .input(z.object({ limit: z.number().int().min(1).max(ITEMS_PAGE_MAX).optional() }).optional())
    .query(({ input }) => q.listItems(input?.limit ?? 50)),

  create: publicProcedure
    .input(
      z.object({
        title: z.string().min(1).max(200),
        notes: z.string().max(5000).optional(),
        // Only a stored file or an http(s) URL. Other visitors see this value,
        // so a `javascript:` URL rendered as a link would run in their session.
        coverUrl: z
          .string()
          .max(2048)
          .refine((v) => v.startsWith("/app-storage/") || /^https?:\/\//i.test(v), {
            message: "coverUrl must be an /app-storage/ path or an http(s) URL",
          })
          .optional(),
      }),
    )
    .mutation(({ input }) => q.createItem(input)),
});

// ── 台股監控看板：自選清單 + 即時報價 + 法人動態 ───────────────────────────
// 無帳號：任何拿到連結的人都能新增股票與查看；移除由站主在資料庫面板操作。
const CODE_RE = /^[0-9]{4,6}[A-Z]?$/;
const SEARCH_MAX = 20;

const stockRouter = router({
  /** 自選清單 + 即時報價 + 量比（一次呼叫） */
  board: publicProcedure.query(async () => {
    const rows = await q.listWatchlist();
    if (rows.length === 0) {
      return { items: [], quotes: [], volume: [], fetchedAt: new Date().toISOString() };
    }
    const refs = rows.map((r) => ({ code: r.code, market: r.market as Market }));
    const quotes = await ts.getQuotes(refs);
    let volume: unknown[] = rows.map(() => null);
    try {
      volume = await ts.getVolumeStats(refs, quotes);
    } catch {
      // 均量資料抓取失敗時不影響報價顯示，只是不標爆量
    }
    let sparklines: (number[] | null)[] = rows.map(() => null);
    try {
      sparklines = await ts.getSparklines(refs);
    } catch {
      // 走勢資料抓取失敗時不影響報價顯示
    }
    return {
      items: rows.map((r) => ({ id: r.id, code: r.code, name: r.name, market: r.market })),
      quotes,
      volume,
      sparklines,
      fetchedAt: new Date().toISOString(),
    };
  }),

  /** 搜尋代號 / 名稱（新增股票輸入框的自動完成） */
  search: publicProcedure
    .input(z.object({ query: z.string().min(1).max(20), limit: z.number().int().min(1).max(SEARCH_MAX).optional() }))
    .query(async ({ input }) => {
      const hits = await ts.searchSymbols(input.query, input.limit ?? 10);
      const watched = new Set((await q.listWatchlist()).map((r) => r.code));
      return hits.map((h) => ({ ...h, watched: watched.has(h.code) }));
    }),

  /** 新增股票：先驗證代號存在（以交易所清單為準），再寫入 */
  add: publicProcedure
    .input(z.object({ code: z.string().min(1).max(12).transform((s) => s.trim().toUpperCase()) }))
    .mutation(async ({ input }) => {
      if (!CODE_RE.test(input.code)) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "股票代號格式不正確（例如 2330、6488）" });
      }
      if ((await q.countWatchlist()) >= q.WATCHLIST_MAX) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `自選清單最多 ${q.WATCHLIST_MAX} 檔，請先在資料庫面板移除舊的股票`,
        });
      }

      const symbol = (await ts.findSymbol(input.code)) ?? (await ts.probeSymbol(input.code));
      if (!symbol) {
        throw new TRPCError({ code: "NOT_FOUND", message: `找不到股票代號 ${input.code}，請確認是上市或上櫃股票` });
      }

      const row = await q.addWatch({ code: symbol.code, name: symbol.name, market: symbol.market });
      if (!row) {
        throw new TRPCError({ code: "CONFLICT", message: `${symbol.name}（${symbol.code}）已經在監控清單中` });
      }
      return { id: row.id, code: row.code, name: row.name, market: row.market };
    }),

  /** 移除監控股票（共用清單：任何拿到連結的人都能移除） */
  remove: publicProcedure
    .input(z.object({ code: z.string().min(1).max(12).transform((s) => s.trim().toUpperCase()) }))
    .mutation(async ({ input }) => {
      const row = await q.removeWatch(input.code);
      if (!row) {
        throw new TRPCError({ code: "NOT_FOUND", message: `監控清單中找不到 ${input.code}` });
      }
      return { code: row.code, name: row.name };
    }),

  /** 個股走勢（分時 / 每日 / 每週 / 每月，收盤價 + 成交量） */
  trend: publicProcedure
    .input(
      z.object({
        code: z.string().min(1).max(12),
        market: z.enum(["tse", "otc"]).optional(),
        interval: z.enum(["intraday", "day", "week", "month"]).optional(),
      }),
    )
    .query(async ({ input }) => {
      const code = input.code.trim().toUpperCase();
      const interval = input.interval ?? "day";
      const watched = await q.findWatchByCode(code);
      const market =
        input.market ??
        (watched?.market as Market | undefined) ??
        (await ts.findSymbol(code))?.market ??
        "tse";
      if (interval === "intraday") {
        const intraday = await ts.getIntraday(code, market);
        if (!intraday) {
          return { available: false as const, code, market, message: "此檔尚無當日分時走勢資料" };
        }
        return { available: true as const, ...intraday };
      }
      let payload = await ts.getTrend(code, market, interval);
      if (!payload) {
        const other: Market = market === "tse" ? "otc" : "tse";
        payload = await ts.getTrend(code, other, interval);
      }
      if (!payload) {
        return { available: false as const, code, market, message: "交易所尚未提供此檔的日線資料" };
      }
      return { available: true as const, ...payload };
    }),

  /** 個股三大法人買賣超（自動找最近有資料的交易日） */
  institution: publicProcedure
    .input(z.object({ code: z.string().min(1).max(12), market: z.enum(["tse", "otc"]).optional() }))
    .query(async ({ input }) => {
      const code = input.code.trim().toUpperCase();
      // 市場別以自選清單實際存入的為準（交易所清單偶爾抓不到時不會誤判）
      const watched = await q.findWatchByCode(code);
      const market =
        input.market ??
        (watched?.market as Market | undefined) ??
        (await ts.findSymbol(code))?.market ??
        "tse";

      const quote = (await ts.getQuotes([{ code, market }]))[0];
      let payload = await ts.getInstitution(code, market, quote?.volumeLots ?? null);

      // 若該市場查無資料，換另一個市場試一次（如清單判斷錯誤）
      if (!payload) {
        const other: Market = market === "tse" ? "otc" : "tse";
        payload = await ts.getInstitution(code, other, quote?.volumeLots ?? null);
      }

      if (!payload) {
        return {
          available: false as const,
          code,
          market,
          message: "交易所尚未公布此檔的三大法人買賣超資料（可能是新上市或非上市櫃股票）",
        };
      }
      return { available: true as const, ...payload, name: quote?.name || watched?.name || payload.name };
    }),
});

// Sanitize a caller-supplied filename down to a safe key BASENAME: take the
// last path segment (so "/../shared/report.pdf" can't steer the rest of the
// key), keep only [A-Za-z0-9._-], strip leading dots (so a survivor of "." or
// ".." can't slip through as a bare segment), and fall back to a fixed constant
// when nothing survives. Exported so it can be unit-tested directly.
//
// The stem and the extension are sanitized SEPARATELY, and that split is the
// whole point. Sanitizing the basename as one string used to destroy the
// extension of any file whose stem was entirely non-ASCII: the allowlist below
// deleted every CJK character in "风景.png", leaving ".png", and the leading-dot
// strip — there to kill "." / ".." / dotfiles — then ate the extension
// separator, because by that point it was the only dot left. The object landed
// in storage as "<uuid>-png". Splitting first means the leading-dot rule only
// ever sees the stem, where a leading dot really is a dotfile prefix.
export function sanitizeBasename(name: string): string {
  // Split on "\\" too: it cannot steer a path segment (the key joins on "/"),
  // but a Windows path would otherwise fold its directories into the stem.
  const last = name.split(/[/\\]/).pop() ?? "";
  // `> 0`, not `>= 0`: in ".gitignore" the dot is a dotfile prefix, not an
  // extension separator, so the whole name is the stem.
  const dot = last.lastIndexOf(".");
  const rawStem = dot > 0 ? last.slice(0, dot) : last;
  const rawExt = dot > 0 ? last.slice(dot + 1) : "";
  const stem =
    rawStem.replace(/[^A-Za-z0-9._-]/g, "").replace(/^\.+/, "") || "upload";
  // No dots or separators in an extension, and capped — the key is
  // `${uuid}-${basename}`, so a long tail buys nothing.
  const ext = rawExt.replace(/[^A-Za-z0-9]/g, "").slice(0, 10);
  return ext ? `${stem}.${ext}` : stem;
}

// Example file-upload router. The three-step protocol matters: the browser PUTs
// straight to object storage, so the server only learns the upload succeeded when
// the client calls `commit`. Skipping commit leaves an unindexed orphan object —
// never a row pointing at nothing.
//
//   1. uploadUrl  → signed PUT URL + the key to commit later + an uploadToken
//   2. browser    → PUT the bytes to uploadUrl
//   3. commit     → index it (size/type are read back from storage)
//
// No accounts means no identity to check, and the key is public (it is in every
// /app-storage/<key> link). So commit and remove demand the uploadToken that
// only uploadUrl hands out: without it, anyone who saw a file's link could
// delete it. The client keeps the token next to the key, in memory, and never
// puts it in a URL or a shared row.
function requireUploadToken(key: string, token: string): void {
  if (!verifyStorageUploadToken(key, token)) {
    throw new TRPCError({ code: "FORBIDDEN", message: "that upload does not belong to you" });
  }
}

const filesRouter = router({
  uploadUrl: publicProcedure
    .input(z.object({ name: z.string().min(1).max(255), contentType: z.string().min(1).max(255) }))
    .mutation(async ({ input }) => {
      // The uuid prefix makes the key unguessable ONLY if the rest of the key
      // isn't attacker-controlled — sanitizeBasename strips the client-supplied
      // `name` down to a safe basename first, so it can't steer path segments
      // (e.g. "/../report.pdf") into someone else's key.
      const key = `${crypto.randomUUID()}-${sanitizeBasename(input.name)}`;
      try {
        const { uploadUrl, publicPath } = await storagePutUrl(key, input.contentType);
        return { key, uploadUrl, publicPath, uploadToken: storageUploadToken(key) };
      } catch (e) {
        if (e instanceof StorageError && e.code === "failed") {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              "upload rejected by storage — check contentType is on the platform's whitelist " +
              "(see AGENT.md: png/jpeg/gif/webp/avif, pdf, text/plain, csv, json, mpeg/wav audio, mp4/webm video)",
          });
        }
        throw e;
      }
    }),

  commit: publicProcedure
    .input(z.object({ key: z.string().min(1).max(512), name: z.string().min(1).max(255), uploadToken: z.string().min(1).max(64) }))
    .mutation(async ({ input }) => {
      requireUploadToken(input.key, input.uploadToken);
      try {
        return await storageCommit(input.key, { name: input.name });
      } catch (e) {
        if (e instanceof StorageError && e.code === "not_found") {
          throw new TRPCError({ code: "NOT_FOUND", message: "upload not found — did the PUT succeed?" });
        }
        if (e instanceof StorageError && e.code === "forbidden") {
          throw new TRPCError({ code: "FORBIDDEN", message: "that upload cannot be committed" });
        }
        throw e;
      }
    }),

  // The uploadToken limits remove to the visitor who uploaded the file, and
  // storageDeleteAnonymous only ever matches rows with a null owner, so an
  // owned file is out of reach either way.
  remove: publicProcedure
    .input(z.object({ key: z.string().min(1).max(512), uploadToken: z.string().min(1).max(64) }))
    .mutation(async ({ input }) => {
      requireUploadToken(input.key, input.uploadToken);
      try {
        return await storageDeleteAnonymous(input.key);
      } catch (e) {
        if (e instanceof StorageError && e.code === "forbidden") {
          throw new TRPCError({ code: "BAD_REQUEST", message: "malformed key" });
        }
        throw e;
      }
    }),
});

export const appRouter = router({
  auth: authRouter,
  items: itemsRouter,
  files: filesRouter,
  stock: stockRouter,
});

export type AppRouter = typeof appRouter;

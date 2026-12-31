// ── AGENT-OWNED: business data-access ────────────────────────────────────────
// 台股監控看板
//   1) watchlist — 自選清單（無帳號，全體訪客共用一份，只能新增與讀取）
//   2) items     — 離板範例資料表，保留以免動到既有測試
import { desc, eq } from "drizzle-orm";
import { db } from "./_core/db";
import { items, watchlist } from "../drizzle/schema";

// ── 自選清單 ──────────────────────────────────────────────────────────────
export const WATCHLIST_MAX = 60;

export async function listWatchlist(limit = WATCHLIST_MAX) {
  return db.select().from(watchlist).orderBy(desc(watchlist.createdAt)).limit(limit);
}

export async function findWatchByCode(code: string) {
  const [row] = await db.select().from(watchlist).where(eq(watchlist.code, code)).limit(1);
  return row ?? null;
}

export async function addWatch(input: { code: string; name: string; market: string }) {
  const [row] = await db
    .insert(watchlist)
    .values({ code: input.code, name: input.name, market: input.market })
    .onConflictDoNothing({ target: watchlist.code })
    .returning();
  return row ?? null; // null = 已在清單中
}

export async function countWatchlist() {
  const rows = await db.select({ id: watchlist.id }).from(watchlist).limit(WATCHLIST_MAX + 1);
  return rows.length;
}

/** 從監控清單移除一檔（回傳被刪的列；null = 不在清單中） */
export async function removeWatch(code: string) {
  const [row] = await db.delete(watchlist).where(eq(watchlist.code, code)).returning();
  return row ?? null;
}

// ── 範例 items（保留） ─────────────────────────────────────────────────
export async function listItems(limit: number) {
  return db.select().from(items).orderBy(desc(items.createdAt)).limit(limit);
}

export async function createItem(input: { title: string; notes?: string; coverUrl?: string }) {
  const [row] = await db
    .insert(items)
    .values({
      title: input.title,
      notes: input.notes ?? null,
      coverUrl: input.coverUrl ?? null,
    })
    .returning();
  return row;
}

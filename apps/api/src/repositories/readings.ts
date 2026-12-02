import {
  type CreateReading,
  type Reading,
  type UpdateReading,
  readingRuleViolations,
} from '@bookshelf/schema';
import { eq } from 'drizzle-orm';
import type { Db } from '../db/client';
import { readings } from '../db/schema';
import { ulid } from '../lib/id';
import { hasSqliteCode } from '../lib/sqlite-errors';

// DB の行 → API の形。カラムを足しても勝手にレスポンスに漏れないよう、明示的に詰め替える
export function toReading(row: typeof readings.$inferSelect): Reading {
  return {
    id: row.id,
    bookId: row.bookId,
    status: row.status,
    startedOn: row.startedOn,
    finishedOn: row.finishedOn,
    rating: row.rating,
    note: row.note,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function getReading(db: Db, id: string): Reading | null {
  const row = db.select().from(readings).where(eq(readings.id, id)).get();
  return row ? toReading(row) : null;
}

export type CreateReadingResult =
  | { ok: true; reading: Reading }
  | { ok: false; reason: 'book_not_found' };

export function createReading(db: Db, bookId: string, input: CreateReading): CreateReadingResult {
  try {
    const row = db
      .insert(readings)
      .values({ id: ulid(), bookId, ...input })
      .returning()
      .get();
    return { ok: true, reading: toReading(row) };
  } catch (err) {
    // 本の存在を事前に SELECT で確かめると、確認と INSERT の間に本が消されうる（TOCTOU）。
    // 外部キー制約に判定を任せて、違反したら「本がない」と翻訳する（PRAGMA foreign_keys = ON が前提）
    if (hasSqliteCode(err, 'SQLITE_CONSTRAINT_FOREIGNKEY')) {
      return { ok: false, reason: 'book_not_found' };
    }
    throw err;
  }
}

export type UpdateReadingResult =
  | { ok: true; reading: Reading }
  | { ok: false; reason: 'not_found' }
  | { ok: false; reason: 'rule_violation'; errors: { path: string; message: string }[] };

/**
 * 読書記録を部分更新する。
 *
 * 複数フィールドにまたがるルールは、送られた値だけでは判定できない。
 * 例: `{"finishedOn": null}` は、既存の status が done なら「done なのに読了日がない」違反になる。
 * そのため「既存の行を読む → 送られた値をマージ → 検証 → 書き込む」を1つのトランザクションで行う。
 * 読んでから書くまでの間に別の更新が割り込むと、検証に使った値が古くなるため。
 *
 * `immediate` で始めて、最初の SELECT の時点で書き込みロックを取る。既定の deferred だと
 * SELECT 後に別の接続が書き込んだとき、UPDATE が SQLITE_BUSY_SNAPSHOT で失敗して 500 になる
 * （待っても解消しない）。immediate なら BEGIN の時点で busy timeout まで待てる。
 */
export function updateReading(db: Db, id: string, input: UpdateReading): UpdateReadingResult {
  return db.transaction((tx): UpdateReadingResult => {
    const current = tx.select().from(readings).where(eq(readings.id, id)).get();
    if (!current) return { ok: false, reason: 'not_found' };

    // input に存在しないキーは既存の値のまま。null は null で上書き（JSON Merge Patch 風）
    const errors = readingRuleViolations({ ...current, ...input });
    if (errors.length > 0) return { ok: false, reason: 'rule_violation', errors };

    // updatedAt は schema の $onUpdateFn で自動更新される
    const row = tx.update(readings).set(input).where(eq(readings.id, id)).returning().get();
    if (!row) throw new Error(`Reading ${id} disappeared inside the transaction`);
    return { ok: true, reading: toReading(row) };
  }, { behavior: 'immediate' });
}

/** @returns 削除したら true、存在しなければ false */
export function deleteReading(db: Db, id: string): boolean {
  const result = db.delete(readings).where(eq(readings.id, id)).run();
  return result.changes > 0;
}

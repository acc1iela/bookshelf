/**
 * better-sqlite3 の制約エラーかどうかを判定する（Drizzle がラップしている場合は cause を辿る）。
 * 例: 'SQLITE_CONSTRAINT_UNIQUE'（一意制約）, 'SQLITE_CONSTRAINT_FOREIGNKEY'（外部キー制約）
 */
export function hasSqliteCode(err: unknown, code: string): boolean {
  let current: unknown = err;
  while (current instanceof Error) {
    if ('code' in current && current.code === code) return true;
    current = current.cause;
  }
  return false;
}

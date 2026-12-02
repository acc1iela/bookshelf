import { z } from 'zod';

// ---------------------------------------------------------------------------
// 共通
// ---------------------------------------------------------------------------

/** DB の CHECK 制約もこの配列から作る（値の定義を1か所にまとめる） */
export const READING_STATUSES = ['want', 'reading', 'done', 'abandoned'] as const;
export const readingStatusSchema = z.enum(READING_STATUSES);
export type ReadingStatus = z.infer<typeof readingStatusSchema>;

/** YYYY-MM-DD（日付のみ） */
const dateOnly = z.iso.date();

// ---------------------------------------------------------------------------
// Book
// ---------------------------------------------------------------------------

/** ISBN-13。ハイフンなしの13桁 */
const isbn13 = z.string().regex(/^\d{13}$/, 'must be 13 digits without hyphens');

/**
 * Book の各フィールドの「値としての」ルール。default を持たせない。
 * create と update で「省略されたときの扱い」が違うため、それぞれ下で組み立てる。
 */
const bookFields = {
  isbn: isbn13.nullable(),
  title: z.string().trim().min(1).max(500),
  authors: z.array(z.string().trim().min(1).max(200)).max(20),
  publisher: z.string().trim().min(1).max(200).nullable(),
  publishedOn: dateOnly.nullable(),
  pageCount: z.int().positive().max(100_000).nullable(),
  coverUrl: z.url({ protocol: /^https?$/ }).nullable(),
};

/** POST /api/books のリクエストボディ。省略された項目は null / [] で埋める */
export const createBookSchema = z.object({
  ...bookFields,
  isbn: bookFields.isbn.default(null),
  authors: bookFields.authors.default([]),
  publisher: bookFields.publisher.default(null),
  publishedOn: bookFields.publishedOn.default(null),
  pageCount: bookFields.pageCount.default(null),
  coverUrl: bookFields.coverUrl.default(null),
});
export type CreateBookInput = z.input<typeof createBookSchema>;
export type CreateBook = z.output<typeof createBookSchema>;

/**
 * PATCH /api/books/:id のリクエストボディ（JSON Merge Patch 風）
 * - キーなし → 変更しない（default を付けないことで「省略」が保たれる）
 * - null → 値を消す（title / authors は消せないので nullable にしていない）
 * - 未知のキーは除去される。結果として空になったら 422（`{"titel": "x"}` のような typo を黙って通さない）
 */
export const updateBookSchema = z
  .object(bookFields)
  .partial()
  .refine((body) => Object.keys(body).length > 0, {
    message: 'at least one known field is required',
  });
export type UpdateBook = z.output<typeof updateBookSchema>;

/** GET /api/books のクエリパラメータ（クエリは常に文字列で来るので coerce する） */
export const listBooksQuerySchema = z.object({
  q: z.string().trim().min(1).max(200).optional(),
  status: readingStatusSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.ulid().optional(),
});
export type ListBooksQuery = z.output<typeof listBooksQuerySchema>;

/** レスポンスの Book（DB の形ではなく API の形） */
export type Book = {
  id: string;
  isbn: string | null;
  title: string;
  authors: string[];
  publisher: string | null;
  publishedOn: string | null;
  pageCount: number | null;
  coverUrl: string | null;
  createdAt: string;
  updatedAt: string;
};

export type BookListItem = Book & { currentStatus: ReadingStatus | null };

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

export type Reading = {
  id: string;
  bookId: string;
  status: ReadingStatus;
  startedOn: string | null;
  finishedOn: string | null;
  rating: number | null;
  note: string | null;
  createdAt: string;
  updatedAt: string;
};

/** Reading の各フィールドの「値としての」ルール。Book と同じく default は持たせない */
const readingFields = {
  status: readingStatusSchema,
  startedOn: dateOnly.nullable(),
  finishedOn: dateOnly.nullable(),
  rating: z.int().min(1).max(5).nullable(),
  note: z.string().max(10_000).nullable(),
};

/** 複数フィールドにまたがるルールの判定に必要な項目 */
export type ReadingRuleTarget = Pick<Reading, 'status' | 'startedOn' | 'finishedOn' | 'rating'>;

const RATABLE_STATUSES: readonly ReadingStatus[] = ['done', 'abandoned'];

/**
 * 複数フィールドにまたがる整合性ルール（docs/api.md「整合性ルール」）。
 * POST では Zod から、PATCH では「既存の値 + 送られた値」をマージした結果に対して呼ぶ。
 * 判定を1か所にまとめて、POST と PATCH でルールがずれないようにする。
 */
export function readingRuleViolations(r: ReadingRuleTarget): { path: string; message: string }[] {
  const violations: { path: string; message: string }[] = [];

  // YYYY-MM-DD は桁数が固定なので、文字列の大小比較がそのまま日付の前後になる
  if (r.startedOn !== null && r.finishedOn !== null && r.finishedOn < r.startedOn) {
    violations.push({ path: 'finishedOn', message: 'must be on or after startedOn' });
  }
  if (r.status === 'done' && r.finishedOn === null) {
    violations.push({ path: 'finishedOn', message: 'is required when status is "done"' });
  }
  if (r.rating !== null && !RATABLE_STATUSES.includes(r.status)) {
    violations.push({
      path: 'rating',
      message: 'can only be set when status is "done" or "abandoned"',
    });
  }
  return violations;
}

/** POST /api/books/:id/readings のリクエストボディ。省略された項目は null で埋める */
export const createReadingSchema = z
  .object({
    status: readingFields.status,
    startedOn: readingFields.startedOn.default(null),
    finishedOn: readingFields.finishedOn.default(null),
    rating: readingFields.rating.default(null),
    note: readingFields.note.default(null),
  })
  .superRefine((body, ctx) => {
    for (const v of readingRuleViolations(body)) {
      ctx.addIssue({ code: 'custom', path: [v.path], message: v.message });
    }
  });
export type CreateReading = z.output<typeof createReadingSchema>;

/**
 * PATCH /api/readings/:id のリクエストボディ（Book と同じ JSON Merge Patch 風）。
 * ここでは「値として正しいか」だけを見る。複数フィールドのルールは、既存の値とマージしないと
 * 判定できない（例: `{"finishedOn": null}` は、既存の status が done なら違反）ので、repository で検証する。
 */
export const updateReadingSchema = z
  .object(readingFields)
  .partial()
  .refine((body) => Object.keys(body).length > 0, {
    message: 'at least one known field is required',
  });
export type UpdateReading = z.output<typeof updateReadingSchema>;

/** GET /api/books/:id のレスポンス。readings は新しい順 */
export type BookDetail = Book & { currentStatus: ReadingStatus | null; readings: Reading[] };

export type BookList = {
  items: BookListItem[];
  nextCursor: string | null;
};

// ---------------------------------------------------------------------------
// Problem Details（RFC 9457）
// ---------------------------------------------------------------------------

export type Problem = {
  type: string;
  title: string;
  status: number;
  detail?: string;
  errors?: { path: string; message: string }[];
};

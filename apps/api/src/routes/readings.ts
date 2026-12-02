import { updateReadingSchema } from '@bookshelf/schema';
import { zValidator } from '@hono/zod-validator';
import { type Context, Hono } from 'hono';
import type { Db } from '../db/client';
import { problem, validationHook } from '../lib/problem';
import { deleteReading, getReading, updateReading } from '../repositories/readings';

const readingNotFound = (c: Context) =>
  problem(c, { type: 'not-found', title: 'Reading not found', status: 404 });

/**
 * 作成後の操作は、親（Book）を経由しないフラットなパスにする（docs/api.md）。
 * 作成（POST /books/:id/readings）は routes/books.ts にある。
 */
export function readingsRoute(db: Db) {
  return new Hono()
    .get('/:id', (c) => {
      const reading = getReading(db, c.req.param('id'));
      if (!reading) return readingNotFound(c);
      return c.json(reading, 200);
    })
    .patch('/:id', zValidator('json', updateReadingSchema, validationHook), (c) => {
      const result = updateReading(db, c.req.param('id'), c.req.valid('json'));
      if (!result.ok) {
        if (result.reason === 'not_found') return readingNotFound(c);
        // 既存の値とマージした結果がルール違反。Zod の検証エラーと同じ形で返す
        return problem(c, {
          type: 'validation-error',
          title: 'Validation failed',
          status: 422,
          detail: `Request body has ${result.errors.length} invalid field(s).`,
          errors: result.errors,
        });
      }
      return c.json(result.reading, 200);
    })
    .delete('/:id', (c) => {
      if (!deleteReading(db, c.req.param('id'))) return readingNotFound(c);
      return c.body(null, 204);
    });
}

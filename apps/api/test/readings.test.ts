import type { Book, BookDetail, Problem, Reading } from '@bookshelf/schema';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { createDb } from '../src/db/client';

let app: ReturnType<typeof createApp>;
let book: Book;

function request(method: string, path: string, body?: unknown) {
  return app.request(path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function createReading(body: Record<string, unknown>, bookId = book.id): Promise<Reading> {
  const res = await request('POST', `/api/books/${bookId}/readings`, body);
  expect(res.status).toBe(201);
  return (await res.json()) as Reading;
}

beforeEach(async () => {
  app = createApp(createDb(':memory:'));
  const res = await request('POST', '/api/books', { title: '海辺のカフカ', authors: ['村上春樹'] });
  book = (await res.json()) as Book;
});

describe('POST /api/books/:id/readings', () => {
  it('201 を返し、Location ヘッダーと省略項目の null を含む', async () => {
    const res = await request('POST', `/api/books/${book.id}/readings`, { status: 'want' });

    expect(res.status).toBe(201);
    const reading = (await res.json()) as Reading;
    expect(res.headers.get('Location')).toBe(`/api/readings/${reading.id}`);
    expect(reading).toMatchObject({
      bookId: book.id,
      status: 'want',
      startedOn: null,
      finishedOn: null,
      rating: null,
      note: null,
    });

    // Location の URL で実際に取得できる
    const location = res.headers.get('Location') ?? '';
    expect((await app.request(location)).status).toBe(200);
  });

  it('本の currentStatus に反映される', async () => {
    await createReading({ status: 'reading', startedOn: '2026-11-01' });

    const detail = (await (await app.request(`/api/books/${book.id}`)).json()) as BookDetail;
    expect(detail.currentStatus).toBe('reading');
    expect(detail.readings).toHaveLength(1);
  });

  it('存在しない本には 404 を返す（外部キー制約の違反を翻訳している）', async () => {
    const res = await request('POST', '/api/books/01JDNOTEXIST0000000000000/readings', {
      status: 'want',
    });
    expect(res.status).toBe(404);
    expect(res.headers.get('Content-Type')).toBe('application/problem+json');
  });

  it('値として不正なら 422（rating は 1〜5 の整数、status は定義済みの値）', async () => {
    const res = await request('POST', `/api/books/${book.id}/readings`, {
      status: 'finished',
      rating: 4.5,
    });
    expect(res.status).toBe(422);
    const body = (await res.json()) as Problem;
    expect(body.errors?.map((e) => e.path).sort()).toEqual(['rating', 'status']);
  });

  describe('整合性ルール', () => {
    it('finishedOn が startedOn より前なら 422。同じ日なら OK（境界値）', async () => {
      const ng = await request('POST', `/api/books/${book.id}/readings`, {
        status: 'done',
        startedOn: '2026-11-10',
        finishedOn: '2026-11-09',
      });
      expect(ng.status).toBe(422);
      expect(((await ng.json()) as Problem).errors).toEqual([
        { path: 'finishedOn', message: 'must be on or after startedOn' },
      ]);

      await createReading({ status: 'done', startedOn: '2026-11-10', finishedOn: '2026-11-10' });
    });

    it('status が done なら finishedOn は必須', async () => {
      const res = await request('POST', `/api/books/${book.id}/readings`, { status: 'done' });
      expect(res.status).toBe(422);
      expect(((await res.json()) as Problem).errors).toEqual([
        { path: 'finishedOn', message: 'is required when status is "done"' },
      ]);
    });

    it('rating は done / abandoned のときだけ設定できる', async () => {
      const ng = await request('POST', `/api/books/${book.id}/readings`, {
        status: 'reading',
        rating: 3,
      });
      expect(ng.status).toBe(422);
      expect(((await ng.json()) as Problem).errors?.[0]?.path).toBe('rating');

      await createReading({ status: 'abandoned', rating: 2 });
      await createReading({ status: 'done', finishedOn: '2026-11-30', rating: 5 });
    });
  });
});

describe('GET /api/readings/:id', () => {
  it('存在しなければ 404', async () => {
    const res = await app.request('/api/readings/01JDNOTEXIST0000000000000');
    expect(res.status).toBe(404);
  });
});

describe('PATCH /api/readings/:id', () => {
  it('送ったキーだけ更新し、送らなかったキーは変更しない', async () => {
    const reading = await createReading({ status: 'reading', startedOn: '2026-11-01', note: 'メモ' });

    const res = await request('PATCH', `/api/readings/${reading.id}`, {
      status: 'done',
      finishedOn: '2026-11-20',
      rating: 4,
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      status: 'done',
      startedOn: '2026-11-01', // 送っていない → そのまま
      finishedOn: '2026-11-20',
      rating: 4,
      note: 'メモ', // 送っていない → そのまま
    });
  });

  describe('整合性ルールは「既存の値 + 送った値」で判定する', () => {
    it('done の記録から finishedOn だけ消すと 422', async () => {
      const reading = await createReading({ status: 'done', finishedOn: '2026-11-20' });

      // body 単体（{ finishedOn: null }）には何の問題もない。既存の status: done と合わせると違反になる
      const res = await request('PATCH', `/api/readings/${reading.id}`, { finishedOn: null });

      expect(res.status).toBe(422);
      expect(((await res.json()) as Problem).errors).toEqual([
        { path: 'finishedOn', message: 'is required when status is "done"' },
      ]);
    });

    it('既存の startedOn より前の finishedOn は 422', async () => {
      const reading = await createReading({ status: 'reading', startedOn: '2026-11-10' });

      const res = await request('PATCH', `/api/readings/${reading.id}`, {
        status: 'done',
        finishedOn: '2026-11-01',
      });
      expect(res.status).toBe(422);
    });

    it('rating 付きの done を reading に戻すなら、rating: null も一緒に送る必要がある', async () => {
      const reading = await createReading({ status: 'done', finishedOn: '2026-11-20', rating: 5 });

      const ng = await request('PATCH', `/api/readings/${reading.id}`, { status: 'reading' });
      expect(ng.status).toBe(422);

      const ok = await request('PATCH', `/api/readings/${reading.id}`, {
        status: 'reading',
        rating: null,
      });
      expect(ok.status).toBe(200);
    });

    it('422 のときは DB を変更しない', async () => {
      const reading = await createReading({ status: 'done', finishedOn: '2026-11-20' });

      await request('PATCH', `/api/readings/${reading.id}`, { finishedOn: null, note: '変更' });

      const after = (await (await app.request(`/api/readings/${reading.id}`)).json()) as Reading;
      expect(after).toEqual(reading);
    });
  });

  it('存在しない記録は 404', async () => {
    const res = await request('PATCH', '/api/readings/01JDNOTEXIST0000000000000', { note: 'x' });
    expect(res.status).toBe(404);
  });

  it('既知のキーが1つもなければ 422（typo を黙って成功させない）', async () => {
    const reading = await createReading({ status: 'want' });
    const res = await request('PATCH', `/api/readings/${reading.id}`, { stauts: 'done' });
    expect(res.status).toBe(422);
  });
});

describe('DELETE /api/readings/:id', () => {
  it('204 を返し、以降の GET と2回目の DELETE は 404。本は残る', async () => {
    const reading = await createReading({ status: 'want' });

    expect((await request('DELETE', `/api/readings/${reading.id}`)).status).toBe(204);
    expect((await app.request(`/api/readings/${reading.id}`)).status).toBe(404);
    expect((await request('DELETE', `/api/readings/${reading.id}`)).status).toBe(404);

    const detail = (await (await app.request(`/api/books/${book.id}`)).json()) as BookDetail;
    expect(detail.readings).toEqual([]);
    expect(detail.currentStatus).toBeNull();
  });
});

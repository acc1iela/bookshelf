import { monotonicFactory } from 'ulidx';

// 同じミリ秒内に複数生成しても単調増加する ULID。id 順 = 作成順を保証する。
// テーブルごとに factory を作らず1つを共有して、アプリ全体で順序を揃える
export const ulid = monotonicFactory();

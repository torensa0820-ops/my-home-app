// 献立（gas/meal.js）と、買い物リストの店名のテスト。gas/ のコードを、メモリの中の偽のシートで動かす
process.env.TZ = 'Asia/Tokyo';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createFakeGas } from '../lib/fake-gas.mjs';

const NOW = '2027-01-09T10:00:00+09:00', key = 'verify-dummy-key';
const ID = n => `11111111-1111-4111-8111-${String(n).padStart(12, '0')}`;
const lists = [
  { id: 'l1', name: 'みほんスーパー', kind: '買い物', store: 'みほんマート,みほん商店', sortOrder: 1, active: true },
  { id: 'l2', name: '見本の買い物', kind: '買い物', store: 'みほんマート', sortOrder: 2, active: true },
  { id: 'l3', name: '見本の家事', kind: '家事', store: '', sortOrder: 3, active: true },
  { id: 'l4', name: 'その他・店未定', kind: '買い物', store: '', sortOrder: 4, active: true },
];
const REMINDER = ['id', 'listId', 'title', 'qty', 'memo', 'assignee', 'rule', 'cycle', 'nextDue', 'lastDone', 'notifiedFor', 'status', 'doneAt', 'doneBy', 'source', 'stockItemName', 'createdAt', 'updatedAt'];
function setup(meals = [], { stock = [{ id: 's1', itemName: '見本の塩', stock: 1, category: '', location: '', tags: '', expirationDate: '', modelNumber: '', lastUpdated: '', reorderAt: '', buyFlag: '', size: '' }], reminders = [] } = {}) {
  const gas = createFakeGas({ now: NOW, key, sheets: { 在庫: stock, リマインダーリスト: lists } });
  gas.put('リマインダー', reminders, REMINDER);
  gas.run('setupMeals()');
  const head = gas.book.get('献立').values[0];
  meals.forEach(m => gas.book.get('献立').values.push(head.map(h => m[h] ?? '')));
  return gas;
}
const nabe = { id: 'm1', title: '見本鍋', status: '', ingredients: '見本白菜,見本肉', missing: '見本豆腐,見本ねぎ', confidence: '高', source: 'レシート' };
const was = o => ({ date: '', title: '見本鍋', status: '', ingredients: '見本白菜,見本肉', missing: '見本豆腐,見本ねぎ', useBy: '', note: '', ...o });
const decide = (gas, date, o = {}) => gas.post({ type: 'meal', action: 'edit', id: 'm1', was: was(), date, status: '予定', ...o });

test('setupMeals：列と書式を用意し、もう一度実行してもデータはそのまま', () => {
  const gas = setup([nabe]);
  assert.deepEqual(gas.book.get('献立').values[0], ['id', 'date', 'title', 'status', 'ingredients', 'missing', 'receiptIds', 'useBy', 'confidence', 'reason', 'source', 'note', 'createdAt', 'updatedAt']);
  assert.deepEqual(gas.book.get('献立の決まり').values, [['id', 'kind', 'content', 'status', 'source', 'createdAt', 'updatedAt']]);
  assert.deepEqual(gas.book.get('献立').formats, { 2: '@', 8: '@' });
  const before = JSON.stringify(gas.book.get('献立').values);
  gas.run('setupMeals()');
  assert.equal(JSON.stringify(gas.book.get('献立').values), before);
});

test('debugMealPreview：シートに書かない', () => {
  const gas = setup([nabe]);
  const writes = () => [...gas.book.values()].map(s => s.writes).join();
  const before = writes();
  gas.logs.length = 0;
  gas.run('debugMealPreview()');
  assert.equal(writes(), before);
  assert.match(gas.logs.join('\n'), /確認待ち1.*\n[\s\S]*見本鍋/);
});

test('getMeals：シートがない・見出しもないときは空', () => {
  const gas = createFakeGas({ now: NOW, key });
  assert.deepEqual(gas.post({ type: 'get', action: 'getMeals' }), { ready: false, meals: [], rules: [] });
  gas.run('SpreadsheetApp.getActiveSpreadsheet().insertSheet("献立")');
  assert.deepEqual(gas.post({ type: 'get', action: 'getMeals' }), { ready: true, meals: [], rules: [] });
});

test('getMeals：確認待ち・日が未定・35日前以降の予定と、候補の決まりだけを返す', () => {
  const m = (id, status, date) => ({ id, title: id, status, date });
  const gas = setup([m('待ち', '', ''), m('未定', '予定', ''), m('35日前', '予定', '2026-12-05'), m('36日前', '予定', '2026-12-04'), m('違う', '違う', ''), m('削除', '削除', '2027-01-09')]);
  gas.put('献立の決まり', [{ id: 'r1', kind: '見本', content: '候補の決まり', status: '候補' }, { id: 'r2', content: '有効', status: '' }, { id: 'r3', content: '無効', status: '無効' }]);
  const d = gas.post({ type: 'get', action: 'getMeals' });
  assert.deepEqual(d.meals.map(x => x.id), ['待ち', '未定', '35日前']);
  assert.deepEqual(d.rules, [{ id: 'r1', kind: '見本', content: '候補の決まり', status: '候補' }]);
});

test('日付のセルが日付型に変わっていても yyyy-MM-dd で返す', () => {
  const gas = setup([{ ...nabe, status: '予定' }]);
  gas.run(`SpreadsheetApp.getActiveSpreadsheet().getSheetByName("献立").getRange(2, 2).setValue(new Date(2027, 0, 11))`);
  assert.equal(gas.post({ type: 'get', action: 'getMeals' }).meals[0].date, '2027-01-11');
});

test('確認：date と status だけを書き、ほかの列は変えない。排他をかけて外す', () => {
  const gas = setup([{ id: 'm0', title: '別の見本' }, nabe]);
  const res = decide(gas, '2027-01-11');
  assert.equal(res.status, 'success');
  const [other, row] = gas.rows('献立');
  assert.deepEqual([row.date, row.status, row.title, row.missing], ['2027-01-11', '予定', '見本鍋', '見本豆腐,見本ねぎ']);
  assert.equal(other.status, '');
  assert.deepEqual(gas.lock, { held: 0, taken: 1 });
});

test('2人が続けて押したとき：同じ日なら成功、違う日なら断って上書きしない', () => {
  const gas = setup([nabe]);
  decide(gas, '2027-01-11');
  assert.equal(decide(gas, '2027-01-11').status, 'success');
  const res = decide(gas, '2027-01-12');
  assert.equal(res.status, 'error');
  assert.match(res.message, /ほかの端末/);
  assert.equal(gas.rows('献立')[0].date, '2027-01-11');
  assert.equal(gas.rows('献立').length, 1);
});

test('書き込みの前に行がずれても、id で探し直して正しい行に書く', () => {
  const gas = setup([nabe]);
  gas.book.get('献立').values.splice(1, 0, ['m9', '', '割り込んだ見本']);
  decide(gas, '2027-01-11');
  assert.deepEqual(gas.rows('献立').map(r => r.date), ['', '2027-01-11']);
});

test('不正な値は断る・合言葉が違えば何も書かない', () => {
  const gas = setup([nabe]);
  for (const o of [{ status: '完了' }, { date: 'あした' }, { title: ' ' }]) assert.equal(decide(gas, '2027-01-11', o).status, 'error', JSON.stringify(o));
  assert.equal(decide(gas, '2027-01-11', { key: 'wrong' }).auth, 'wrong');
  assert.equal(gas.rows('献立')[0].status, '');
});

test('手入力・もう1回分：同じ id を送り直しても二重にならない', () => {
  const gas = setup([{ ...nabe, status: '予定', date: '2027-01-11', useBy: '2027-01-12' }]);
  const add = { type: 'meal', action: 'add', id: ID(1), title: '見本カレー', date: '2027-01-13' };
  gas.post(add);
  assert.equal(gas.post(add).meal.title, '見本カレー');
  const copy = { type: 'meal', action: 'copy', id: ID(2), from: 'm1' };
  gas.post(copy);
  gas.post(copy);
  const rows = gas.rows('献立');
  assert.equal(rows.length, 3);
  assert.deepEqual([rows[1].source, rows[1].status, rows[1].date], ['手入力', '予定', '2027-01-13']);
  assert.deepEqual([rows[2].title, rows[2].ingredients, rows[2].status, rows[2].date, rows[2].missing], ['見本鍋', '見本白菜,見本肉', '予定', '', '']);
  assert.equal(gas.post({ ...add, id: 'm1' }).status, 'error');
});

test('足りない具材：店が2つ以上のリストは memo に店を書き、missing から外す', () => {
  const gas = setup([{ ...nabe, status: '予定', date: '2027-01-11' }]);
  const res = gas.post({ type: 'meal', action: 'missing', id: 'm1', name: '見本豆腐', listId: 'l1' });
  assert.equal(res.existed, false);
  const [row] = gas.rows('リマインダー');
  assert.deepEqual([row.title, row.listId, row.memo, row.source, row.status], ['見本豆腐', 'l1', '献立：見本鍋 1/11\n店：みほんマート/みほん商店', '手入力', '']);
  assert.equal(gas.rows('献立')[0].missing, '見本ねぎ');
  // 続けて押しても2件にならない
  assert.equal(gas.post({ type: 'meal', action: 'missing', id: 'm1', name: '見本豆腐', listId: 'l1' }).status, 'error');
  assert.equal(gas.rows('リマインダー').length, 1);
});

test('足りない具材：日が未定・店が1つなら、memo は献立名だけ', () => {
  const gas = setup([nabe]);
  gas.post({ type: 'meal', action: 'missing', id: 'm1', name: '見本豆腐', listId: 'l2' });
  assert.equal(gas.rows('リマインダー')[0].memo, '献立：見本鍋');
});

test('足りない具材：同じリストに同じ名前のまだの品目があれば足さない（完了済み・別のリストなら足す）', () => {
  const item = (id, listId, status) => ({ id, listId, title: '見本豆腐', status });
  const run = reminders => {
    const gas = setup([nabe], { reminders });
    const res = gas.post({ type: 'meal', action: 'missing', id: 'm1', name: '見本豆腐', listId: 'l1' });
    return [res.existed, gas.rows('リマインダー').length, gas.rows('献立')[0].missing];
  };
  assert.deepEqual(run([item('t1', 'l1', '')]), [true, 1, '見本ねぎ']);
  assert.deepEqual(run([item('t1', 'l1', 'done')]), [false, 2, '見本ねぎ']);
  assert.deepEqual(run([item('t1', 'l2', '')]), [false, 2, '見本ねぎ']);
});

test('足りない具材：買い物でないリストには入れない', () => {
  const gas = setup([nabe]);
  assert.equal(gas.post({ type: 'meal', action: 'missing', id: 'm1', name: '見本豆腐', listId: 'l3' }).status, 'error');
  assert.equal(gas.rows('献立')[0].missing, '見本豆腐,見本ねぎ');
});

test('決まりの候補：有効にする・候補に戻す・別の端末で選び済みなら断る', () => {
  const gas = setup();
  gas.put('献立の決まり', [{ id: 'r1', kind: '見本', content: '決まり', status: '候補', updatedAt: '' }]);
  const set = (status, w) => gas.post({ type: 'mealRule', action: 'edit', id: 'r1', status, was: w });
  assert.equal(set('', '候補').status, 'success');
  assert.equal(gas.rows('献立の決まり')[0].status, '');
  assert.equal(set('無効', '候補').status, 'error');
  assert.equal(set('候補', '').rule.status, '候補');
});

// ---- 買い物リストの店名 ----
const buyItem = name => ({ id: name, itemName: name, stock: 0, category: '', location: '', tags: 'ストック', expirationDate: '', modelNumber: '', lastUpdated: '', reorderAt: '', buyFlag: '', size: '' });
test('在庫から入れる品目：店が2つ以上のリストだけ memo に店を書く。すでにある行は書き換えない', () => {
  const stock = ['見本の米', '見本の油', '見本の酢', '見本の茶', '見本の豆'].map(buyItem);
  const gas = setup([], { stock, reminders: [{ id: 't1', listId: 'l1', title: '見本の豆', stockItemName: '見本の豆', source: '在庫', status: '', memo: '前からのメモ' }] });
  gas.put('セール品目', [
    { itemName: '見本の米', baseShop: 'みほん商店/みほんドラッグ/みほんマート' }, { itemName: '見本の油', baseShop: 'みほん商店' }, { itemName: '見本の豆', baseShop: 'みほん商店' }]);
  gas.put('レシート', [{ id: 'r1', store: 'みほん商店', purchasedAt: '2027/01/03 10:00' }, { id: 'r2', store: 'みほんマート', purchasedAt: '2027/01/05 10:00' }]);
  gas.put('レシート明細', [{ id: 'd1', receiptId: 'r1', matchedStock: '見本の酢' }, { id: 'd2', receiptId: 'r2', matchedStock: '見本の酢' }]);
  gas.run('syncStockReminders(SpreadsheetApp.getActiveSpreadsheet())');
  const memo = Object.fromEntries(gas.rows('リマインダー').map(r => [r.title, [r.listId, r.memo]]));
  assert.deepEqual(memo, {
    見本の豆: ['l1', '前からのメモ'], 見本の米: ['l1', '店：みほん商店/みほんマート'], 見本の油: ['l1', '店：みほん商店'],
    見本の酢: ['l1', '店：みほんマート'], 見本の茶: ['l4', ''],
  });
});

test('土曜の買い物の通知：店が2つ以上のリストだけ、クーポン・特売日の前に店名を付ける', () => {
  const gas = setup();
  gas.run(`globalThis.coupons = [
    { store: "みほんマート", title: "見本100円引き", validUntil: "2027-01-10" },
    { store: "みほん商店", title: "見本デー", repeat: "monthly:9" }]`);
  const lines = store => JSON.parse(gas.run(`JSON.stringify(shopCouponLines({ store: ${JSON.stringify(store)} }, coupons, "2027-01-09"))`));
  const multi = lines('みほんマート,みほん商店');
  assert.match(multi.coupons[0], /^・みほんマート：見本100円引き（/);
  assert.match(multi.days[0], /^・みほん商店：見本デー：1\/9（土）/);
  assert.match(lines('みほんマート').coupons[0], /^・見本100円引き（/);
});

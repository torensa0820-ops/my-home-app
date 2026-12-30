// 2人が同時に使ったときのテスト：在庫の編集（gas/stock.js の editItem）と、くり返しの完了（gas/reminder.js の done）
// 画面からのリクエストと同じ入口（doPost）を、メモリの中の偽のシートで動かす
process.env.TZ = 'Asia/Tokyo';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createFakeGas } from '../lib/fake-gas.mjs';

const key = 'verify-dummy-key', NOW = '2026-12-30T10:00:00+09:00';
const at = s => new Date(`${s}+09:00`);
const CHANGED = /商品のデータが変更されています。一覧を読み込み直してください。/, DONE = /すでに完了しています。読み込み直してください。/;
const LOT = ['id', 'itemName', 'stock', 'category', 'location', 'tags', 'expirationDate', 'modelNumber', 'lastUpdated', 'reorderAt', 'buyFlag', 'size'];

// ---- 在庫の編集 ----
function stockGas(rows) {
  const gas = createFakeGas({ now: NOW, key });
  gas.put('在庫', rows.map(r => ({ itemName: '見本の缶', location: '見本の棚', ...r })), LOT);
  return gas;
}
const edit = (gas, lots, o = {}) => gas.post({ type: 'stock', action: 'editItem', oldName: '見本の缶', itemName: '見本の缶', category: '', location: '見本の床下', tags: '', modelNumber: '', reorderAt: '', lots, deleteIds: [], ...o });
const lot = (id, stock, was, o = {}) => ({ id, expirationDate: '', size: '', stock, was, ...o });
const stocks = gas => gas.rows('在庫').map(r => [r.id, r.stock, r.location]);

test('在庫の編集：個数を変えていなければ、ほかの端末で変わった個数を残し、ほかの変更は保存する', () => {
  const gas = stockGas([{ id: 'a', stock: 2 }]); // 画面を開いたときは5
  assert.equal(edit(gas, [lot('a', 5, 5, { expirationDate: '2027-03-01', size: '2L' })]).status, 'success');
  assert.deepEqual(stocks(gas), [['a', 2, '見本の床下']]);
  assert.deepEqual([gas.rows('在庫')[0].expirationDate, gas.rows('在庫')[0].size], ['2027-03-01', '2L']);
});

test('在庫の編集：ほかの端末で変わったロットの個数を変えたら断り、何も書かない', () => {
  const gas = stockGas([{ id: 'a', stock: 2 }, { id: 'b', stock: 1, size: '2L' }]);
  const writes = gas.book.get('在庫').writes;
  const res = edit(gas, [lot('a', 6, 5), lot('b', 3, 1, { size: '2L' })]);
  assert.match(res.message, CHANGED);
  assert.equal(gas.book.get('在庫').writes, writes);
});

test('在庫の編集：×で消すロットの個数が変わっていたら断り、変わっていなければ消す', () => {
  const rows = [{ id: 'a', stock: 2 }, { id: 'b', stock: 1, size: '2L' }];
  const refused = stockGas(rows);
  assert.match(edit(refused, [lot('b', 1, 1, { size: '2L' })], { deleteIds: ['a'], deleteWas: { a: 5 } }).message, CHANGED);
  assert.deepEqual(stocks(refused), [['a', 2, '見本の棚'], ['b', 1, '見本の棚']]);
  const ok = stockGas(rows);
  assert.equal(edit(ok, [lot('b', 1, 1, { size: '2L' })], { deleteIds: ['a'], deleteWas: { a: 2 } }).status, 'success');
  assert.deepEqual(stocks(ok), [['b', 1, '見本の床下']]);
});

test('在庫の編集：触っていないロットだけが変わっていれば、ほかのロットの個数は変えられる', () => {
  const gas = stockGas([{ id: 'a', stock: 2 }, { id: 'b', stock: 1, size: '2L' }]);
  assert.equal(edit(gas, [lot('a', 5, 5), lot('b', 4, 1, { size: '2L' })]).status, 'success');
  assert.deepEqual(stocks(gas).map(r => r[1]), [2, 4]);
});

test('在庫の編集：変わっていなければ、個数を5から6に変えられる', () => {
  const gas = stockGas([{ id: 'a', stock: 5 }]);
  assert.equal(edit(gas, [lot('a', 6, 5)]).status, 'success');
  assert.deepEqual(stocks(gas), [['a', 6, '見本の床下']]);
});

test('在庫の編集：買い物リストに入れる印は、実際に書く個数の合計が増えたときだけ外す', () => {
  const flag = (rows, lots, o) => { const gas = stockGas(rows.map(r => ({ buyFlag: '買う', ...r }))); assert.equal(edit(gas, lots, o).status, 'success'); return gas.rows('在庫').map(r => r.buyFlag); };
  assert.deepEqual(flag([{ id: 'a', stock: 1 }], [lot('a', 5, 5)]), ['買う'], '画面の古い5は書かないので、増えていない');
  assert.deepEqual(flag([{ id: 'a', stock: 1 }], [lot('a', 2, 1)]), ['']);
  assert.deepEqual(flag([{ id: 'a', stock: 5 }], [lot('a', 1, 1), lot(undefined, 1, undefined, { size: '2L' })]), ['', ''], '新しい行の分だけ増える');
});

test('在庫の編集：was の届かない古い画面からは、今までどおり送られた個数を書く', () => {
  const gas = stockGas([{ id: 'a', stock: 2 }, { id: 'b', stock: 1, size: '2L' }]);
  assert.equal(edit(gas, [{ id: 'a', expirationDate: '', size: '', stock: 6 }], { deleteIds: ['b'] }).status, 'success');
  assert.deepEqual(stocks(gas), [['a', 6, '見本の床下']]);
});

// ---- くり返しの完了 ----
const REMINDER = ['id', 'listId', 'title', 'qty', 'memo', 'assignee', 'rule', 'cycle', 'nextDue', 'lastDone', 'notifiedFor', 'status', 'doneAt', 'doneBy', 'source', 'stockItemName', 'createdAt', 'updatedAt'];
const WEEKLY = '{"type":"weekly","interval":1,"weekdays":[3],"start":"2026-12-02"}';
function todoGas(o = {}) {
  const gas = createFakeGas({ now: NOW, key });
  gas.put('在庫', [], LOT);
  gas.put('リマインダー', [{ id: 't1', listId: 'l1', title: '見本の用事', rule: WEEKLY, nextDue: at('2026-12-30T00:00:00'), status: '', ...o }], REMINDER);
  return gas;
}
const send = (gas, action, o = {}) => gas.post({ type: 'reminder', action, id: 't1', ...o });
const due = gas => gas.rows('リマインダー')[0].nextDue;
const isDue = (gas, s) => assert.equal(due(gas).getTime(), at(s).getTime());

test('くり返しの完了：2つの端末の同じ古い画面から続けて完了にすると、2回目は断り、1回分だけ進む', () => {
  const gas = todoGas();
  assert.equal(send(gas, 'done', { lastDoneWas: '' }).status, 'success');
  isDue(gas, '2027-01-06T00:00:00');
  gas.setNow('2026-12-30T10:00:20+09:00');
  const writes = gas.book.get('リマインダー').writes;
  assert.match(send(gas, 'done', { lastDoneWas: '' }).message, DONE);
  assert.equal(gas.book.get('リマインダー').writes, writes);
  isDue(gas, '2027-01-06T00:00:00');
});

test('くり返しの完了：前にも完了したことがあるやることでも、古い画面からの2回目を断る', () => {
  const last = at('2026-12-23T09:00:00'), gas = todoGas({ lastDone: last });
  assert.equal(send(gas, 'done', { lastDoneWas: last.toISOString() }).status, 'success');
  assert.match(send(gas, 'done', { lastDoneWas: last.toISOString() }).message, DONE);
  isDue(gas, '2027-01-06T00:00:00');
});

test('くり返しの完了：lastDone の1秒未満の差は同じとみなす', () => {
  const at0 = at('2026-12-23T09:00:00');
  assert.equal(send(todoGas({ lastDone: at0 }), 'done', { lastDoneWas: new Date(at0.getTime() + 999).toISOString() }).status, 'success');
  assert.match(send(todoGas({ lastDone: at0 }), 'done', { lastDoneWas: new Date(at0.getTime() + 1000).toISOString() }).message, DONE);
});

test('くり返しの完了：完了 → 取り消す → 完了ができ、予定日より早い完了もできる', () => {
  const gas = todoGas();
  const before = { lastDone: '', nextDue: at('2026-12-30T00:00:00').toISOString(), notifiedFor: '' };
  send(gas, 'done', { lastDoneWas: '' });
  const undone = send(gas, 'undo', { prev: before }).item;
  const again = send(gas, 'done', { lastDoneWas: undone.lastDone });
  assert.equal(again.status, 'success');
  isDue(gas, '2027-01-06T00:00:00');
  gas.setNow('2026-12-31T10:00:00+09:00');
  assert.equal(send(gas, 'done', { lastDoneWas: again.item.lastDone }).status, 'success');
  isDue(gas, '2027-01-13T00:00:00');
});

test('くり返しの完了：lastDoneWas の届かない古い画面と、くり返しなしは、今までどおり', () => {
  const old = todoGas({ lastDone: at('2026-12-23T09:00:00') });
  assert.equal(send(old, 'done').status, 'success');
  isDue(old, '2027-01-06T00:00:00');
  const once = todoGas({ rule: '', nextDue: '' });
  assert.equal(send(once, 'done', { lastDoneWas: '' }).item.status, 'done');
  assert.match(send(once, 'done', { lastDoneWas: '' }).message, DONE);
});

// ウィジェットの依頼（gas/widget-queue.js）のテスト。5分ごとの checkReminders を、メモリの中の偽のシートで動かす
process.env.TZ = 'Asia/Tokyo';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createFakeGas } from '../lib/fake-gas.mjs';

const NOW = '2026-12-28T20:00:00+09:00', key = 'verify-dummy-key', QUEUE = 'ウィジェット操作';
const HEAD = ['id', 'requestedAt', 'reminderId', 'action', 'status', 'processedAt'];
const REMINDER = ['id', 'listId', 'title', 'qty', 'memo', 'assignee', 'rule', 'cycle', 'nextDue', 'lastDone', 'notifiedFor', 'status', 'doneAt', 'doneBy', 'source', 'stockItemName', 'createdAt', 'updatedAt'];
const lists = [
  { id: 'l1', name: '見本の家事', kind: '家事', store: '', askStock: false, active: true },
  { id: 'l2', name: '見本の通販', kind: '買い物', store: 'みほん通販', askStock: true, active: true },
  { id: 'l3', name: 'その他・店未定', kind: '買い物', store: '', askStock: '', active: true },
];
const iso = sec => new Date(Date.parse(NOW) - sec * 1000).toISOString();
let n = 0;
// 依頼の1行。sec：何秒前か
const req = (reminderId, action, sec, o = {}) => ({ id: `q${++n}`, requestedAt: iso(sec), reminderId, action, status: '', processedAt: '', ...o });
const todo = (o = {}) => ({ id: 't1', listId: 'l1', title: '見本の用事', status: '', ...o });
const AFTER30 = '{"type":"afterDone","days":30}';

function setup(reminders, queue, { stock = [], now = NOW } = {}) {
  const gas = createFakeGas({ now, key, sheets: { リマインダーリスト: lists }, props: { DISCORD_WEBHOOK_URL: 'https://example.invalid/', CHORE_DIGEST_DATE: '2026-12-28' } });
  gas.put('在庫', stock, ['id', 'itemName', 'stock', 'category', 'location', 'tags', 'expirationDate', 'modelNumber', 'lastUpdated', 'reorderAt', 'buyFlag', 'size']);
  gas.put('リマインダー', reminders, REMINDER);
  if (queue) {
    gas.run('setupWidgetQueue()');
    queue.forEach(q => gas.book.get(QUEUE).values.push(HEAD.map(h => q[h])));
  }
  return gas;
}
const tick = gas => gas.run('checkReminders()');
const statuses = gas => gas.rows(QUEUE).map(r => r.status);
const snapshot = (gas, name) => JSON.stringify(gas.book.get(name).values);
// 名前のシートの row 行目に書こうとしたら失敗させる。times：失敗させる回数
function failWrites(gas, name, hit, times = Infinity) {
  const sheet = gas.book.get(name), original = sheet.set;
  sheet.set = function (row, ...rest) {
    if (times > 0 && hit(row)) { times--; throw new Error('見本の失敗'); }
    return original.call(this, row, ...rest);
  };
}

test('setupWidgetQueue：列と文字列の書式を用意し、もう一度実行してもデータはそのまま', () => {
  const gas = setup([], [req('t1', 'done', 10)]);
  assert.deepEqual(gas.book.get(QUEUE).values[0], HEAD);
  assert.deepEqual(gas.book.get(QUEUE).formats, { 2: '@', 6: '@' });
  const before = snapshot(gas, QUEUE);
  gas.run('setupWidgetQueue()');
  assert.equal(snapshot(gas, QUEUE), before);
});

test('見出しの順番が違うシートには、セットアップでも処理でも書かない', () => {
  const gas = setup([todo()]);
  gas.put(QUEUE, [{ requestedAt: iso(200), id: 'q', reminderId: 't1', action: 'done', status: '', processedAt: '' }]);
  const before = snapshot(gas, QUEUE);
  assert.throws(() => gas.run('setupWidgetQueue()'), /見出し/);
  assert.throws(() => tick(gas), /見出し/);
  assert.equal(snapshot(gas, QUEUE), before);
  assert.equal(gas.rows('リマインダー')[0].status, '');
});

test('done が200秒前：アプリで押したときと同じ値で完了にし、依頼は「完了」', () => {
  const gas = setup([todo({ id: 't0' }), todo()], [req('t1', 'done', 200)]);
  tick(gas);
  const [other, row] = gas.rows('リマインダー');
  assert.equal(other.status, '');
  const app = setup([todo({ id: 't0' }), todo()]);
  assert.equal(app.post({ type: 'reminder', action: 'done', id: 't1' }).status, 'success');
  assert.deepEqual([row.status, row.doneBy], ['done', 'アプリ']);
  assert.equal(snapshot(gas, 'リマインダー'), snapshot(app, 'リマインダー'));
  assert.deepEqual([gas.rows(QUEUE)[0].status, gas.rows(QUEUE)[0].processedAt], ['完了', iso(0)]);
  assert.deepEqual(gas.lock, { held: 0, taken: 1 });
  assert.equal(gas.sent.length, 0);
});

test('done が60秒前：何も変えない（150秒ちょうどから処理する）', () => {
  const gas = setup([todo(), todo({ id: 't2' }), todo({ id: 't3' })], [req('t1', 'done', 60), req('t2', 'done', 149), req('t3', 'done', 150)]);
  tick(gas);
  assert.deepEqual(gas.rows('リマインダー').map(r => r.status), ['', '', 'done']);
  assert.deepEqual(gas.rows(QUEUE).map(r => [r.status, r.processedAt]), [['', ''], ['', ''], ['完了', iso(0)]]);
});

test('done のあとに cancel：やることは変えず、2行とも「取消」', () => {
  const gas = setup([todo()], [req('t1', 'done', 300), req('t1', 'cancel', 250)]);
  const before = snapshot(gas, 'リマインダー');
  tick(gas);
  assert.equal(snapshot(gas, 'リマインダー'), before);
  assert.deepEqual(statuses(gas), ['取消', '取消']);
});

test('いちばん後の行が新しければ、前の行が古くても触らない', () => {
  const gas = setup([todo()], [req('t1', 'done', 300), req('t1', 'cancel', 100)]);
  tick(gas);
  assert.deepEqual(statuses(gas), ['', '']);
  assert.equal(gas.rows('リマインダー')[0].status, '');
});

test('done・cancel・done：1回だけ完了になり、最後の行だけ「完了」', () => {
  const gas = setup([todo()], [req('t1', 'done', 400), req('t1', 'cancel', 350), req('t1', 'done', 200)]);
  gas.run('globalThis.count = 0; { const f = reminderMarkDone; reminderMarkDone = (...a) => { count++; return f(...a); }; }');
  tick(gas);
  assert.equal(gas.run('count'), 1);
  assert.equal(gas.rows('リマインダー')[0].status, 'done');
  assert.deepEqual(statuses(gas), ['取消', '取消', '完了']);
});

test('くり返し（完了から30日後）：nextDue を進め、もう一度処理しても進まない', () => {
  const gas = setup([todo({ rule: AFTER30, nextDue: new Date('2026-12-28T00:00:00+09:00') })], [req('t1', 'done', 200)]);
  tick(gas);
  const row = gas.rows('リマインダー')[0];
  assert.equal(row.nextDue.getTime(), Date.parse('2027-01-27T00:00:00+09:00'));
  assert.deepEqual([row.status, row.lastDone.getTime()], ['', Date.parse(NOW)]);
  const before = snapshot(gas, 'リマインダー');
  tick(gas);
  assert.equal(snapshot(gas, 'リマインダー'), before);
  assert.deepEqual(statuses(gas), ['完了']);
});

const WEEKLY = '{"type":"weekly","interval":1,"weekdays":[3],"start":"2026-12-02"}';
const at = s => new Date(`${s}+09:00`);
test('くり返し：依頼の前にアプリで完了していれば「対象外」にし、次の1回を飛ばさない', () => {
  const gas = setup([todo({ rule: WEEKLY, nextDue: at('2026-12-30T00:00:00') })], [], { now: '2026-12-30T09:50:00+09:00' });
  assert.equal(gas.post({ type: 'reminder', action: 'done', id: 't1', lastDoneWas: '' }).status, 'success');
  const q = req('t1', 'done', 0, { requestedAt: at('2026-12-30T09:55:00').toISOString() });
  gas.book.get(QUEUE).values.push(HEAD.map(h => q[h]));
  gas.setNow('2026-12-30T10:00:00+09:00');
  tick(gas);
  assert.deepEqual(statuses(gas), ['対象外']);
  assert.equal(gas.rows('リマインダー')[0].nextDue.getTime(), at('2027-01-06T00:00:00').getTime());
});

test('くり返し：次の予定が依頼した日（日本時間）の翌日以降なら対象外、その日までなら完了にする', () => {
  // 依頼は 12/29 の 0:10（UTC では 12/28）
  const requestedAt = at('2026-12-29T00:10:00').toISOString();
  const cases = [['2026-12-28T00:00:00', '完了'], ['2026-12-29T00:00:00', '完了'], ['2026-12-29T23:30:00', '完了'], ['2026-12-30T00:00:00', '対象外']];
  for (const [due, status] of cases) {
    const gas = setup([todo({ rule: DAILY, nextDue: at(due) })], [req('t1', 'done', 0, { requestedAt })], { now: '2026-12-29T00:15:00+09:00' });
    tick(gas);
    assert.deepEqual(statuses(gas), [status], due);
  }
  // くり返しなしは、期限が先でも完了にする
  const once = setup([todo({ nextDue: at('2027-01-05T00:00:00') })], [req('t1', 'done', 200)]);
  tick(once);
  assert.deepEqual(statuses(once), ['完了']);
});

const DAILY = '{"type":"daily","interval":1}';
test('完了のあとで依頼の status を書けなかったとき：次の処理で二重に完了しない', () => {
  // 毎日のくり返しは、もう一度完了にすると nextDue が次の日へ進んでしまう
  const gas = setup([todo({ rule: DAILY, nextDue: new Date('2026-12-28T00:00:00+09:00') }), todo({ id: 't2' })], [req('t1', 'done', 200), req('t2', 'done', 200)]);
  failWrites(gas, QUEUE, () => true, 2);
  assert.throws(() => tick(gas), /見本の失敗/);
  assert.deepEqual(statuses(gas), ['', '']);
  const before = snapshot(gas, 'リマインダー');
  assert.equal(gas.rows('リマインダー')[0].nextDue.getTime(), Date.parse('2026-12-29T00:00:00+09:00'));
  tick(gas);
  assert.equal(snapshot(gas, 'リマインダー'), before);
  assert.deepEqual(statuses(gas), ['対象外', '対象外']);
});

test('取りやめた依頼を、途中の失敗のあとで完了にしない', () => {
  for (const failRow of [2, 3]) {
    const gas = setup([todo()], [req('t1', 'done', 300), req('t1', 'cancel', 250)]);
    failWrites(gas, QUEUE, row => row === failRow, 1);
    assert.throws(() => tick(gas));
    tick(gas);
    assert.equal(gas.rows('リマインダー')[0].status, '', `${failRow}行目で失敗`);
    assert.deepEqual(statuses(gas), ['取消', '取消']);
  }
});

test('1件の失敗でほかの依頼を止めず、失敗した依頼は次の処理でやり直す', () => {
  const gas = setup([todo(), todo({ id: 't2' })], [req('t1', 'done', 200), req('t2', 'done', 200)]);
  failWrites(gas, 'リマインダー', row => row === 2, 1);
  assert.throws(() => tick(gas), /見本の失敗/);
  assert.deepEqual(statuses(gas), ['', '完了']);
  assert.deepEqual(gas.lock, { held: 0, taken: 1 });
  tick(gas);
  assert.deepEqual(gas.rows('リマインダー').map(r => r.status), ['done', 'done']);
  assert.deepEqual(statuses(gas), ['完了', '完了']);
});

test('ロックが取れないとき：依頼は空のまま残る', () => {
  const gas = setup([todo()], [req('t1', 'done', 200)]);
  gas.lock.held = 1;
  tick(gas);
  assert.deepEqual(statuses(gas), ['']);
  assert.equal(gas.rows('リマインダー')[0].status, '');
});

test('対象外：行がない・完了や削除の済んだ行・依頼のあとに完了・askStock・読めない値', () => {
  const later = new Date(Date.parse(NOW) - 100 * 1000), earlier = new Date(Date.parse(NOW) - 300 * 1000);
  const reminders = [
    todo({ id: 'done', status: 'done' }), todo({ id: 'dismissed', status: 'dismissed' }),
    todo({ id: 'later', rule: AFTER30, lastDone: later }), todo({ id: 'stock', listId: 'l2' }), todo({ id: 'bad' }), todo({ id: 'local' }), todo({ id: '' }),
    todo({ id: 'earlier', rule: AFTER30, lastDone: earlier }),
  ];
  const gas = setup(reminders, [
    req('none', 'done', 200), req('done', 'done', 200), req('dismissed', 'done', 200), req('later', 'done', 200), req('stock', 'done', 200),
    req('bad', '=1+1', 200), req('local', 'done', 0, { requestedAt: '2026/12/28 19:00' }), req('', 'done', 200, { id: '' }), req('__proto__', 'done', 200),
    req('earlier', 'done', 200),
  ]);
  const before = gas.rows('リマインダー').slice(0, -1);
  tick(gas);
  assert.deepEqual(gas.rows('リマインダー').slice(0, -1), before);
  assert.deepEqual(statuses(gas), [...Array(9).fill('対象外'), '完了']);
  assert.ok(gas.rows(QUEUE).every(r => r.processedAt === iso(0)));
});

test('処理の途中に行が増えても、増えた行には書かず、消さない', () => {
  const gas = setup([todo()], [req('t1', 'done', 8 * 86400, { status: '完了', processedAt: iso(8 * 86400) }), req('t1', 'done', 200)]);
  const sheet = gas.book.get('リマインダー'), original = sheet.set;
  const added = req('t1', 'cancel', 0);
  let once = true;
  sheet.set = function (...a) {
    if (once) { once = false; gas.book.get(QUEUE).values.push(HEAD.map(h => added[h])); }
    return original.apply(this, a);
  };
  tick(gas);
  assert.deepEqual(gas.rows(QUEUE).map(r => [r.action, r.status]), [['done', '完了'], ['cancel', '']]);
  assert.deepEqual(gas.rows(QUEUE)[1], added);
});

test('書く前に行がずれても同じ依頼の行に書き、なくなっていればどこにも書かない', () => {
  const run = change => {
    const gas = setup([todo()], [req('t1', 'done', 200), req('t9', 'done', 10)]);
    const sheet = gas.book.get('リマインダー'), original = sheet.set;
    let once = true;
    sheet.set = function (...a) { if (once) { once = false; change(gas.book.get(QUEUE).values); } return original.apply(this, a); };
    tick(gas);
    return gas.rows(QUEUE).map(r => [r.reminderId, r.status]);
  };
  assert.deepEqual(run(v => v.splice(1, 0, HEAD.map(h => req('t8', 'done', 5)[h]))), [['t8', ''], ['t1', '完了'], ['t9', '']]);
  assert.deepEqual(run(v => v.splice(1, 1)), [['t9', '']]);
});

test('処理してから7日たった行だけを消す（未処理の行と、processedAt が読めない行は残す）', () => {
  const day = 86400, old = (id, sec, status = '完了') => req(id, 'done', 30 * day, { status, processedAt: sec === null ? '' : iso(sec) });
  const gas = setup([], [old('a', 7 * day), old('b', 7 * day - 1), old('c', 20 * day, '取消'), old('d', 20 * day, '対象外'), old('e', null), req('f', 'done', 60)]);
  tick(gas);
  assert.deepEqual(gas.rows(QUEUE).map(r => r.reminderId), ['b', 'e', 'f']);
});

// 時刻の通知が1件と、在庫から作る品目が1件ある状態
const others = queue => {
  const buy = { id: 's1', itemName: '見本の塩', stock: 0, tags: 'ストック' };
  return setup([todo({ id: 'due', nextDue: new Date('2026-12-28T19:30:00+09:00') }), todo()], queue, { stock: [buy] });
};
const othersOk = gas => {
  assert.ok(gas.rows('リマインダー').some(r => r.title === '見本の塩' && r.source === '在庫'), '在庫から品目ができる');
  assert.equal(gas.sent.length, 1);
  assert.match(gas.sent[0].content, /見本の用事/);
};
test('シートがないとき：在庫とのつながりと通知は今までどおり動き、シートは作られない', () => {
  const gas = others(null);
  tick(gas);
  othersOk(gas);
  gas.post({ type: 'get', action: 'getAll' });
  gas.post({ type: 'reminder', action: 'done', id: 't1' });
  gas.run('doGet()');
  assert.equal(gas.book.has(QUEUE), false);
});

test('依頼の処理が失敗しても、在庫とのつながりと通知は行う', () => {
  const gas = others([req('t1', 'done', 200)]);
  gas.book.get(QUEUE).getDataRange = () => { throw new Error('見本の失敗'); };
  assert.throws(() => tick(gas), /見本の失敗/);
  othersOk(gas);
  assert.equal(gas.lock.held, 0);
});

test('完了にしたものは、同じ回の期限の通知に出さない', () => {
  const gas = others([req('due', 'done', 200)]);
  tick(gas);
  assert.equal(gas.sent.length, 0);
});

test('debugWidgetQueuePreview：どう扱うかをログに出し、シートに書かず送らない', () => {
  const gas = setup([todo(), todo({ id: 't2' })], [req('t1', 'done', 400), req('t1', 'done', 200), req('t2', 'done', 60), req('none', 'done', 200)]);
  const writes = () => [...gas.book.values()].map(s => s.writes).join();
  const before = writes();
  gas.logs.length = 0;
  gas.run('debugWidgetQueuePreview()');
  assert.equal(writes(), before);
  assert.equal(gas.sent.length, 0);
  const log = gas.logs.join('\n');
  assert.match(log, /3行目 done（200秒前）「見本の用事」 → 完了（.*前の2行目 → 取消/);
  assert.match(log, /4行目 .*今回は触らない/);
  assert.match(log, /5行目 .*対象外/);
  const none = setup([]);
  none.run('debugWidgetQueuePreview()');
  assert.equal(none.book.has(QUEUE), false);
});

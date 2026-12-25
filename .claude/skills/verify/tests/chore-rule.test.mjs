// 日付計算（gas/chore-rule.js）のテスト。日時は日本時間で、'2027-01-09' か '2027-01-09 20:00' と書く
process.env.TZ = 'Asia/Tokyo';
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadGas } from '../lib/load-gas.mjs';

loadGas('chore-rule.js');
const { choreNext, choreFirst, choreNextAfterDone, choreDueAfterEdit, choreRuleKey, choreLabel, choreValidate, choreParseRule } = globalThis;

const at = s => {
  const [, y, mo, d, h = 0, mi = 0] = s.match(/^(\d+)-(\d+)-(\d+)(?: (\d+):(\d+))?$/).map(v => v === undefined ? undefined : Number(v));
  return new Date(y, mo - 1, d, h, mi);
};
const pad = n => String(n).padStart(2, '0');
const show = d => d && `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
const full = s => s && (s.includes(' ') ? s : s + ' 00:00');
const same = (actual, expected) => assert.equal(show(actual), full(expected));

test('日本時間で動いている', () => {
  assert.equal(at('2027-01-01').toISOString(), '2026-12-31T15:00:00.000Z');
});

// [説明, ルール, この日時より後, 次の予定]
const monthly = dates => ({ type: 'monthlyDay', dates });
const nth = (weeks, weekdays) => ({ type: 'monthlyWeekday', weeks, weekdays });
const NEXT = [
  // 毎月その日
  ['毎月31日：2月は末日', monthly([31]), '2027-01-31', '2027-02-28'],
  ['毎月31日：うるう年の2月は29日', monthly([31]), '2028-01-31', '2028-02-29'],
  ['毎月31日：2月の次は3/31に戻る', monthly([31]), '2027-02-28', '2027-03-31'],
  ['毎月31日：30日までの月は30日', monthly([31]), '2027-03-31', '2027-04-30'],
  ['毎月29日：平年の2月は28日', monthly([29]), '2027-01-29', '2027-02-28'],
  ['毎月29日：うるう年の2月は29日', monthly([29]), '2028-01-29', '2028-02-29'],
  ['毎月30・31日：2月は末日の1回だけ', monthly([30, 31]), '2027-02-28', '2027-03-30'],
  ['毎月末日：うるう年', monthly([-1]), '2028-02-01', '2028-02-29'],
  ['毎月末日：平年', monthly([-1]), '2027-01-31', '2027-02-28'],
  ['毎月末日：年またぎ', monthly([-1]), '2026-12-31', '2027-01-31'],
  ['毎月1日：年またぎ', monthly([1]), '2026-12-01', '2027-01-01'],
  ['毎月9・19・29日・末日', monthly([9, 19, 29, -1]), '2027-01-29', '2027-01-31'],
  ['以前の形 { day: 9 }', { type: 'monthlyDay', day: 9 }, '2027-01-09', '2027-02-09'],
  // 毎月第N曜日
  ['毎月第2・第4土曜：第2の次は第4', nth([2, 4], [6]), '2027-01-09', '2027-01-23'],
  ['毎月第2・第4土曜：第4の次は翌月の第2', nth([2, 4], [6]), '2027-01-23', '2027-02-13'],
  ['毎月最終金曜', nth([-1], [5]), '2027-01-01', '2027-01-29'],
  ['毎月最終金曜：翌月', nth([-1], [5]), '2027-01-29', '2027-02-26'],
  ['第4と最終は、5週ある月では別の日', nth([4, -1], [6]), '2027-01-23', '2027-01-30'],
  ['第1月曜：月の初日が月曜', nth([1], [1]), '2027-01-31', '2027-02-01'],
  ['第1金曜：年またぎ', nth([1], [5]), '2026-12-04', '2027-01-01'],
  ['以前の形 { week, weekday }', { type: 'monthlyWeekday', week: 2, weekday: 6 }, '2027-01-01', '2027-01-09'],
  // 毎週・N週ごと（週は月曜始まり）
  ['隔週土曜', { type: 'weekly', interval: 2, weekdays: [6], start: '2027-01-02' }, '2027-01-02', '2027-01-16'],
  ['隔週の月・日曜：日曜は月曜と同じ週', { type: 'weekly', interval: 2, weekdays: [1, 0], start: '2027-01-04' }, '2027-01-04', '2027-01-10'],
  ['隔週の月・日曜：日曜の次は1週空ける', { type: 'weekly', interval: 2, weekdays: [1, 0], start: '2027-01-04' }, '2027-01-10', '2027-01-18'],
  ['毎週日曜：年またぎ', { type: 'weekly', interval: 1, weekdays: [0] }, '2026-12-27', '2027-01-03'],
  // N日ごと
  ['3日ごと：年またぎ', { type: 'daily', interval: 3, start: '2026-12-30' }, '2026-12-30', '2027-01-02'],
  ['2日ごと：うるう日をまたぐ', { type: 'daily', interval: 2, start: '2028-02-28' }, '2028-02-28', '2028-03-01'],
  ['開始日より前なら開始日', { type: 'daily', interval: 1, start: '2027-03-01' }, '2027-01-01', '2027-03-01'],
  // 時刻あり
  ['毎日20:00：その時刻の前なら当日', { type: 'daily', interval: 1, time: '20:00' }, '2027-01-05 19:59', '2027-01-05 20:00'],
  ['毎日20:00：ちょうどなら翌日', { type: 'daily', interval: 1, time: '20:00' }, '2027-01-05 20:00', '2027-01-06 20:00'],
  ['毎日0:05：年またぎ', { type: 'daily', interval: 1, time: '00:05' }, '2026-12-31 23:59', '2027-01-01 00:05'],
  ['毎月末日23:30：時刻を過ぎたら翌月', { ...monthly([-1]), time: '23:30' }, '2028-02-29 23:31', '2028-03-31 23:30'],
];
for (const [name, rule, after, expected] of NEXT) {
  test(`次の予定：${name}`, () => {
    assert.equal(choreValidate(rule), '');
    same(choreNext(rule, at(after), null), expected);
  });
}
test('次の予定：該当する日がなければ null', () => {
  assert.equal(choreNext({ type: 'daily', interval: 1, start: '2037-01-01' }, at('2027-01-01'), null), null);
});

// [説明, ルール, 完了した日時, 今回の予定, 次の予定]
const after30 = { type: 'afterDone', days: 30, start: '2026-12-01' };
const DONE = [
  ['完了から30日後', after30, '2027-01-10', '2027-01-05', '2027-02-09'],
  ['完了から30日後：完了した時刻は見ない', after30, '2027-01-10 23:59', '2027-01-05', '2027-02-09'],
  ['完了から30日後：早く終えても完了した日から', after30, '2027-01-10', '2027-01-20', '2027-02-09'],
  ['完了から30日後：うるう年の2月', after30, '2028-02-01', '2028-02-01', '2028-03-02'],
  ['完了から30日後：年またぎ・時刻あり', { ...after30, time: '09:00' }, '2026-12-15 21:00', '2026-12-15 09:00', '2027-01-14 09:00'],
  ['毎日20:00を早く終えた', { type: 'daily', interval: 1, time: '20:00' }, '2027-01-05 18:00', '2027-01-05 20:00', '2027-01-06 20:00'],
  ['毎日20:00を過ぎて終えた', { type: 'daily', interval: 1, time: '20:00' }, '2027-01-05 21:00', '2027-01-05 20:00', '2027-01-06 20:00'],
  ['毎日20:00を翌日の昼に終えた：その日の回は残る', { type: 'daily', interval: 1, time: '20:00' }, '2027-01-06 12:00', '2027-01-05 20:00', '2027-01-06 20:00'],
  ['毎週土曜を遅れて終えた', { type: 'weekly', interval: 1, weekdays: [6] }, '2027-01-12', '2027-01-02', '2027-01-16'],
  ['毎週土曜を前の日に終えた', { type: 'weekly', interval: 1, weekdays: [6] }, '2027-01-08 10:00', '2027-01-09', '2027-01-16'],
  ['毎週土曜をその日に終えた', { type: 'weekly', interval: 1, weekdays: [6] }, '2027-01-09 10:00', '2027-01-09', '2027-01-16'],
  ['毎月31日を2月の末日に終えた', monthly([31]), '2027-02-28 10:00', '2027-02-28', '2027-03-31'],
];
for (const [name, rule, now, due, expected] of DONE) {
  test(`完了の次：${name}`, () => same(choreNextAfterDone(rule, at(now), at(due)), expected));
}

test('最初の予定：時刻なしは今日も対象、時刻ありは過ぎていれば次の回', () => {
  const daily = { type: 'daily', interval: 1 };
  same(choreFirst(daily, at('2027-01-05 18:00')), '2027-01-05');
  same(choreFirst({ ...daily, time: '20:00' }, at('2027-01-05 18:00')), '2027-01-05 20:00');
  same(choreFirst({ ...daily, time: '09:00' }, at('2027-01-05 18:00')), '2027-01-06 09:00');
  same(choreFirst({ type: 'afterDone', days: 30, start: '2027-01-20' }, at('2027-01-05')), '2027-01-20');
});

test('編集した後の予定：周期が同じなら変えず、変わったら計算し直す', () => {
  const due = at('2027-01-09'), now = at('2027-01-05 12:00');
  same(choreDueAfterEdit('{"type":"monthlyDay","day":9}', monthly([9]), due, null, now), '2027-01-09');
  same(choreDueAfterEdit(monthly([9]), monthly([20]), due, null, now), '2027-01-20');
  same(choreDueAfterEdit(monthly([9]), after30, due, at('2027-01-03'), now), '2027-02-02');
});

test('choreRuleKey：以前の形と今の形・並び順の違いは同じ、中身の違いは別', () => {
  assert.equal(choreRuleKey({ type: 'monthlyDay', day: 9 }), choreRuleKey(monthly([9])));
  assert.equal(choreRuleKey({ type: 'monthlyWeekday', week: 2, weekday: 6 }), choreRuleKey(nth([2], [6])));
  assert.equal(choreRuleKey(monthly([-1, 19, 9])), choreRuleKey(monthly([9, 19, -1])));
  assert.notEqual(choreRuleKey(monthly([9])), choreRuleKey(monthly([10])));
  assert.notEqual(choreRuleKey(monthly([9])), choreRuleKey({ ...monthly([9]), time: '09:00' }));
});

const LABELS = [
  [monthly([9, 19, 29, -1]), '毎月9・19・29日・末日'],
  [monthly([-1]), '毎月末日'],
  [nth([2, 4], [6]), '毎月第2・第4土曜'],
  [nth([1, -1], [4, 1]), '毎月第1・最終 月・木曜'],
  [{ type: 'weekly', interval: 1, weekdays: [0, 6, 1] }, '毎週 月・土・日曜'],
  [{ type: 'weekly', interval: 2, weekdays: [6] }, '隔週 土曜'],
  [{ type: 'daily', interval: 1, time: '20:00' }, '毎日 20:00'],
  [{ type: 'daily', interval: 3 }, '3日ごと'],
  [after30, '完了から30日後'],
];
for (const [rule, expected] of LABELS) {
  test(`choreLabel：${expected}`, () => assert.equal(choreLabel(rule), expected));
}

test('choreValidate：不正なルールは理由を返す', () => {
  for (const rule of [null, { type: 'daily', interval: 0 }, { type: 'weekly', interval: 1, weekdays: [] }, monthly([]), monthly([32]), monthly([0]),
    nth([5], [1]), nth([1], [7]), { type: 'afterDone', days: 1.5 }, { type: 'daily', interval: 1, time: '24:00' }, { type: 'yearly' }]) {
    assert.notEqual(choreValidate(rule), '', JSON.stringify(rule));
  }
});

test('choreParseRule：JSON の文字列を読み、壊れていれば null', () => {
  assert.deepEqual(choreParseRule('{"type":"daily","interval":1}'), { type: 'daily', interval: 1 });
  assert.equal(choreParseRule('{type'), null);
  assert.equal(choreParseRule(''), null);
});

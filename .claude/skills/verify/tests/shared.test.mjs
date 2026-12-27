// 画面と GAS の共通の判定（gas/shared.js）のテスト。正しい結果は README とファイルのコメントに書いてある決まり
process.env.TZ = 'Asia/Tokyo';
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadGas } from '../lib/load-gas.mjs';

loadGas('shared.js');
const { normText, splitTags, parseReorderAt, stockBuyReason, storeKey, storeAliases, storeNames, storePrefix, parseRepeat, repeatMatches, repeatLabel } = globalThis;

test('normText：英数字は半角、カタカナは全角、前後の空白を除く', () => {
  assert.equal(normText('　ＡＢＣ１２３　'), 'ABC123');
  assert.equal(normText('ﾃｨｯｼｭ'), 'ティッシュ');
  assert.equal(normText(null), '');
  assert.equal(normText(0), '0');
});

test('splitTags：「,」「，」「、」で分け、空を除く', () => {
  assert.deepEqual(splitTags('ストック, 冷蔵，朝食、、'), ['ストック', '冷蔵', '朝食']);
  assert.deepEqual(splitTags(''), []);
});

test('parseReorderAt：0以上の整数だけを目安にする', () => {
  for (const [v, expected] of [[0, 0], ['2', 2], ['３', 3], ['', ''], [undefined, ''], ['少し', ''], ['1.5', ''], [-1, '']]) {
    assert.equal(parseReorderAt(v), expected, String(v));
  }
});

const item = o => ({ total: 1, reorderAt: '', buyFlag: false, stockTag: false, model: false, ...o });
const BUY = [
  ['合計が目安と同じ', { total: 2, reorderAt: 2 }, true],
  ['合計が目安より多い', { total: 3, reorderAt: 2 }, false],
  ['目安0で切らした', { total: 0, reorderAt: 0 }, true],
  ['目安0で1個ある', { total: 1, reorderAt: 0 }, false],
  ['目安があれば印は見ない', { total: 3, reorderAt: 2, buyFlag: true }, false],
  ['印がある', { buyFlag: true }, true],
  ['印も目安もない', {}, false],
  ['タグ「ストック」で0個', { total: 0, stockTag: true }, true],
  ['タグ「ストック」で1個', { total: 1, stockTag: true }, false],
  ['タグなしで0個', { total: 0 }, false],
  ['型番のある商品は対象外', { total: 0, reorderAt: 1, buyFlag: true, stockTag: true, model: true }, false],
];
for (const [name, g, expected] of BUY) {
  test(`買う物の判定：${name}`, () => assert.equal(stockBuyReason(item(g)) !== '', expected));
}

test('店名：全角・大文字・空白・「・」の違いを無視し、別名を読む', () => {
  assert.equal(storeKey('Ｓａｍｐｌｅ・ マート'), storeKey('sampleマート'));
  assert.deepEqual(storeAliases('DAISO,ダイソー'), ['daiso', 'ダイソー']);
  assert.deepEqual(storeAliases(''), []);
});

test('店名：2つ以上の店があるリストだけ、店名を付ける', () => {
  assert.deepEqual(storeNames('みほんマート, みほん商店，ミホンマート,みほん・マート'), ['みほんマート', 'みほん商店', 'ミホンマート']);
  assert.equal(storePrefix('みほんマート,みほん商店', 'みほん マート'), 'みほんマート：');
  assert.equal(storePrefix('みほんマート,みほん商店', 'みほんドラッグ'), '');
  assert.equal(storePrefix('みほんマート', 'みほんマート'), '');
  assert.equal(storePrefix('みほんマート,みほん・マート', 'みほんマート'), '');
  assert.equal(storePrefix('', 'みほんマート'), '');
});

test('parseRepeat：毎月・毎週を読み、重複を除いて並べる（末日は最後）', () => {
  assert.deepEqual(parseRepeat('monthly:29,9,-1,19,9'), { type: 'monthly', values: [9, 19, 29, -1] });
  assert.deepEqual(parseRepeat(' Weekly: 6, 0 '), { type: 'weekly', values: [0, 6] });
  for (const v of ['', null, 'monthly:', 'monthly:0', 'monthly:32', 'monthly:-2', 'weekly:7', 'weekly:-1', 'daily:1', 'monthly:1-2']) {
    assert.equal(parseRepeat(v), null, String(v));
  }
});

const REPEAT = [
  ['monthly:9,19,29', '2027-01-19', true],
  ['monthly:9,19,29', '2027-01-20', false],
  ['monthly:31', '2027-02-28', false], // その月にない日は飛ばす（やることの「毎月31日」とは違う）
  ['monthly:29', '2028-02-29', true],
  ['monthly:-1', '2027-02-28', true],
  ['monthly:-1', '2028-02-28', false],
  ['monthly:-1', '2028-02-29', true],
  ['monthly:-1', '2026-12-31', true],
  ['weekly:0,6', '2027-01-02', true],
  ['weekly:0,6', '2027-01-03', true],
  ['weekly:0,6', '2027-01-04', false],
];
for (const [repeat, ymd, expected] of REPEAT) {
  test(`クーポンのくり返し：${repeat} は ${ymd} に${expected ? '当たる' : '当たらない'}`, () => {
    assert.equal(repeatMatches(parseRepeat(repeat), ymd), expected);
  });
}

test('repeatLabel', () => {
  assert.equal(repeatLabel(parseRepeat('monthly:9,19,29')), '毎月9・19・29日');
  assert.equal(repeatLabel(parseRepeat('monthly:15,-1')), '毎月15日・末日');
  assert.equal(repeatLabel(parseRepeat('monthly:-1')), '毎月末日');
  assert.equal(repeatLabel(parseRepeat('weekly:0,6')), '毎週日・土曜');
});

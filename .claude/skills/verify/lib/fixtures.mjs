// 画面の確認に使う偽のデータ。公開リポジトリなので、品名・店名・予定はすべて架空のもの（実際の在庫や予定を写さない）
// 形は GAS の READ_ACTIONS（gas/main.js）の返り値に合わせる。GAS の返す形を変えたら、ここも直す

// 確認中の「今」。結果が日によって変わらないように固定する（2027年1月は6週にかかる月で、9日は第2土曜）
export const NOW = '2027-01-09T10:00:00+09:00';
export const DUMMY_KEY = 'verify-dummy-key'; // 偽の合言葉（本物ではない）

const jst = s => new Date(`${s}${s.includes('T') ? '' : 'T00:00'}:00+09:00`).toISOString();

const lot = (id, itemName, stock, o = {}) => ({
  id, itemName, stock, category: '', location: '', tags: '', expirationDate: '', modelNumber: '',
  lastUpdated: jst('2027-01-05'), reorderAt: '', buyFlag: '', size: '', ...o,
});
const stock = [
  lot('s1', '見本クラッカー', 3, { category: '食品', location: '戸棚', tags: 'おやつ,ストック', expirationDate: '2027-01-11', reorderAt: 1 }),
  lot('s2', '見本の水', 6, { category: '食品', location: '床下', tags: '飲み物', expirationDate: '2027-12-05', size: '2L' }),
  lot('s3', '見本の水', 2, { category: '食品', location: '床下', tags: '飲み物', expirationDate: '2027-06-30' }),
  lot('s4', '見本スポンジ', 1, { category: '日用品', location: '台所', reorderAt: 2 }),
  lot('s5', '長い名前の確認に使う見本の詰め替え用ハンドソープ（大容量・無香料タイプ）', 1, { category: '日用品', location: '洗面所の下の引き出し', tags: 'ストック,詰め替え' }),
  lot('s6', '見本ランプ', 1, { category: '家具・家電', location: '居間', modelNumber: 'MIHON-100' }),
  lot('s7', '見本の電池', 0),
];

const coupon = (id, store, title, o = {}) => ({ id, store, title, detail: '', validFrom: '', validUntil: '', repeat: '', status: '', fileId: '', notifiedOn: '', ...o });
const coupons = [
  coupon('c1', 'みほんマート', '見本100円引き', { detail: '1000円以上の買い物で1回だけ使える', validUntil: '2027-01-10' }),
  coupon('c2', 'みほんドラッグ', '見本ポイントデー', { repeat: 'monthly:9,19,29' }),
  coupon('c3', 'みほん書店', '見本しおりプレゼント', { validFrom: '2027-01-20', validUntil: '2027-01-31' }),
  coupon('c4', 'みほんマート', '候補の見本クーポン', { status: '候補' }),
];

const list = (id, name, kind, categoryId, sortOrder, o = {}) => ({ id, name, kind, categoryId, sortOrder, store: '', color: '', askStock: false, active: true, ...o });
const todo = (id, listId, title, o = {}) => ({
  id, listId, title, qty: '', memo: '', assignee: '', rule: '', cycle: '', nextDue: '', lastDone: '', stockItemName: '',
  status: '', doneAt: '', doneBy: '', createdAt: jst('2027-01-01'), ...o,
});
const rule = o => JSON.stringify(o);
const reminders = {
  categories: [{ id: 'k1', name: '家のこと', type: '家事', sortOrder: 1 }, { id: 'k2', name: '買う物', type: '買い物', sortOrder: 2 }],
  lists: [
    list('l1', '見本の家事', '家事', 'k1', 1, { color: '#9DCBA4' }),
    list('l2', '見本の用事', '家事', 'k1', 2),
    list('l3', '見本の買い物', '買い物', 'k2', 1, { store: 'みほんマート' }),
  ],
  items: [
    todo('t1', 'l1', '見本の床そうじ', { rule: rule({ type: 'weekly', interval: 1, weekdays: [6] }), cycle: '毎週 土曜', nextDue: jst('2027-01-09') }),
    todo('t2', 'l1', '見本のフィルター交換', { rule: rule({ type: 'afterDone', days: 30, start: '2027-01-06' }), cycle: '完了から30日後', nextDue: jst('2027-01-06') }),
    todo('t3', 'l1', '見本のごみ出し', { rule: rule({ type: 'monthlyWeekday', weeks: [2, 4], weekdays: [3], time: '08:00' }), cycle: '毎月第2・第4水曜 08:00', nextDue: jst('2027-01-13T08:00') }),
    todo('t4', 'l1', '2行に折り返すかを確かめるための、とても長い名前を付けた見本のやること', { memo: '見本のメモ。長いメモも2行までで省略されるかを、この文で確かめる。ここから先は省略されてもよい部分です。' }),
    todo('t5', 'l2', '見本の書類を出す', { nextDue: jst('2027-01-15') }),
    todo('t6', 'l3', '見本スポンジ', { qty: '2', stockItemName: '見本スポンジ' }),
  ],
  sale: { items: {}, verdicts: {} },
};

const calendarLabels = [
  { id: 'b1', name: '見本ラベルA', colorId: '7', owner: '', sortOrder: 1, active: true },
  { id: 'b2', name: '見本ラベルB', colorId: '5', owner: '', sortOrder: 2, active: true },
];
const event = (id, title, start, end, o = {}) => ({
  id, title, start, end, allDay: start.length === 10, seriesId: '', colorId: '', labelId: '', labelName: '', author: '', location: '', memo: '', recurrence: 'なし', ...o,
});
const events = [
  event('e1', '見本の旅行', '2027-01-05', '2027-01-07', { colorId: '7', labelId: 'b1', labelName: '見本ラベルA' }),
  event('e2', '見本会', '2027-01-09T13:00', '2027-01-09T15:00', { colorId: '5', labelId: 'b2', labelName: '見本ラベルB' }),
  event('e3', '見本記念日', '2027-01-09', '2027-01-09', { colorId: '5', labelId: 'b2', labelName: '見本ラベルB' }),
  event('e4', '名前が長くて週の一覧で折り返す見本の打ち合わせの予定', '2027-01-08T18:30', '2027-01-08T20:00'),
  event('e5', '月末の見本', '2027-01-31', '2027-01-31'),
];
const holidays = [{ date: '2027-01-01', name: '元日', holiday: true }, { date: '2027-01-11', name: '成人の日', holiday: true }];

// 取得（type:'get'）への偽の返事。知らない action なら undefined
export function fakeRead(p) {
  const inRange = (from, to) => from.slice(0, 10) <= p.to && to.slice(0, 10) >= p.from;
  switch (p.action) {
    case 'getAll': return { stock, reminders, coupons, calendarLabels, stockImports: {
      pending: [{ id: 'i1', itemName: '見本のお茶', qty: 1, kind: '確認', status: '', createdAt: '2027/01/08 02:51', receiptFiles: [] }], auto: [], autoDays: 3 } };
    case 'getStock': return stock;
    case 'getReminders': return reminders;
    case 'getCoupons': return coupons;
    case 'getStockImports': return { pending: [], auto: [], autoDays: 3 };
    case 'getCalendar': return { events: events.filter(e => inRange(e.start, e.end)), holidays: holidays.filter(h => inRange(h.date, h.date)) };
  }
}

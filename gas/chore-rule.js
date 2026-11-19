// =========================================================
// 家事の周期ルール（GAS と画面の両方から読み込む共通ファイル）
// GAS の API は使わず、素の JavaScript だけで書く
// 日付はすべて実行環境の時刻（GAS は appsscript.json の Asia/Tokyo、画面は iPhone の時刻）で扱う
//
// rule = { type, time?: "HH:mm", start?: "yyyy-MM-dd", ...種類ごとの項目 }
//   daily          { interval }                  N日ごと（1なら毎日）
//   weekly         { interval, weekdays:[0-6] }  N週ごとの指定の曜日（0=日曜。週は月曜始まり）
//   monthlyDay     { dates:[1-31,-1] }           毎月その日（複数可。-1 は末日。31日などがない月は末日）
//   monthlyWeekday { weeks:[1-4,-1], weekdays:[0-6] }
//                                                毎月 第N週 × 曜日 のすべての組み合わせ（week が -1 なら最終。例：第2・第4土曜）
//   afterDone      { days }                      完了した日から N 日後（初回は開始日）
// 以前の形（monthlyDay の { day }、monthlyWeekday の { week, weekday }）も読める（choreMonthDates・choreMonthWeeks）
// time がないルールは「その日」の予定として、予定日時をその日の 0:00 にする
// start は daily・weekly の数え始めの日と、afterDone の初回の日。それより前の日は予定にしない
// =========================================================

var CHORE_WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土'];

// シートの文字列（JSON）をルールにする。不正なら null
function choreParseRule(s) {
  if (!s) return null;
  if (typeof s === 'object') return s;
  try { return JSON.parse(s); } catch (e) { return null; }
}

function choreDayStart(d) { return new Date(d.getFullYear(), d.getMonth(), d.getDate()); }
function choreParseDate(str) {
  var m = String(str || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
}
function choreDiffDays(a, b) { return Math.round((choreDayStart(a) - choreDayStart(b)) / 86400000); }
function choreLastDay(d) { return new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate(); }
function choreMonday(d) {
  var m = choreDayStart(d);
  m.setDate(m.getDate() - (m.getDay() + 6) % 7);
  return m;
}
// その日の予定日時（時刻なしなら 0:00）
function choreAt(day, time) {
  var d = choreDayStart(day);
  if (time) {
    var hm = time.split(':');
    d.setHours(Number(hm[0]), Number(hm[1]), 0, 0);
  }
  return d;
}

// 配列（以前の形の1つの値も）を数の配列にする
function choreNums(list, single) {
  var a = Array.isArray(list) ? list : (single === undefined || single === null || single === '' ? [] : [single]);
  return a.map(Number);
}
// monthlyDay の日にち（以前の形 { day } も読む）
function choreMonthDates(rule) { return choreNums(rule.dates, rule.day); }
// monthlyWeekday の第何週と曜日（以前の形 { week, weekday } も読む）
function choreMonthWeeks(rule) {
  return { weeks: choreNums(rule.weeks, rule.week), weekdays: choreNums(rule.weekdays, rule.weekday) };
}
// 重複を除いて並べる。-1（末日・最終）は最後。order があればその並べ替えの値で
function choreSortUnique(list, order) {
  var key = function (v) { return v === -1 ? 99 : (order ? order(v) : v); };
  return list.filter(function (v, i) { return list.indexOf(v) === i; }).sort(function (a, b) { return key(a) - key(b); });
}
function choreWeekdayOrder(w) { return (w + 6) % 7; } // 月曜始まり

// その日がルールの該当日か
function choreMatches(rule, d) {
  var start = choreParseDate(rule.start);
  if (start && d < start) return false;
  var n = Math.max(1, Number(rule.interval) || 1);
  switch (rule.type) {
    case 'daily':
      return choreDiffDays(d, start || d) % n === 0;
    case 'weekly':
      if ((rule.weekdays || []).indexOf(d.getDay()) === -1) return false;
      return Math.round(choreDiffDays(choreMonday(d), choreMonday(start || d)) / 7) % n === 0;
    case 'monthlyDay': {
      var last = choreLastDay(d);
      return choreMonthDates(rule).some(function (day) { return d.getDate() === (day === -1 ? last : Math.min(day, last)); });
    }
    case 'monthlyWeekday': {
      var mw = choreMonthWeeks(rule);
      if (mw.weekdays.indexOf(d.getDay()) === -1) return false;
      var isLast = d.getDate() + 7 > choreLastDay(d);
      var nth = Math.ceil(d.getDate() / 7);
      return mw.weeks.some(function (w) { return w === -1 ? isLast : nth === w; });
    }
  }
  return false;
}

// after より後で最初の予定日時。afterDone は lastDone（完了日時）から計算する
function choreNext(rule, after, lastDone) {
  if (rule.type === 'afterDone') {
    var base = lastDone ? choreDayStart(lastDone) : (choreParseDate(rule.start) || choreDayStart(after));
    if (lastDone) base.setDate(base.getDate() + Math.max(1, Number(rule.days) || 1));
    return choreAt(base, rule.time);
  }
  var d = choreDayStart(after);
  for (var i = 0; i < 800; i++) {
    if (choreMatches(rule, d)) {
      var t = choreAt(d, rule.time);
      if (t > after) return t;
    }
    d.setDate(d.getDate() + 1);
  }
  return null;
}

// 登録したときの最初の予定日時。時刻なしのルールは今日も対象にする
function choreFirst(rule, now) {
  var after = rule.time ? now : new Date(choreDayStart(now).getTime() - 1);
  return choreNext(rule, after, null);
}

// 完了したときの次の予定日時
// 予定より早く終えたら今回の予定の次の回へ、遅れて終えたら今より後の次の回へ進める
function choreNextAfterDone(rule, now, due) {
  if (rule.type === 'afterDone') return choreNext(rule, now, now);
  return choreNext(rule, due && due > now ? due : now, null);
}

// ルールの比較用の文字列（項目の順番や不要な項目の違いを無視する）
function choreRuleKey(rule) {
  if (!rule) return '';
  var keys = { daily: ['interval', 'start'], weekly: ['interval', 'weekdays', 'start'], afterDone: ['days', 'start'] }[rule.type] || [];
  var obj = { type: rule.type, time: rule.time || '' };
  keys.forEach(function (k) {
    var v = rule[k];
    obj[k] = Array.isArray(v) ? v.map(Number).sort() : (k === 'start' ? String(v || '') : Number(v));
  });
  // 毎月は以前の形と今の形を同じに扱う（{ day: 9 } と { dates: [9] } は同じルール）
  if (rule.type === 'monthlyDay') obj.dates = choreSortUnique(choreMonthDates(rule));
  if (rule.type === 'monthlyWeekday') {
    var mw = choreMonthWeeks(rule);
    obj.weeks = choreSortUnique(mw.weeks);
    obj.weekdays = choreSortUnique(mw.weekdays);
  }
  return JSON.stringify(obj);
}

// 家事を編集したときの次の予定日時
// 周期が変わっていなければ今の予定のまま。変わったら新しい周期で計算し直す
// （afterDone は最後に完了した日から数える。未完了なら初回の日）
function choreDueAfterEdit(oldRule, newRule, oldDue, lastDone, now) {
  if (oldDue && choreRuleKey(choreParseRule(oldRule)) === choreRuleKey(newRule)) return oldDue;
  if (newRule.type === 'afterDone' && lastDone) return choreNext(newRule, now, lastDone);
  return choreFirst(newRule, now);
}

// ルールの説明文（例：毎月第2月曜 9:00）
function choreLabel(rule) {
  if (!rule) return '';
  var n = Math.max(1, Number(rule.interval) || 1);
  var text = '';
  switch (rule.type) {
    case 'daily':
      text = n === 1 ? '毎日' : n + '日ごと';
      break;
    case 'weekly': {
      // 月曜始まりの順に並べる
      var days = (rule.weekdays || []).slice().sort(function (a, b) { return (a + 6) % 7 - (b + 6) % 7; })
        .map(function (w) { return CHORE_WEEKDAYS[w]; }).join('・');
      text = (n === 1 ? '毎週' : n === 2 ? '隔週' : n + '週ごと') + ' ' + days + '曜';
      break;
    }
    case 'monthlyDay': {
      // 例：毎月9・19・29日・末日 / 毎月末日
      var dates = choreSortUnique(choreMonthDates(rule));
      var nums = dates.filter(function (v) { return v !== -1; });
      text = '毎月' + (nums.length ? nums.join('・') + '日' : '') + (dates.indexOf(-1) !== -1 ? (nums.length ? '・' : '') + '末日' : '');
      break;
    }
    case 'monthlyWeekday': {
      // 例：毎月第2土曜 / 毎月第2・第4土曜 / 毎月第1・最終 月・木曜
      var mw = choreMonthWeeks(rule);
      var weeks = choreSortUnique(mw.weeks).map(function (w) { return w === -1 ? '最終' : '第' + w; }).join('・');
      var wds = choreSortUnique(mw.weekdays, choreWeekdayOrder).map(function (w) { return CHORE_WEEKDAYS[w]; });
      text = '毎月' + weeks + (wds.length > 1 ? ' ' : '') + wds.join('・') + '曜';
      break;
    }
    case 'afterDone':
      text = '完了から' + rule.days + '日後';
      break;
  }
  return rule.time ? text + ' ' + rule.time : text;
}

// ルールの入力チェック。問題なければ空文字
function choreValidate(rule) {
  if (!rule) return '周期を設定してください';
  if (rule.time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(rule.time)) return '時刻が不正です';
  if (rule.start && !choreParseDate(rule.start)) return '開始日が不正です';
  var positive = function (v) { return Number(v) >= 1 && Math.floor(Number(v)) === Number(v); };
  switch (rule.type) {
    case 'daily':
      return positive(rule.interval) ? '' : '間隔を1以上の整数にしてください';
    case 'weekly':
      if (!positive(rule.interval)) return '間隔を1以上の整数にしてください';
      return (rule.weekdays || []).length ? '' : '曜日を1つ以上選んでください';
    case 'monthlyDay': {
      var dates = choreMonthDates(rule);
      if (!dates.length) return '日にちを1つ以上選んでください';
      return dates.every(function (v) { return v === -1 || (v >= 1 && v <= 31 && Math.floor(v) === v); }) ? '' : '日にちが不正です';
    }
    case 'monthlyWeekday': {
      var mw = choreMonthWeeks(rule);
      if (!mw.weeks.length) return '第何週かを1つ以上選んでください';
      if (!mw.weeks.every(function (v) { return v === -1 || v === 1 || v === 2 || v === 3 || v === 4; })) return '第何週かが不正です';
      if (!mw.weekdays.length) return '曜日を1つ以上選んでください';
      return mw.weekdays.every(function (v) { return v >= 0 && v <= 6 && Math.floor(v) === v; }) ? '' : '曜日が不正です';
    }
    case 'afterDone':
      return positive(rule.days) ? '' : '日数を1以上の整数にしてください';
  }
  return '周期の種類が不正です';
}

// 予定タブ：共有カレンダー（Googleカレンダー）の月のマス目と、マスのタップで開く週の一覧。予定の追加・編集・削除、ラベルの管理
// 予定の本体は Googleカレンダー（GAS の getCalendar で期間ごとに読む。書き込みは calendar）。ラベルは「予定ラベル」シート（起動時の getAll の calendarLabels）
// 期限のあるやること（js/reminder.js の todo.items）も重ねて出す（月のマスは白抜きの丸、週の一覧は右端の丸で完了。行のタップでやることの編集シート）
// 夕飯（js/meal.js）は週の一覧にだけ、予定・やることの下に出す（「ほか n件」には数えず、たたんでいても見える）
// 月：タブバーの上までの高さに5週を同じ大きさのマスで並べる（6週ある月は、上下のスクロールで1週目か6週目を見る）。月は ‹ › と左右のスワイプで変える
//   マスを短くタップでその週の週の一覧を開き、長押しでその日の予定の追加
// 週：やることのリストと同じく右から重ねて開く（js/nav-stack.js。戻るボタンか、左端から右へのスワイプで月に戻る）
//   1日1行で、前後の週と切れ目なく上下にスクロールする。行の高さは3件分を最小に、名前の折り返しに合わせて伸びる。多い日は省略してタップで広げる。長押しでその日の予定の追加
// 読み込みは表示中の月（週の一覧を開いていれば、見えている日の月も）の前後1か月のうち、まだ読んでいない月を取り、取った月は覚えておく
// 保存は返事を待たずに画面へ先に出し、失敗したら戻す（シートは閉じずに入力を残す）

const CAL_INFO = {title:'予定', sub:'タップで週を開く・長押しで予定を追加'};
const CAL_LABEL_KEY = 'kurashilog.calLabel';   // 最後に使ったラベル
const CAL_AUTHOR_KEY = 'kurashilog.calAuthor'; // 最後に選んだ「入れた人」
const CAL_AUTHORS = ['れん', 'あず'];
const CAL_RECURRENCES = ['なし', '毎日', '毎週', '毎月', '毎年'];
const CAL_RECUR_OTHER = 'その他';
const CAL_RELOAD_MS = 60000; // タブを開いたとき、最後の読み込みからこれ以上たっていれば読み直す
const CAL_LONG_PRESS_MS = 500;
// 月のマス目：一度に見せる週の数と、マスの日付の行・予定1行の高さ（css/style.css の .cal-dh・.cal-item と合わせる）
const CAL_ROWS = 5, CAL_HEAD_H = 20, CAL_LINE_H = 15;
// 週の一覧：1日の行に出す件数（多い日は1件減らして「ほか n件」）と、行の最小の高さ（名前が折り返せばそれより伸びる）
// （css/style.css の .cal-witems と合わせる：上の線 1px＋上下の余白 6px×2＋1行の件 21px×3＋間 2px×2）
const CAL_W_SHOW = 3, CAL_W_ROW_H = 80;
const CAL_W_SPAN = 26;   // 週の一覧に並べる週の数（開いた週の前後それぞれ）。端に近づいたら、この数ずつ足す
const CAL_W_EDGE = 1500; // 端からこの距離（px）まで来たら週を足す
const CAL_HN_FONT = 9, CAL_HN_MIN_FONT = 6; // 週の一覧の祝日名の文字の大きさ（行に入りきらなければ、入るまで小さくする）
// Googleカレンダーの予定の色（colorId → 色と名前）。ラベルのない予定はカレンダーの色（グレー）
const CAL_COLORS = {
  1:['#7986CB', 'ラベンダー'], 2:['#33B679', 'セージ'], 3:['#8E24AA', 'ブドウ'], 4:['#E67C73', 'フラミンゴ'],
  5:['#F6BF26', 'バナナ'], 6:['#F4511E', 'ミカン'], 7:['#039BE5', 'ピーコック'], 8:['#616161', 'グラファイト'],
  9:['#3F51B5', 'ブルーベリー'], 10:['#0B8043', 'バジル'], 11:['#D50000', 'トマト'],
};
const CAL_NO_LABEL_COLOR = '#8A929C';
const CAL_DARK_TEXT = ['5']; // 帯の文字を暗くする色（明るい色）

// events：予定の id → 予定。loaded：読み込んだ月（"2026-11"）。pending：読み込み中の月 → Promise
// rowH：月のマスの高さ（タブを開いて測るまでは仮の値）。monthFocus：月を描くときに見せる日（6週ある月で6週目なら下までスクロールする）
// wk：開いている週の一覧（閉じていれば null）
const cal = {labels:[], events:new Map(), holidays:new Map(), loaded:new Set(), pending:new Map(),
  year:new Date().getFullYear(), month:new Date().getMonth(), rowH:90, monthFocus:todayStr(), wk:null, error:null, lastLoad:0, seq:0};

// ---------- 日付の小さな関数 ----------
const calPad = n=>String(n).padStart(2, '0');
function calKey(d){ return `${d.getFullYear()}-${calPad(d.getMonth() + 1)}-${calPad(d.getDate())}`; }
function calParse(ymd){ const [y, m, d] = ymd.slice(0, 10).split('-').map(Number); return new Date(y, m - 1, d); }
function calAdd(d, n){ const x = new Date(d); x.setDate(x.getDate() + n); return x; }
function calMonthKey(y, m){ const d = new Date(y, m, 1); return `${d.getFullYear()}-${calPad(d.getMonth() + 1)}`; }
function calMd(ymd){ const d = calParse(ymd); return `${d.getMonth() + 1}/${d.getDate()}（${CHORE_WEEKDAYS[d.getDay()]}）`; }
function calMdShort(ymd){ const d = calParse(ymd); return `${d.getMonth() + 1}/${d.getDate()}`; }
function calWeekStart(d){ return calAdd(d, -d.getDay()); } // d の週の日曜
// 予定の最初の日・最後の日（時間のある予定が 0:00 ちょうどに終わるなら、その前の日まで）
function calStartDay(ev){ return ev.start.slice(0, 10); }
function calEndDay(ev){
  const e = ev.end.slice(0, 10);
  if(!ev.allDay && ev.end.slice(11) === '00:00' && e > calStartDay(ev)) return calKey(calAdd(calParse(e), -1));
  return e;
}
function calTime(s){ return s.length > 10 ? `${Number(s.slice(11, 13))}:${s.slice(14, 16)}` : ''; }

// ---------- ラベル ----------
function loadCalLabels(labels){
  cal.labels = (labels || []).slice().sort((a, b)=>(Number(a.sortOrder) || 0) - (Number(b.sortOrder) || 0));
  calEnsure();
  calRender();
}
function calActiveLabels(){ return cal.labels.filter(l=>l.active); }
function calLabelById(id){ return cal.labels.find(l=>String(l.id) === String(id)) || null; }
// 予定のラベル：説明欄の「ラベル：名前」が合えばそれ、なければ colorId が同じ表示中のラベル（GAS の calLabelFor と同じ）
function calLabelOf(ev){
  const name = normText(ev.labelName);
  if(name){ const l = cal.labels.find(l=>normText(l.name) === name); if(l) return l; }
  if(ev.labelId){ const l = calLabelById(ev.labelId); if(l && !ev.labelName) return l; }
  if(!ev.colorId) return null;
  return calActiveLabels().find(l=>String(l.colorId) === String(ev.colorId)) || null;
}
function calColorOfId(colorId){ return (CAL_COLORS[colorId] || [CAL_NO_LABEL_COLOR])[0]; }
function calColorOf(ev){ const l = calLabelOf(ev); return l ? calColorOfId(l.colorId) : CAL_NO_LABEL_COLOR; }
function calLoadPref(key){ try { return localStorage.getItem(key) || ''; } catch(_){ return ''; } }
function calSavePref(key, v){ try { localStorage.setItem(key, v || ''); } catch(_){} }

// ---------- 読み込み ----------
// 読みたい月：表示中の月の前後1か月と、週の一覧で見えている日の月の前後1か月
function calWantedMonths(){
  const keys = new Set([-1, 0, 1].map(n=>calMonthKey(cal.year, cal.month + n)));
  const r = calWeekVisible();
  if(r){
    const last = calMonthKey(r[1].getFullYear(), r[1].getMonth() + 1);
    for(let m = -1; ; m++){
      const k = calMonthKey(r[0].getFullYear(), r[0].getMonth() + m);
      keys.add(k);
      if(k >= last) break;
    }
  }
  return [...keys].sort();
}
function calNextMonth(k){ const d = calParse(`${k}-01`); return calMonthKey(d.getFullYear(), d.getMonth() + 1); }
// 読みたい月のうち、まだ読んでいない月を読む（続いている月は6か月までまとめて1回で読む）
function calEnsure(){
  const missing = calWantedMonths().filter(k=>!cal.loaded.has(k) && !cal.pending.has(k));
  let group = [];
  const flush = ()=>{ if(group.length) calFetch(group); group = []; };
  missing.forEach(k=>{
    if(group.length && (k !== calNextMonth(group[group.length - 1]) || group.length >= 6)) flush();
    group.push(k);
  });
  flush();
}
// keys：続いている月。最初の月の1日〜最後の月の末日を読む
function calFetch(keys){
  const from = `${keys[0]}-01`;
  const lastDate = calParse(`${keys[keys.length - 1]}-01`);
  const to = calKey(new Date(lastDate.getFullYear(), lastDate.getMonth() + 1, 0));
  const p = getFromGas(`action=getCalendar&from=${from}&to=${to}`)
    .then(d=>{
      if(!d || d.status === 'error') throw new Error((d && d.message) || '予定を読めませんでした');
      calMerge(from, to, d);
      keys.forEach(k=>cal.loaded.add(k));
      cal.error = null;
      cal.lastLoad = Date.now();
    })
    .catch(err=>{
      cal.error = err;
      if(calTabActive()) toastError('予定：' + errMsg(err));
    })
    .finally(()=>{
      keys.forEach(k=>{ if(cal.pending.get(k) === p) cal.pending.delete(k); });
      calRender();
    });
  keys.forEach(k=>cal.pending.set(k, p));
  calRender();
  return p;
}
// 読んだ期間の予定と祝日を入れ替える（保存中の仮の予定は残す）
function calMerge(from, to, d){
  [...cal.events.values()].forEach(ev=>{
    if(!ev.saving && calStartDay(ev) <= to && calEndDay(ev) >= from) cal.events.delete(ev.id);
  });
  (d.events || []).forEach(ev=>cal.events.set(ev.id, ev));
  [...cal.holidays.keys()].forEach(k=>{ if(k >= from && k <= to) cal.holidays.delete(k); });
  // 同じ日に祝日と記念日があれば祝日を出す
  (d.holidays || []).forEach(x=>{ const cur = cal.holidays.get(x.date); if(!cur || !cur.holiday) cal.holidays.set(x.date, x); });
}
// その日の祝日・記念日の名前と、祝日か（記念日は赤くしない）
function calHolidayName(k){ const x = cal.holidays.get(k); return x ? x.name : ''; }
function calIsHoliday(k){ const x = cal.holidays.get(k); return !!(x && x.holiday); }
// 表示中の月の前後を読み直す（ほかの月は、次に開いたときに読み直す）
function calReloadVisible(){
  cal.loaded.clear();
  calEnsure();
}
// 起動時の読み込みに失敗したとき（main.js から呼ぶ）
function calShowLoadError(err){
  cal.error = err;
  calRender();
}
// タブを開いたとき（main.js から呼ぶ）。開いているタブをもう一度押したら、週の一覧を閉じて今日の月に戻る
function calTabShown(again){
  if(again){
    // 先に週の一覧を外しておく（閉じる動きの間に、週の一覧が後ろの月を見ていた週の月に戻さないように）
    if(calStack.depth() > 1){ cal.wk = null; calStack.pop(); }
    calGoToday();
  }
  if(Date.now() - cal.lastLoad > CAL_RELOAD_MS && !cal.pending.size) calReloadVisible();
  else calEnsure();
  calRender();
  mealTabShown();
  loadReminders(); // やることも重ねて出すので、やることタブと同じく読み直す
}
function calTabActive(){
  const b = document.querySelector('nav.tabbar button.active');
  return !!b && b.dataset.tab === 'cal';
}

// ---------- 月の移動 ----------
// focus：月を描くときに見せる日（なければ、今日がその月にあれば今日）
function calSetMonth(y, m, focus = null){
  const d = new Date(y, m, 1);
  cal.year = d.getFullYear();
  cal.month = d.getMonth();
  const t = todayStr();
  cal.monthFocus = focus || (t.slice(0, 7) === calMonthKey(cal.year, cal.month) ? t : null);
  calEnsure();
  calRender();
}
function calShiftMonth(dir){ calSetMonth(cal.year, cal.month + dir); }
function calGoToday(){ const d = new Date(); calSetMonth(d.getFullYear(), d.getMonth(), todayStr()); }

// ---------- その日の予定・やること ----------
// 予定の並び：終日 → 開始の早い順 → タイトル
function calEventOrder(a, b){ return (b.allDay - a.allDay) || a.start.localeCompare(b.start) || a.title.localeCompare(b.title, 'ja'); }
// from〜to の日：日付 → その日にかかる予定
function calEventsByDay(from, to){
  const map = new Map();
  cal.events.forEach(ev=>{
    const s = calStartDay(ev), e = calEndDay(ev);
    if(s > to || e < from) return;
    const last = e > to ? to : e;
    for(let d = calParse(s < from ? from : s); calKey(d) <= last; d = calAdd(d, 1)){
      const k = calKey(d);
      if(!map.has(k)) map.set(k, []);
      map.get(k).push(ev);
    }
  });
  map.forEach(xs=>xs.sort(calEventOrder));
  return map;
}
// 予定を帯で出すか（終日の予定と、日をまたぐ予定）
function calIsBar(ev){ return ev.allDay || calEndDay(ev) > calStartDay(ev); }

// 期限のあるやること（from〜to の日）：日付 → [{i, list, due, late, future}]
// まだ終わっていない行（くり返しは次の回）を期限の日に出す。期限切れは今日に出す。くり返し（完了から N 日後を除く）は先の回も future として出す
function calTodoMap(from, to){
  const map = new Map();
  if(!todo.loaded) return map;
  const today = todayStr();
  const put = (k, x)=>{ if(k < from || k > to) return; if(!map.has(k)) map.set(k, []); map.get(k).push(x); };
  const lists = new Map(todo.lists.filter(l=>l.active).map(l=>[String(l.id), l]));
  todo.items.forEach(i=>{
    const list = lists.get(String(i.listId));
    if(!list || String(i.status || '') !== '' || !i.nextDue) return;
    const due = new Date(i.nextDue);
    if(isNaN(due)) return;
    const k = calKey(due);
    if(k < today) put(today, {i, list, due, late:true});
    else put(k, {i, list, due});
    const rule = todoRule(i);
    if(!rule || rule.type === 'afterDone') return;
    let d = due;
    // 週の一覧は1年ほど並べるので、毎日のくり返しでも足りる回数まで出す
    for(let n = 0; n < 400; n++){
      d = choreNext(rule, d, null);
      if(!d) break;
      const dk = calKey(d);
      if(dk > to) break;
      if(dk >= today) put(dk, {i, list, due:d, future:true});
    }
  });
  map.forEach(xs=>xs.sort((a, b)=>(b.late ? 1 : 0) - (a.late ? 1 : 0) || a.due - b.due));
  return map;
}

// ---------- 描画 ----------
const calView = document.getElementById('cal-view');
const calMonthPage = h('div', {class:'cal-month-page'});
// 週の一覧は、やることのリストと同じく右から重ねる（戻るボタンか、左端から右へのスワイプで月に戻る）
const calStack = createNavStack(calView, calMonthPage, {onPop:()=>{ cal.wk = null; }});

// やることが変わったとき（js/reminder.js の renderTodo から呼ぶ）
function calTodosChanged(){ calRender(); }

function calRender(){
  if(!calView) return;
  calRenderMonth();
  if(cal.wk) calRenderWeek();
  mealDrawDays();
}

// ---------- 月のマス目 ----------
function calMonthEl(){ return document.getElementById('cal-month'); }
function calWeeksEl(){ const m = calMonthEl(); return m ? m.querySelector('.cal-weeks') : null; }
function calGridStart(){ return calWeekStart(new Date(cal.year, cal.month, 1)); }
// 並べる週の数（5週。6週にかかる月は6週で、6週目は下にスクロールして見る）
function calMonthWeeks(){
  const first = new Date(cal.year, cal.month, 1);
  const days = new Date(cal.year, cal.month + 1, 0).getDate();
  return Math.max(CAL_ROWS, Math.ceil((first.getDay() + days) / 7));
}
function calRenderMonth(){
  const gridStart = calGridStart();
  const weeks = calMonthWeeks();
  const todos = calTodoMap(calKey(gridStart), calKey(calAdd(gridStart, weeks * 7 - 1)));
  const mk = calMonthKey(cal.year, cal.month);
  const lines = Math.max(1, Math.floor((cal.rowH - CAL_HEAD_H - 2) / CAL_LINE_H)); // 1日に出せる行の数

  const head = h('div', {class:'cal-head'},
    h('button', {type:'button', class:'cal-nav', 'aria-label':'前の月', onclick:()=>slideContent(-1, calMonthEl, ()=>calShiftMonth(-1))}, '‹'),
    h('div', {class:'cal-title'}, `${cal.year}年${cal.month + 1}月`),
    h('button', {type:'button', class:'cal-nav', 'aria-label':'次の月', onclick:()=>slideContent(1, calMonthEl, ()=>calShiftMonth(1))}, '›'),
    h('button', {type:'button', class:'edit-toggle cal-today', onclick:calGoToday}, '今日'),
    h('button', {type:'button', class:'edit-toggle', onclick:()=>openSheet('cal', calLabelsView)}, '管理'));
  const status = !cal.loaded.has(mk)
    ? (cal.pending.has(mk)
      ? h('p', {class:'cal-status'}, '予定を読み込み中…')
      : cal.error ? calErrorStatus() : '')
    : '';
  const old = calWeeksEl();
  const keep = old && old.dataset.month === mk ? old.scrollTop : 0;
  const rows = h('div', {class:'cal-weeks', 'data-month':mk, style:`--cal-row-h:${cal.rowH}px`},
    [...Array(weeks)].map((_, w)=>calWeekRow(calAdd(gridStart, w * 7), todos, lines)));
  const month = h('div', {class:'cal-month', id:'cal-month'},
    h('div', {class:'cal-wd'}, CHORE_WEEKDAYS.map(w=>h('span', {}, w))), rows);
  calMonthPage.replaceChildren(head, status, mealBanner(), month);
  // 見せたい日があれば、その日の週が見えるようにスクロールする（描き直しでは前の位置のまま）
  // タブが隠れていて測れないときは、次に描くときまで覚えておく
  rows.scrollTop = keep;
  if(cal.monthFocus && rows.clientHeight){
    calRevealMonthWeek(calParse(cal.monthFocus));
    cal.monthFocus = null;
  }
  calMeasureMonth();
}
function calErrorStatus(){
  return h('div', {class:'cal-status error'}, `予定を読めませんでした（${errMsg(cal.error)}）`,
    h('button', {type:'button', class:'text-btn', onclick:()=>{ cal.error = null; calEnsure(); mealTabShown(); }}, 'もう一度読み込む'));
}
// 6週ある月で、d の週が見えるようにする（6週目なら下まで、1週目なら上まで）
function calRevealMonthWeek(d){
  const el = calWeeksEl();
  if(!el) return;
  const i = Math.floor(Math.round((d - calGridStart()) / 864e5) / 7);
  if(i >= CAL_ROWS) el.scrollTop = el.scrollHeight;
  else if(i <= 0) el.scrollTop = 0;
}
// マスの高さ：週の並びの高さを5等分する。変わったら描き直す（タブを初めて開いたとき・画面の大きさが変わったとき）
function calMeasureMonth(){
  const el = calWeeksEl();
  if(!el || !el.clientHeight) return;
  const rowH = Math.floor(el.clientHeight / CAL_ROWS);
  if(rowH !== cal.rowH && rowH > CAL_HEAD_H){
    cal.rowH = rowH;
    calRenderMonth();
  }
}

// 1週の行：終日・日をまたぐ予定は段（lane）に分けて帯で、時間のある予定とやることは空いている行に出す。入りきらない分は「+2」
function calWeekRow(ws, todos, lines){
  const days = [...Array(7)].map((_, i)=>calAdd(ws, i));
  const keys = days.map(calKey);
  const row = h('div', {class:'cal-week'});
  const occ = keys.map(()=>new Set());
  const hidden = keys.map(()=>0);
  const events = [...cal.events.values()].filter(ev=>calStartDay(ev) <= keys[6] && calEndDay(ev) >= keys[0]);
  events.filter(calIsBar)
    .sort((a, b)=>calStartDay(a).localeCompare(calStartDay(b)) || calEndDay(b).localeCompare(calEndDay(a)) || (b.allDay - a.allDay) || a.start.localeCompare(b.start))
    .forEach(ev=>{
      const s = calStartDay(ev), e = calEndDay(ev);
      const c0 = Math.max(0, keys.findIndex(k=>k >= s));
      const c1 = e >= keys[6] ? 6 : keys.indexOf(e);
      let lane = 0;
      while(keys.slice(c0, c1 + 1).some((_, n)=>occ[c0 + n].has(lane))) lane++;
      for(let c = c0; c <= c1; c++) occ[c].add(lane);
      if(lane >= lines){ for(let c = c0; c <= c1; c++) hidden[c]++; return; }
      const label = calLabelOf(ev);
      const bar = h('div', {class:'cal-bar' + (ev.saving ? ' saving' : '') + (label && CAL_DARK_TEXT.includes(String(label.colorId)) ? ' dark' : ''),
        style:`left:calc(${c0} * 100% / 7 + 1px);width:calc(${c1 - c0 + 1} * 100% / 7 - 2px);top:${CAL_HEAD_H + lane * CAL_LINE_H}px;background:${calColorOf(ev)}`}, ev.title);
      row.append(bar);
    });
  days.forEach((d, i)=>{
    const k = keys[i];
    const cell = h('button', {type:'button', class:'cal-cell'});
    if(d.getMonth() !== cal.month) cell.classList.add('other');
    if(d.getDay() === 0) cell.classList.add('sun');
    if(d.getDay() === 6) cell.classList.add('sat');
    if(calIsHoliday(k)) cell.classList.add('hol');
    if(k === todayStr()) cell.classList.add('today');
    cell.setAttribute('aria-label', calMd(k) + calHolidayName(k));
    // 日付は左上。祝日・記念日の名前は日付の右に出し、入らない分は切る
    cell.append(h('span', {class:'cal-dh'}, h('i', {}, String(d.getDate())),
      calHolidayName(k) ? h('small', {class:calIsHoliday(k) ? '' : 'obs'}, calHolidayName(k)) : ''));
    const items = [
      ...events.filter(ev=>!calIsBar(ev) && calStartDay(ev) === k).sort((a, b)=>a.start.localeCompare(b.start)).map(ev=>({ev})),
      ...(todos.get(k) || []).map(t=>({t})),
    ];
    let line = 0, extra = hidden[i];
    const placed = []; // [{el, line}]
    items.forEach(it=>{
      while(occ[i].has(line)) line++;
      if(line >= lines){ extra++; return; }
      const style = `top:${CAL_HEAD_H + line * CAL_LINE_H}px`;
      const el = it.ev
        ? h('span', {class:'cal-item' + (it.ev.saving ? ' saving' : ''), style}, h('span', {class:'cal-dot', style:`background:${calColorOf(it.ev)}`}), it.ev.title)
        : h('span', {class:'cal-item todo' + (it.t.late ? ' late' : '') + (it.t.future ? ' future' : ''), style}, h('span', {class:'cal-ring'}), it.t.i.title);
      cell.append(el);
      placed.push({el, line});
      line++;
    });
    // 入りきらない分は「+2」。最後の行が予定なら、その行を「+n」に置き換える（帯がある行なら右下に重ねる）
    if(extra){
      const last = placed.find(p=>p.line === lines - 1);
      let top = null;
      if(last){ last.el.remove(); extra++; top = last.line; }
      else if(!occ[i].has(lines - 1)) top = lines - 1;
      cell.append(top === null
        ? h('span', {class:'cal-more'}, `+${extra}`)
        : h('span', {class:'cal-item cal-more-line', style:`top:${CAL_HEAD_H + top * CAL_LINE_H}px`}, `+${extra}`));
    }
    calPress(cell, ()=>calOpenWeek(k), ()=>calOpenEvent(null, k));
    row.append(cell);
  });
  return row;
}

// 短くタップで onTap(e)、長押しで onLong()（指を動かしたらどちらにもしない）。やることの完了の丸は押しても何もしない
function calPress(el, onTap, onLong){
  let timer = 0, x0 = 0, y0 = 0, long = false;
  const clear = ()=>{ clearTimeout(timer); timer = 0; };
  el.addEventListener('pointerdown', e=>{
    long = false;
    clear();
    if(e.target.closest('.cal-wcheck')) return;
    x0 = e.clientX; y0 = e.clientY;
    timer = setTimeout(()=>{
      timer = 0;
      long = true;
      if(navigator.vibrate) navigator.vibrate(10);
      onLong();
    }, CAL_LONG_PRESS_MS);
  });
  el.addEventListener('pointermove', e=>{ if(timer && Math.hypot(e.clientX - x0, e.clientY - y0) > 8) clear(); });
  ['pointerup', 'pointercancel', 'pointerleave'].forEach(ev=>el.addEventListener(ev, clear));
  el.addEventListener('contextmenu', e=>e.preventDefault());
  el.addEventListener('click', e=>{
    if(long){ long = false; return; }
    if(e.target.closest('.cal-wcheck')) return;
    onTap(e);
  });
}

// ---------- 週の一覧 ----------
// k の週を開く（月のマスのタップから）
function calOpenWeek(k){
  if(calStack.busy() || calStack.depth() > 1) return;
  const ws = calWeekStart(calParse(k));
  const scroll = h('div', {class:'cal-wscroll'});
  const list = h('div', {class:'cal-wlist', style:`--cal-wrow-h:${CAL_W_ROW_H}px`});
  scroll.append(list);
  const title = h('div', {class:'cal-title cal-wtitle'});
  const status = h('div', {class:'cal-wstatus'});
  const banner = h('div', {class:'cal-wbanner'});
  const page = h('div', {class:'cal-week-page'},
    h('div', {class:'cal-head'},
      h('button', {type:'button', class:'text-btn cal-back', onclick:()=>calStack.pop()}, '‹ 戻る'),
      h('button', {type:'button', class:'cal-nav', 'aria-label':'前の週', onclick:()=>calWeekJump(-1)}, '‹'),
      title,
      h('button', {type:'button', class:'cal-nav', 'aria-label':'次の週', onclick:()=>calWeekJump(1)}, '›'),
      h('button', {type:'button', class:'edit-toggle cal-today', onclick:()=>calWeekGo(calWeekStart(calParse(todayStr())), true)}, '今日'),
      h('button', {type:'button', class:'edit-toggle', onclick:()=>openSheet('cal', calLabelsView)}, '管理')),
    status, banner, scroll);
  // from：並べている最初の日（日曜）。weeks：並べている週の数。open：広げている日。top：上の端に見えている週の日曜
  // ready：スクロールの位置を決めたあと（それまでは、スクロールの位置から見出しや後ろの月を合わせない）
  // origin：開いた週と、開いたときの月（その週を見ている間は、月をまたぐ週でも開いたときの月に戻る）
  cal.wk = {page, scroll, list, title, status, banner, from:calAdd(ws, -7 * CAL_W_SPAN), weeks:CAL_W_SPAN * 2 + 1, open:new Set(), top:ws, frame:0, ready:false,
    origin:{ws:calKey(ws), year:cal.year, month:cal.month}};
  scroll.addEventListener('scroll', calWeekOnScroll, {passive:true});
  calStack.push(page); // 画面に入れるところまではすぐ行う（動きは後から）
  calRenderWeek();
  cal.wk.ready = true;
  calWeekGo(ws, false);
  calEnsure();
}

// 並べている日の行をすべて描き直す（広げている日とスクロールの位置はそのまま）
// prepended：前に週を足したとき（足した分だけ下へずらして、見ている位置を変えない）
function calRenderWeek(prepended = false){
  const w = cal.wk;
  const days = w.weeks * 7;
  const from = calKey(w.from), to = calKey(calAdd(w.from, days - 1));
  const todos = calTodoMap(from, to);
  const events = calEventsByDay(from, to);
  const today = todayStr();
  const top = w.scroll.scrollTop, before = w.scroll.scrollHeight;
  w.list.replaceChildren(...[...Array(days)].map((_, n)=>{
    const k = calKey(calAdd(w.from, n));
    return calDayRow(k, events.get(k) || [], todos.get(k) || [], today);
  }));
  // 中身を入れ替えてもスクロールの位置は変わらない。前に足したときだけ、足した分ずらす（ずらさないときに位置を入れ直すと、なめらかなスクロールが止まる）
  if(prepended) w.scroll.scrollTop = top + w.scroll.scrollHeight - before;
  calFitHolidayNames(w.list);
  calWeekSync();
  w.status.replaceChildren(calWeekStatus());
  w.banner.replaceChildren(mealBanner());
}
// 1日の行：左に日付（今日は丸）と曜日、その下に祝日名。右に予定（終日 → 時刻順）とやること、いちばん下に夕飯
function calDayRow(k, events, todos, today){
  const w = cal.wk;
  const d = calParse(k);
  const items = [...events.map(ev=>calWeekEvent(ev, k)), ...todos.map(calWeekTodo)];
  const cut = items.length > CAL_W_SHOW;
  const open = cut && w.open.has(k);
  const list = h('div', {class:'cal-witems'});
  const more = cut ? h('div', {class:'cal-wmore'}, `ほか${items.length - CAL_W_SHOW + 1}件`) : null;
  const meals = mealWeekItems(k);
  const fill = full=>list.replaceChildren(...(full || !cut ? items : [...items.slice(0, CAL_W_SHOW - 1), more]), ...meals);
  fill(open);
  const hn = calHolidayName(k);
  const row = h('div', {class:'cal-wrow' + (d.getDay() === 0 ? ' sun' : '') + (d.getDay() === 6 ? ' sat' : '') + (calIsHoliday(k) ? ' hol' : '')
    + (k === today ? ' today' : '') + (open ? ' open' : ''), 'data-k':k, 'aria-label':calMd(k) + hn},
    h('div', {class:'cal-wdate'},
      h('div', {class:'cal-wnum'}, h('b', {}, String(d.getDate())), h('span', {}, CHORE_WEEKDAYS[d.getDay()])),
      hn ? h('div', {class:'cal-whn' + (calIsHoliday(k) ? '' : ' obs')}, hn.replace(/\s+/g, '\n')) : ''),
    list);
  row._cut = cut;
  row._fill = fill;
  calPress(row, e=>calWeekTap(row, k, e), ()=>calOpenEvent(null, k));
  return row;
}
// 予定の1件：終日は色の帯、時間のある予定は色の線・時刻・タイトル。タップで編集
function calWeekEvent(ev, k){
  const label = calLabelOf(ev);
  const title = ev.title || '（タイトルなし）';
  let el;
  if(ev.allDay){
    const multi = calEndDay(ev) > calStartDay(ev);
    el = h('div', {class:'cal-wit'},
      h('span', {class:'cal-wpill' + (label && CAL_DARK_TEXT.includes(String(label.colorId)) ? ' dark' : ''), style:`background:${calColorOf(ev)}`},
        title + (multi ? `（〜${calMdShort(calEndDay(ev))}）` : '')));
  } else {
    // 日をまたぐ予定は、最初の日に開始の時刻、最後の日に「〜終わりの時刻」、間の日は「〜」
    const s = calStartDay(ev) === k ? calTime(ev.start) : '';
    const t = s || (calEndDay(ev) === k ? `〜${calTime(ev.end)}` : '〜');
    el = h('div', {class:'cal-wit'}, h('span', {class:'cal-wln', style:`background:${calColorOf(ev)}`}), h('span', {class:'cal-wtm'}, t), h('span', {class:'cal-wtt'}, title));
  }
  if(ev.saving) el.classList.add('saving');
  el._open = ()=>{ if(!ev.saving) calOpenEvent(ev, k); };
  return el;
}
// やることの1件：右端の丸で完了（先の回は押せない）。タップで編集
function calWeekTodo({i, list, due, late, future}){
  const check = h('button', {type:'button', class:'cal-wcheck', disabled:!!future, 'aria-label':'完了にする',
    onclick:e=>{ e.stopPropagation(); todoTapCheck(i, list); }});
  const time = todoTimed(i) && !late ? `${due.getHours()}:${calPad(due.getMinutes())}` : '';
  const el = h('div', {class:'cal-wit todo' + (late ? ' late' : '') + (future ? ' future' : '')},
    h('span', {class:'cal-wln'}), h('span', {class:'cal-wtm'}, time),
    h('span', {class:'cal-wtt'}, i.title + (i.qty ? ` ${todoQtyText(i.qty)}` : '')), check);
  el._open = ()=>openSheet('todo', tmTodoItemView, i, list);
  return el;
}
// 行のタップ：夕飯と「＋ 夕飯」は、たたんでいてもすぐ開く。省略している行はまず広げる。広げた行と省略のない行は、予定・やることのタップで編集、それ以外のところで（広げていれば）たたむ
function calWeekTap(row, k, e){
  const open = cal.wk.open.has(k);
  const dinner = e.target.closest('.meal, .meal-add');
  if(dinner){ dinner._open(); return; }
  if(row._cut && !open){ calToggleRow(row, k, true); return; }
  const it = e.target.closest('.cal-wit');
  if(it && it._open){ it._open(); return; }
  if(open) calToggleRow(row, k, false);
}
// 行を広げる・たたむ（高さを動かす。たたむときは、縮み終わってから「ほか n件」にする）
// 行の高さは名前の折り返しで日ごとに違うので、行き先の高さは、その中身にして測る
function calToggleRow(row, k, open){
  const w = cal.wk;
  if(open) w.open.add(k); else w.open.delete(k);
  const ms = motionMs();
  const from = row.offsetHeight;
  if(open){ row.classList.add('open'); row._fill(true); }
  const done = ()=>{
    row.style.transition = row.style.height = '';
    if(!open){ row.classList.remove('open'); row._fill(false); }
  };
  clearTimeout(row._timer);
  if(!ms){ done(); return; }
  row.style.transition = 'none';
  row.style.height = '';
  if(!open) row._fill(false); // たたんだ中身で測って、縮むあいだは全部の中身に戻す
  const to = row.offsetHeight;
  if(!open) row._fill(true);
  row.style.height = from + 'px';
  void row.offsetHeight; // 置いた高さを確定させてから動かす
  row.style.transition = `height ${ms}ms ${MOTION_EASE}`;
  row.style.height = to + 'px';
  row._timer = setTimeout(done, ms);
}
// 祝日名は省略しない：行の高さに入りきらなければ、入るまで文字を小さくする（改行はしてよい）
function calFitHolidayNames(root){
  root.querySelectorAll('.cal-whn').forEach(el=>{
    const room = CAL_W_ROW_H - el.offsetTop - 4;
    let size = CAL_HN_FONT;
    while(size > CAL_HN_MIN_FONT && (el.scrollHeight > room || el.scrollWidth > el.clientWidth)){
      size -= 0.5;
      el.style.fontSize = size + 'px';
    }
  });
}
// 見出しの週（月をまたいでもまたがなくても「12/6〜12/12」の形）
function calWeekTitle(ws){
  return `${calMdShort(calKey(ws))}〜${calMdShort(calKey(calAdd(ws, 6)))}`;
}
// 上の端に見えている行の番号
function calWeekTopIndex(){
  const rows = cal.wk.list.children, top = cal.wk.scroll.scrollTop;
  let lo = 0, hi = rows.length - 1;
  while(lo < hi){
    const mid = (lo + hi) >> 1;
    if(rows[mid].offsetTop + rows[mid].offsetHeight <= top + 1) lo = mid + 1; else hi = mid;
  }
  return lo;
}
// 週の一覧で見えている最初の日と最後の日（開いていなければ null）
function calWeekVisible(){
  const w = cal.wk;
  if(!w) return null;
  const s = w.scroll;
  if(!s.clientHeight || !w.ready) return [w.top, calAdd(w.top, 6)];
  const i0 = calWeekTopIndex();
  const rows = w.list.children, bottom = s.scrollTop + s.clientHeight;
  let i1 = i0;
  while(i1 + 1 < rows.length && rows[i1 + 1].offsetTop < bottom) i1++;
  return [calAdd(w.from, i0), calAdd(w.from, i1)];
}
// スクロールに合わせて、見出しの週と、後ろの月のマス目（戻ったときに見ていた週の月を出す）を合わせ、足りない月を読む
function calWeekSync(){
  const w = cal.wk;
  if(!w || !w.ready || !w.scroll.clientHeight) return;
  const ws = calWeekStart(calAdd(w.from, calWeekTopIndex()));
  w.top = ws;
  w.title.textContent = calWeekTitle(ws);
  // 開いた週なら開いたときの月、ほかの週はその週の月（月をまたぐ週は、日の多い方の月）
  const mid = calAdd(ws, 3);
  const [y, m] = calKey(ws) === w.origin.ws ? [w.origin.year, w.origin.month] : [mid.getFullYear(), mid.getMonth()];
  if(y !== cal.year || m !== cal.month){
    cal.year = y;
    cal.month = m;
    cal.monthFocus = calKey(ws);
    calRenderMonth();
  } else calRevealMonthWeek(ws);
  calEnsure();
}
function calWeekOnScroll(){
  const w = cal.wk;
  if(!w || w.frame) return;
  w.frame = requestAnimationFrame(()=>{
    w.frame = 0;
    if(cal.wk !== w) return;
    calWeekExtend();
    calWeekSync();
  });
}
// 端に近づいたら週を足す
function calWeekExtend(){
  const w = cal.wk, s = w.scroll;
  if(!w.ready || !s.clientHeight) return;
  if(s.scrollTop < CAL_W_EDGE){
    w.from = calAdd(w.from, -7 * CAL_W_SPAN);
    w.weeks += CAL_W_SPAN;
    calRenderWeek(true);
  } else if(s.scrollHeight - s.scrollTop - s.clientHeight < CAL_W_EDGE){
    w.weeks += CAL_W_SPAN;
    calRenderWeek();
  }
}
// ws の週を上の端に出す（並べている範囲の外なら、ws を真ん中に並べ直す）
function calWeekGo(ws, smooth){
  const w = cal.wk;
  const n = Math.round((ws - w.from) / 864e5);
  if(n < 0 || n >= w.weeks * 7){
    w.from = calAdd(ws, -7 * CAL_W_SPAN);
    w.weeks = CAL_W_SPAN * 2 + 1;
    w.open.clear();
    w.ready = false;
    calRenderWeek();
    w.ready = true;
    calWeekGo(ws, false);
    return;
  }
  // なめらかに動かすのは近いときだけ（遠いと時間がかかり、途中で週を足したり読み込んだりして止まることがある）
  const top = w.list.children[n].offsetTop;
  const near = Math.abs(top - w.scroll.scrollTop) <= w.scroll.clientHeight * 2;
  w.scroll.scrollTo({top, behavior:smooth && near && motionMs() ? 'smooth' : 'auto'});
  calWeekSync();
}
function calWeekJump(dir){ if(cal.wk) calWeekGo(calAdd(cal.wk.top, 7 * dir), true); }
// 見えている日の月をまだ読んでいなければ「読み込み中…」か、読めなかった理由
function calWeekStatus(){
  const r = calWeekVisible();
  if(!r) return '';
  const ks = r.map(d=>calMonthKey(d.getFullYear(), d.getMonth()));
  if(ks.every(k=>cal.loaded.has(k))) return '';
  if(ks.some(k=>cal.pending.has(k))) return h('p', {class:'cal-status'}, '予定を読み込み中…');
  return cal.error ? calErrorStatus() : '';
}

// ---------- 追加・編集のシート ----------
function calOpenEvent(ev, day){
  openSheet('cal', calEventView, ev, day || todayStr());
}
// ev：編集する予定（追加なら null）、day：追加するときの日付
function calEventView(ev, day){
  tmTitle.textContent = ev ? '予定を編集' : '予定を追加';
  const series = !!(ev && ev.seriesId);
  const title = h('input', {type:'text', value:ev ? ev.title : '', placeholder:'タイトル', enterKeyHint:'done'});

  // ラベル（色の丸と名前のチップ。1つ選ぶ）
  const cur = ev ? calLabelOf(ev) : (calLabelById(calLoadPref(CAL_LABEL_KEY)) || calActiveLabels()[0] || null);
  let labelId = cur ? String(cur.id) : '';
  const choices = calActiveLabels().slice();
  if(cur && !cur.active) choices.push(cur);
  const labelChips = h('div', {class:'chips cal-labels'}, [...choices.map(l=>[String(l.id), l.name, calColorOfId(l.colorId)]), ['', 'ラベルなし', CAL_NO_LABEL_COLOR]]
    .map(([id, name, color])=>h('button', {type:'button', class:'chip cal-label-chip' + (id === labelId ? ' on' : ''), style:`--swatch:${color}`, onclick:e=>{
      labelId = id;
      labelChips.querySelectorAll('.chip').forEach(b=>b.classList.toggle('on', b === e.currentTarget));
    }}, h('span', {class:'cal-swatch'}), name)));

  // 終日・開始・終了（開始を変えたら終了も同じだけずらす。終了が開始より前にならないようにする）
  const allDay = h('input', {type:'checkbox', checked:ev ? ev.allDay : false});
  allDay.setAttribute('switch', '');
  const sDate = h('input', {type:'date'}), sTime = h('input', {type:'time'});
  const eDate = h('input', {type:'date'}), eTime = h('input', {type:'time'});
  const toDate = (d, t)=>{ const x = calParse(d); if(t){ const [hh, mm] = t.split(':').map(Number); x.setHours(hh, mm, 0, 0); } return x; };
  const fill = (dateEl, timeEl, d)=>{ dateEl.value = calKey(d); if(timeEl) timeEl.value = `${calPad(d.getHours())}:${calPad(d.getMinutes())}`; };
  // 時間のある予定の初期値：次のちょうどの時刻から1時間
  const defaultTimes = ()=>{
    const s = calParse(sDate.value || day);
    s.setHours(Math.min(23, new Date().getHours() + 1), 0, 0, 0);
    fill(sDate, sTime, s);
    fill(eDate, eTime, new Date(s.getTime() + 3600000));
  };
  if(ev){
    sDate.value = calStartDay(ev);
    eDate.value = ev.allDay ? ev.end : ev.end.slice(0, 10);
    if(!ev.allDay){ sTime.value = ev.start.slice(11, 16); eTime.value = ev.end.slice(11, 16); }
    else { sDate.value = ev.start; defaultTimesKeepDates(); }
  } else {
    sDate.value = day;
    defaultTimes();
  }
  // 終日の予定を開いたとき、時刻の欄だけ初期値を入れておく（時間のある予定に切り替えたとき用）
  function defaultTimesKeepDates(){
    const t = Math.min(23, new Date().getHours() + 1);
    sTime.value = `${calPad(t)}:00`;
    eTime.value = `${calPad(Math.min(23, t + 1))}:${t + 1 > 23 ? '59' : '00'}`;
  }
  const startOf = ()=>allDay.checked ? calParse(sDate.value) : toDate(sDate.value, sTime.value);
  const endOf = ()=>allDay.checked ? calParse(eDate.value) : toDate(eDate.value, eTime.value);
  let dur = endOf() - startOf();
  const onStart = ()=>{
    if(!sDate.value || (!allDay.checked && !sTime.value)) return;
    const e = new Date(startOf().getTime() + Math.max(0, dur));
    if(allDay.checked) eDate.value = calKey(e); else fill(eDate, eTime, e);
  };
  const onEnd = ()=>{
    if(!eDate.value || (!allDay.checked && !eTime.value)) return;
    if(endOf() < startOf()){
      if(allDay.checked) eDate.value = sDate.value;
      else fill(eDate, eTime, new Date(startOf().getTime() + 3600000));
    }
    dur = endOf() - startOf();
  };
  [sDate, sTime].forEach(el=>el.addEventListener('change', onStart));
  [eDate, eTime].forEach(el=>el.addEventListener('change', onEnd));
  const syncAllDay = ()=>{
    sTime.hidden = eTime.hidden = allDay.checked;
    if(!allDay.checked && endOf() <= startOf()) fill(eDate, eTime, new Date(startOf().getTime() + 3600000));
    dur = endOf() - startOf();
  };
  allDay.addEventListener('change', syncAllDay);
  syncAllDay();

  // 繰り返し（「その他」は Googleカレンダーで設定した、ここでは変えられない繰り返し）
  const origRecur = ev ? (ev.recurrence || 'なし') : 'なし';
  const recur = h('select', {}, [...CAL_RECURRENCES, ...(origRecur === CAL_RECUR_OTHER ? [CAL_RECUR_OTHER] : [])]
    .map(r=>h('option', {value:r}, r === CAL_RECUR_OTHER ? 'そのほか（Googleカレンダーで設定）' : r === '毎年' ? '毎年（誕生日・記念日など）' : r)));
  recur.value = origRecur;

  // 入れた人
  let author = ev ? (ev.author || '') : (calLoadPref(CAL_AUTHOR_KEY) || CAL_AUTHORS[0]);
  const authorSeg = h('div', {class:'seg'}, CAL_AUTHORS.map(a=>h('button', {type:'button', class:a === author ? 'on' : '', onclick:e=>{
    author = a;
    authorSeg.querySelectorAll('button').forEach(b=>b.classList.toggle('on', b === e.currentTarget));
  }}, a)));
  const location = h('input', {type:'text', value:ev ? ev.location : '', placeholder:'任意'});
  const memo = h('textarea', {rows:3, placeholder:'任意'});
  memo.value = ev ? ev.memo : '';

  tmBody.append(
    field('タイトル', title),
    field('ラベル', labelChips),
    h('label', {class:'check cal-switch'}, allDay, '終日'),
    field('開始', h('div', {class:'pair'}, sDate, sTime)),
    field('終了', h('div', {class:'pair'}, eDate, eTime)),
    field('繰り返し', recur),
    field('入れた人', authorSeg),
    field('場所', location),
    field('メモ', memo));

  // 保存。繰り返しの予定は「この予定だけ」と「すべての予定」を選ぶ（繰り返しを変えたときは「すべて」だけ）
  const saveBtns = series
    ? [h('button', {type:'button', class:'cancel-btn', 'data-scope':'this'}, 'この予定だけ保存'), h('button', {type:'button', class:'tm-btn', 'data-scope':'all'}, 'すべての予定に保存')]
    : [h('button', {type:'button', class:'tm-btn tm-wide'}, ev ? '保存' : '追加')];
  const syncScope = ()=>{ if(series) saveBtns[0].disabled = recur.value !== origRecur; };
  recur.addEventListener('change', syncScope);
  syncScope();
  tmFoot.append(series ? h('div', {class:'tm-pair'}, saveBtns) : saveBtns[0]);
  saveBtns.forEach(btn=>btn.addEventListener('click', ()=>{
    const fields = {
      title:title.value.trim(), labelId, allDay:allDay.checked,
      start:allDay.checked ? sDate.value : `${sDate.value}T${sTime.value}`,
      end:allDay.checked ? eDate.value : `${eDate.value}T${eTime.value}`,
      recurrence:recur.value, author, location:location.value.trim(), memo:memo.value.trim(),
    };
    if(!fields.title){ toastError('タイトルを入れてください'); title.focus(); return; }
    if(!sDate.value || !eDate.value || (!allDay.checked && (!sTime.value || !eTime.value))){ toastError('開始と終了の日時を入れてください'); return; }
    if(fields.end < fields.start){ toastError('終了が開始より前になっています'); return; }
    calSave(ev, fields, btn.dataset.scope || '', saveBtns);
  }));

  if(ev) tmBody.append(calDeleteSection(ev, series));
  // 追加のときは、すぐ入力できるようにタイトルにフォーカスする（シートを開いた操作の中で呼ぶので、iPhone でもキーボードが出る）
  if(!ev) title.focus();
}

// 保存：画面に先に出してから GAS に送る。失敗したら戻して、シートは開いたまま
function calSave(ev, fields, scope, btns){
  const label = fields.labelId ? calLabelById(fields.labelId) : null;
  const shown = {...fields, labelName:label ? label.name : '', colorId:label ? String(label.colorId) : ''};
  const labels = btns.map(b=>b.textContent);
  btns.forEach(b=>{ b.disabled = true; });
  const clicked = btns.find(b=>(b.dataset.scope || '') === scope) || btns[0];
  clicked.textContent = '保存中…';
  tm.busy = true;
  let temp = null, prev = null;
  if(ev){ prev = {...ev}; Object.assign(ev, shown, {saving:true}); }
  else {
    temp = {id:`tmp-${++cal.seq}`, seriesId:'', ...shown, saving:true};
    cal.events.set(temp.id, temp);
  }
  calRender();
  const payload = {type:'calendar', action:ev ? 'edit' : 'add', id:ev ? ev.id : undefined, scope:scope || undefined, ...fields};
  postToGas(payload)
    .then(res=>{
      if(res.status !== 'success') throw new Error(res.message || '保存に失敗しました');
      calSavePref(CAL_LABEL_KEY, fields.labelId);
      calSavePref(CAL_AUTHOR_KEY, fields.author);
      if(temp) cal.events.delete(temp.id);
      // 繰り返しが関わるときは、ほかの回も変わるので読み直す（「すべての予定」の返り値は親の予定なので、この回には入れない）
      const reload = scope === 'all' || fields.recurrence !== 'なし' || (prev && (prev.recurrence || 'なし') !== fields.recurrence);
      if(ev){ delete ev.saving; if(scope !== 'all') Object.assign(ev, res.event); }
      else cal.events.set(res.event.id, res.event); // 繰り返しなら最初の回。読み直しが終わるまで出しておく
      if(reload) calReloadVisible();
      tm.busy = false;
      closeSheet();
      calRender();
      toast(ev ? '保存しました' : '追加しました');
    })
    .catch(err=>{
      if(temp) cal.events.delete(temp.id);
      if(ev){ Object.keys(ev).forEach(k=>delete ev[k]); Object.assign(ev, prev); }
      tm.busy = false;
      calRender();
      toastError(errMsg(err));
      btns.forEach((b, n)=>{ b.disabled = false; b.textContent = labels[n]; });
      if(btns.length > 1) btns[0].disabled = fields.recurrence !== (prev ? prev.recurrence || 'なし' : 'なし');
    });
}

// 削除（長押し）。繰り返しの予定は「この予定だけ」と「以降すべて」
function calDeleteSection(ev, series){
  const del = (scope, label)=>makeHoldButton(label, reset=>{
    const removed = scope === 'following'
      ? [...cal.events.values()].filter(x=>x.seriesId === ev.seriesId && x.start >= ev.start)
      : [ev];
    removed.forEach(x=>cal.events.delete(x.id));
    tm.busy = true;
    calRender();
    postToGas({type:'calendar', action:'delete', id:ev.id, scope})
      .then(res=>{
        if(res.status !== 'success') throw new Error(res.message || '削除に失敗しました');
        tm.busy = false;
        closeSheet();
        if(scope === 'following') calReloadVisible();
        calRender();
        toast('削除しました');
      })
      .catch(err=>{
        removed.forEach(x=>cal.events.set(x.id, x));
        tm.busy = false;
        calRender();
        toastError(errMsg(err));
        reset();
      });
  });
  return h('div', {class:'tm-section tm-danger'},
    h('h3', {}, '削除'),
    h('p', {class:'tm-note'}, 'Googleカレンダーからこの予定が消えます。元に戻すことはできません。'),
    series ? [del('this', '長押しでこの予定だけ削除'), del('following', '長押しで以降すべてを削除')] : del('this', '長押しで削除'));
}

// ---------- ラベルの管理（やることのカテゴリの管理と同じ流れ） ----------
// 一覧（新しいラベルを作る・↑↓で並べ替え）→ ラベルの詳細（名前・色・その人用・表示）
function calColorSelect(value){
  const sel = h('select', {}, Object.entries(CAL_COLORS).map(([id, [, name]])=>h('option', {value:id}, name)));
  sel.value = String(value || '1');
  return sel;
}
function calLabelsView(){
  tmTitle.textContent = 'ラベルの管理';
  const ls = cal.labels;
  const name = h('input', {type:'text', placeholder:'例：旅行'});
  const color = calColorSelect('1');
  const add = h('button', {type:'button', class:'tm-btn'}, '作る');
  add.addEventListener('click', ()=>{
    const n = normText(name.value);
    if(!n){ toastError('ラベルの名前を入れてください'); return; }
    add.disabled = true;
    tm.busy = true;
    postToGas({type:'calendarLabel', action:'add', name:n, colorId:color.value, owner:''})
      .then(res=>{
        if(res.status !== 'success') throw new Error(res.message || '作れませんでした');
        cal.labels.push(res.label);
        tm.busy = false;
        calRender();
        tmRender();
        toast(`「${n}」を作りました`);
      })
      .catch(err=>{ tm.busy = false; add.disabled = false; toastError(errMsg(err)); });
  });
  const move = (n, d)=>{
    const m = n + d;
    if(m < 0 || m >= ls.length || tm.busy) return;
    [ls[n], ls[m]] = [ls[m], ls[n]];
    ls.forEach((l, k)=>{ l.sortOrder = k + 1; });
    tmRender();
    calRender();
    tm.busy = true;
    postToGas({type:'calendarLabel', action:'reorder', ids:ls.map(l=>l.id)})
      .then(res=>{ if(res.status !== 'success') throw new Error(res.message || '並べ替えに失敗しました'); })
      .catch(err=>toastError(errMsg(err)))
      .finally(()=>{ tm.busy = false; });
  };
  tmBody.append(
    h('div', {class:'tm-section'},
      h('h3', {}, '新しいラベルを作る'),
      h('div', {class:'tm-inline'}, name, color, add),
      h('p', {class:'tm-note'}, '色は Googleカレンダーの予定の色（11色）から選びます。同じ色のラベルが2つあると、説明欄にラベル名のない予定は上のラベルになります。')),
    h('div', {class:'tm-section'},
      h('h3', {}, 'ラベル（上から順に、予定の追加画面に並べます）'),
      ls.length ? ls.map((l, n)=>h('div', {class:'todo-list-row' + (l.active ? '' : ' off')},
        h('button', {type:'button', class:'tm-row', onclick:()=>tmShow(calLabelEditView, l)},
          h('span', {class:'todo-dot', style:`background:${calColorOfId(l.colorId)}`}),
          h('span', {class:'name'}, l.name),
          h('span', {class:'count'}, [l.owner ? personName(l.owner) : '', l.active ? '' : '非表示'].filter(Boolean).join('・')),
          h('span', {class:'chev'}, '›')),
        h('button', {type:'button', class:'lot-remove', disabled:n === 0, 'aria-label':'上へ', onclick:()=>move(n, -1)}, '↑'),
        h('button', {type:'button', class:'lot-remove', disabled:n === ls.length - 1, 'aria-label':'下へ', onclick:()=>move(n, 1)}, '↓')))
        : h('p', {class:'tm-note'}, 'ラベルがありません（GAS の setupCalendarLabels を実行してください）')));
}
function calLabelEditView(l){
  tmTitle.textContent = 'ラベルを編集';
  const name = h('input', {type:'text', value:l.name});
  let colorId = String(l.colorId);
  const colors = h('div', {class:'chips'}, Object.entries(CAL_COLORS).map(([id, [hex, cname]])=>h('button', {type:'button',
    class:'chip todo-color cal-color' + (id === colorId ? ' on' : ''), style:`--swatch:${hex}`, 'aria-label':cname, title:cname, onclick:e=>{
      colorId = id;
      colors.querySelectorAll('.chip').forEach(b=>b.classList.toggle('on', b === e.currentTarget));
      colorName.textContent = cname;
    }})));
  const colorName = h('p', {class:'tm-note'}, (CAL_COLORS[colorId] || ['', ''])[1]);
  let owner = l.owner || '';
  const ownerSeg = h('div', {class:'seg'}, [['', 'なし'], ['本人', personName('本人')], ['彼女', personName('彼女')]].map(([v, t])=>h('button', {type:'button', class:v === owner ? 'on' : '', onclick:e=>{
    owner = v;
    ownerSeg.querySelectorAll('button').forEach(b=>b.classList.toggle('on', b === e.currentTarget));
  }}, t)));
  const active = h('input', {type:'checkbox', checked:!!l.active});
  const save = h('button', {type:'button', class:'tm-btn tm-wide'}, '保存');
  tmBody.append(field('名前', name), field('色', colors, colorName), field('その人用のラベル', ownerSeg),
    h('label', {class:'check'}, active, '予定の追加画面に出す（外すと非表示。そのラベルの予定は今までどおり出ます）'),
    h('p', {class:'tm-note'}, '色を変えても、作り済みの予定の色は Googleカレンダーでは変わりません（説明欄にラベル名のある予定は、アプリでは新しい色で出します）。'));
  tmFoot.append(save);
  save.addEventListener('click', ()=>{
    const n = normText(name.value);
    if(!n){ toastError('ラベルの名前を入れてください'); return; }
    save.disabled = true;
    save.textContent = '保存中…';
    tm.busy = true;
    postToGas({type:'calendarLabel', action:'edit', id:l.id, name:n, colorId, owner, active:active.checked})
      .then(res=>{
        if(res.status !== 'success') throw new Error(res.message || '保存に失敗しました');
        Object.assign(l, res.label);
        tm.busy = false;
        calRender();
        tm.stack.pop();
        tmRender(-1);
        toast('保存しました');
      })
      .catch(err=>{ tm.busy = false; toastError(errMsg(err)); save.disabled = false; save.textContent = '保存'; });
  });
}

// ---------- 月の左右のスワイプと、マスの高さの測り直し ----------
createCategorySwipe(calMonthPage, {
  canStart:()=>calStack.depth() === 1 && !calStack.busy(),
  target:calMonthEl,
  canStep:()=>true,
  step:dir=>calShiftMonth(dir),
});
if(window.ResizeObserver) new ResizeObserver(()=>calMeasureMonth()).observe(calMonthPage);
calRender();

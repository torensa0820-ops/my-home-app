// 予定タブ：共有カレンダー（Googleカレンダー）の月のマス目と、その下の1日1行の一覧。予定の追加・編集・削除、ラベルの管理
// 予定の本体は Googleカレンダー（GAS の getCalendar で期間ごとに読む。書き込みは calendar）。ラベルは「予定ラベル」シート（起動時の getAll の calendarLabels）
// 月のマス目：予定・やることのある日に点を1つ出す。タップでその日の行へ、長押しでその日の予定の追加。月は ‹ › と左右のスワイプで変える
// 一覧：左に日付、真ん中に予定と期限のあるやること（四角で完了、名前で編集）、右に夕飯（js/meal.js）
//   前後の週と切れ目なく上下にスクロールする。いちばん上に見えている日が「選んでいる日」（cal.sel）で、月のマス目もそれに合わせる
//   多い日は省略してタップで広げる。長押しでその日の予定の追加
// 読み込みは表示中の月の前後1か月のうち、まだ読んでいない月を取り、取った月は覚えておく
// 保存は返事を待たずに画面へ先に出し、失敗したら戻す（シートは閉じずに入力を残す）
// きょうの画面（js/today.js）も、ここで読んだ予定を使う（calRender で一緒に描き直す）

const CAL_LABEL_KEY = 'kurashilog.calLabel';   // 最後に使ったラベル
const CAL_AUTHOR_KEY = 'kurashilog.calAuthor'; // 最後に選んだ「入れた人」
const CAL_AUTHORS = ['れん', 'あず'];
const CAL_RECURRENCES = ['なし', '毎日', '毎週', '毎月', '毎年'];
const CAL_RECUR_OTHER = 'その他';
const CAL_RELOAD_MS = 60000; // タブを開いたとき、最後の読み込みからこれ以上たっていれば読み直す
const CAL_LONG_PRESS_MS = 500;
const CAL_GRID_DAYS = 42; // 月のマス目に並べる日数（6週。月によって高さが変わらないようにする）
const CAL_SHOW = 3;       // 一覧の1日の行に出す件数（多い日は1件減らして「ほか n件」）
const CAL_SPAN = 8;       // 一覧に並べる週の数（選んでいる日の前後それぞれ）。端に近づいたら、この数ずつ足す
const CAL_EDGE = 900;     // 端からこの距離（px）まで来たら週を足す
const CAL_JUMP_MS = 900;  // 日を選んでなめらかに動かしている間、選んだ日を変えずに待つ長さの上限
// Googleカレンダーの予定の色（colorId → 色と名前）。ラベルのない予定はカレンダーの色（グレー）
const CAL_COLORS = {
  1:['#7986CB', 'ラベンダー'], 2:['#33B679', 'セージ'], 3:['#8E24AA', 'ブドウ'], 4:['#E67C73', 'フラミンゴ'],
  5:['#F6BF26', 'バナナ'], 6:['#F4511E', 'ミカン'], 7:['#039BE5', 'ピーコック'], 8:['#616161', 'グラファイト'],
  9:['#3F51B5', 'ブルーベリー'], 10:['#0B8043', 'バジル'], 11:['#D50000', 'トマト'],
};
const CAL_NO_LABEL_COLOR = '#8A929C';

// events：予定の id → 予定。loaded：読み込んだ月（"2026-11"）。pending：読み込み中の月 → Promise
// sel：選んでいる日（一覧のいちばん上の日）。year・month：表示中の月（sel の月）
// from・weeks：一覧に並べている最初の日（日曜）と週の数。open：広げている日。jump：なめらかに動いて向かっている日
const cal = {labels:[], events:new Map(), holidays:new Map(), loaded:new Set(), pending:new Map(),
  sel:todayStr(), year:new Date().getFullYear(), month:new Date().getMonth(), from:null, weeks:0, open:new Set(), jump:null, frame:0,
  error:null, lastLoad:0, seq:0};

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
// 読みたい月：表示中の月の前後1か月（一覧の下のほうに見える翌月の日も入る）
function calWantedMonths(){ return [-1, 0, 1].map(n=>calMonthKey(cal.year, cal.month + n)); }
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
      if(activeTab() === 'cal') toastError('予定：' + errMsg(err));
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
// 予定を読む：最後の読み込みから時間がたっていれば読み直し、そうでなければ足りない月だけ読む
function calRefresh(){
  if(Date.now() - cal.lastLoad > CAL_RELOAD_MS && !cal.pending.size) calReloadVisible();
  else calEnsure();
}
// タブを開いたとき（js/main.js から呼ぶ）。開いているタブをもう一度押したら、今日に戻る
function calTabShown(again){
  if(again) calGo(todayStr(), true);
  calRefresh();
  mealTabShown();
  loadReminders(); // やることも出すので読み直す
}

// ---------- 日・月の移動 ----------
function calSelect(k){
  cal.sel = k;
  cal.year = Number(k.slice(0, 4));
  cal.month = Number(k.slice(5, 7)) - 1;
}
// k の日を一覧のいちばん上に出す（並べている範囲の外や端なら、k を真ん中に並べ直す）
function calGo(k, smooth = false){
  const n = calDayIndex(k);
  const far = n < 7 || n + 21 > cal.weeks * 7;
  if(far){ calSetRange(k); cal.open.clear(); }
  calSelect(k);
  // 並べ直したときと、遠いときは、すぐに出す（なめらかに動かすと時間がかかる）
  const near = !far && Math.abs(calRowOf(k).offsetTop - calPage.body.scrollTop) <= calPage.body.clientHeight * 2;
  cal.jump = k;
  clearTimeout(calGo._t);
  if(smooth && near && motionMs()){
    calRenderMonth();
    calPage.body.scrollTo({top:calRowOf(k).offsetTop, behavior:'smooth'});
    calGo._t = setTimeout(()=>{ cal.jump = null; }, CAL_JUMP_MS);
  } else {
    calRenderMonth();
    calRenderList();
    cal.jump = null;
  }
  calEnsure();
}
// 隣の月にする（今日のある月なら今日、ほかの月は1日を選ぶ）
function calShiftMonth(dir){
  const mk = calMonthKey(cal.year, cal.month + dir);
  calGo(todayStr().slice(0, 7) === mk ? todayStr() : `${mk}-01`);
}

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
    // 一覧は長く並べるので、毎日のくり返しでも足りる回数まで出す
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
// 月のマス目は動かさず、下の一覧だけがスクロールする
const calPage = makePage('cal-page');
const calHead = h('div'), calGrid = h('div', {class:'cal-month', id:'cal-month'}), calListHead = h('div', {class:'cal-lhead'}), calStatus = h('div');
calPage.top.append(calHead, calGrid, calListHead, calStatus);
document.getElementById('cal-panel').append(calPage.el);

// 予定・やること・夕飯が変わったとき：予定タブと、きょう、開いているシートの日のチップを描き直す
function calRender(){
  calRenderMonth();
  calRenderList();
  renderToday();
  mealDrawDays();
}

// ---------- 月のマス目 ----------
function calRenderMonth(){
  const start = calWeekStart(new Date(cal.year, cal.month, 1));
  const days = [...Array(CAL_GRID_DAYS)].map((_, n)=>calAdd(start, n));
  const from = calKey(days[0]), to = calKey(days[days.length - 1]);
  const events = calEventsByDay(from, to), todos = calTodoMap(from, to);
  const shift = dir=>slideContent(dir, ()=>calGrid.querySelector('.cal-cells'), ()=>calShiftMonth(dir));
  calHead.replaceChildren(pageHeader(`${cal.year}年${cal.month + 1}月`, {right:[
    h('button', {type:'button', class:'cal-nav', 'aria-label':'前の月', onclick:()=>shift(-1)}, icon('left', 20)),
    h('button', {type:'button', class:'cal-nav', 'aria-label':'次の月', onclick:()=>shift(1)}, icon('right', 20)),
    headAdd('予定', ()=>calOpenEvent(null, cal.sel))]}));
  // スワイプで動かしている要素（.cal-cells）は、入れ替えずに中身だけ描き直す
  if(!calGrid.firstChild) calGrid.append(h('div', {class:'cal-wd'}, CHORE_WEEKDAYS.map(w=>h('span', {}, w))), h('div', {class:'cal-cells'}));
  calGrid.querySelector('.cal-cells').replaceChildren(...days.map(d=>{
    const k = calKey(d);
    const evs = events.get(k) || [], tds = todos.get(k) || [];
    const cls = ['cal-cell', d.getMonth() !== cal.month && 'other', d.getDay() === 0 && 'sun', d.getDay() === 6 && 'sat', calIsHoliday(k) && 'hol', k === todayStr() && 'today', k === cal.sel && 'sel'];
    // 点は1日に1つ：予定があればその色、やることだけの日は灰色
    const cell = h('button', {type:'button', class:cls.filter(Boolean).join(' '), 'data-k':k,
      'aria-label':[calMd(k) + calHolidayName(k), evs.length ? `予定${evs.length}件` : '', tds.length ? `やること${tds.length}件` : ''].filter(Boolean).join('、')},
      String(d.getDate()), h('span', {class:'cal-dot' + (evs.length || tds.length ? ' on' : ''), style:evs.length ? `background:${calColorOf(evs[0])}` : ''}));
    calPress(cell, ()=>calGo(k, true), ()=>calOpenEvent(null, k));
    return cell;
  }));
  calListHead.replaceChildren(h('span', {}, '予定・やること'),
    cal.sel !== todayStr() ? h('button', {type:'button', class:'text-btn cal-today', onclick:()=>calGo(todayStr(), true)}, '今日') : '',
    meal.ready ? h('span', {class:'cal-dinner'}, '夕飯') : '');
  calPage.el.classList.toggle('no-meal', !meal.ready);
  const mk = calMonthKey(cal.year, cal.month);
  calStatus.replaceChildren(cal.loaded.has(mk) ? '' : cal.pending.has(mk) || boot.state === 'loading' ? h('p', {class:'cal-status'}, '予定を読み込み中…') : cal.error ? calErrorStatus() : '');
}
function calErrorStatus(){
  return h('div', {class:'cal-status error'}, `予定を読めませんでした（${errMsg(cal.error)}）`,
    h('button', {type:'button', class:'text-btn', onclick:()=>{
      if(boot.state === 'error'){ loadAll(); return; } // 起動時のデータも読めていないなら、まとめて読み直す
      cal.error = null;
      calEnsure();
      mealTabShown();
    }}, 'もう一度読み込む'));
}

// 短くタップで onTap(e)、長押しで onLong()（指を動かしたらどちらにもしない）。やることの完了の四角は、押しても何もしない
function calPress(el, onTap, onLong){
  let timer = 0, x0 = 0, y0 = 0, long = false;
  const clear = ()=>{ clearTimeout(timer); timer = 0; };
  el.addEventListener('pointerdown', e=>{
    long = false;
    clear();
    if(e.target.closest('.cal-check')) return;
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
    if(e.target.closest('.cal-check')) return;
    onTap(e);
  });
}

// ---------- 1日1行の一覧 ----------
function calSetRange(k){
  cal.from = calAdd(calWeekStart(calParse(k)), -7 * CAL_SPAN);
  cal.weeks = CAL_SPAN * 2 + 1;
}
calSetRange(cal.sel);
function calDayIndex(k){ return Math.round((calParse(k) - cal.from) / 864e5); }
function calRowOf(k){ return calPage.body.children[calDayIndex(k)]; }

// 並べている日の行をすべて描き直す。上の行の高さが変わっても、見ている日の位置は変えない
function calRenderList(){
  const box = calPage.body;
  const old = cal.jump ? null : box.querySelector(`[data-k="${cal.sel}"]`);
  const gap = old ? box.scrollTop - old.offsetTop : 0; // 選んでいる日の行の上端から、どれだけスクロールしているか
  const days = cal.weeks * 7;
  const from = calKey(cal.from), to = calKey(calAdd(cal.from, days - 1));
  const events = calEventsByDay(from, to), todos = calTodoMap(from, to);
  box.replaceChildren(...[...Array(days)].map((_, n)=>{
    const k = calKey(calAdd(cal.from, n));
    return calDayRow(k, events.get(k) || [], todos.get(k) || []);
  }));
  const top = calRowOf(cal.jump || cal.sel).offsetTop + gap;
  if(Math.abs(box.scrollTop - top) > 0.5) box.scrollTop = top;
}
// 1日の行：左に日付と曜日、真ん中に祝日名・予定（終日 → 時刻順）・やること、右に夕飯
function calDayRow(k, events, todos){
  const d = calParse(k);
  const items = [...events.map(ev=>calListEvent(ev, k)), ...todos.map(calListTodo)];
  const cut = items.length > CAL_SHOW;
  const open = cut && cal.open.has(k);
  const hn = calHolidayName(k);
  const list = h('div', {class:'cal-items'});
  const more = cut ? h('span', {class:'cal-more'}, `ほか${items.length - CAL_SHOW + 1}件`) : null;
  const none = cal.loaded.has(k.slice(0, 7)) ? h('span', {class:'cal-none'}, '予定なし') : '';
  const fill = full=>list.replaceChildren(hn ? h('span', {class:'cal-hn' + (calIsHoliday(k) ? '' : ' obs')}, hn) : '',
    ...(!items.length ? [hn ? '' : none] : full || !cut ? items : [...items.slice(0, CAL_SHOW - 1), more]));
  fill(open);
  const cls = ['cal-row', d.getDay() === 0 && 'sun', d.getDay() === 6 && 'sat', calIsHoliday(k) && 'hol', k === todayStr() && 'today', open && 'open'];
  const row = h('div', {class:cls.filter(Boolean).join(' '), 'data-k':k},
    h('div', {class:'cal-date'}, h('b', {}, String(d.getDate())), CHORE_WEEKDAYS[d.getDay()], d.getDate() === 1 ? h('small', {}, `${d.getMonth() + 1}月`) : ''),
    list, meal.ready ? h('div', {class:'cal-meals'}, mealDayItems(k)) : '');
  row._cut = cut;
  row._fill = fill;
  calPress(row, e=>calRowTap(row, k, e), ()=>calOpenEvent(null, k));
  return row;
}
// 予定の1件：色の線・時刻・タイトル。_open() で編集（きょうの画面でも使う）
function calListEvent(ev, k){
  const title = ev.title || '（タイトルなし）';
  const multi = calEndDay(ev) > calStartDay(ev);
  // 日をまたぐ予定は、最初の日に開始の時刻、最後の日に「〜終わりの時刻」、間の日は「〜」
  const time = ev.allDay ? '' : calStartDay(ev) === k ? calTime(ev.start) : calEndDay(ev) === k ? `〜${calTime(ev.end)}` : '〜';
  const el = h('span', {class:'cal-ev' + (ev.saving ? ' saving' : '')},
    h('i', {style:`background:${calColorOf(ev)}`}), time ? h('b', {}, time) : '',
    h('span', {}, title + (ev.allDay && multi ? `（〜${calMdShort(calEndDay(ev))}）` : '')));
  el._open = ()=>{ if(!ev.saving) calOpenEvent(ev, k); };
  return el;
}
// やることの1件：左の四角で完了（先の回は押せない）。名前のタップで編集
function calListTodo({i, list, due, late, future}){
  const x = todoShown(i);
  const check = h('button', {type:'button', class:'cal-check', disabled:!!future, 'aria-label':`${i.title}（完了にする）`,
    onclick:e=>{ e.stopPropagation(); todoTapCheck(i, list); }});
  const time = todoTimed(x) && !late ? `${due.getHours()}:${calPad(due.getMinutes())}` : '';
  const el = h('span', {class:'cal-ev todo' + (late ? ' late' : '') + (future ? ' future' : '')}, check, time ? h('b', {}, time) : '',
    h('span', {}, i.title + (i.qty ? ` ${todoQtyText(i.qty)}` : '')));
  el._open = ()=>openSheet('todo', tmTodoItemView, i, list);
  return el;
}
// 行のタップ：夕飯は、たたんでいてもすぐ開く。省略している行はまず広げる。広げた行と省略のない行は、予定・やることのタップで編集、それ以外のところで（広げていれば）たたむ
function calRowTap(row, k, e){
  const dinner = e.target.closest('.dinner, .dinner-add');
  if(dinner){ dinner._open(); return; }
  if(e.target.closest('.cal-meals')) return;
  const open = cal.open.has(k);
  if(row._cut && !open){ calToggleRow(row, k, true); return; }
  const it = e.target.closest('.cal-ev');
  if(it){ it._open(); return; }
  if(open) calToggleRow(row, k, false);
}
// 行を広げる・たたむ（高さを動かす。たたむときは、縮み終わってから「ほか n件」にする）
function calToggleRow(row, k, open){
  if(open) cal.open.add(k); else cal.open.delete(k);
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
// 上の端に見えている行の番号
function calTopIndex(){
  const rows = calPage.body.children, top = calPage.body.scrollTop;
  let lo = 0, hi = rows.length - 1;
  while(lo < hi){
    const mid = (lo + hi) >> 1;
    if(rows[mid].offsetTop + rows[mid].offsetHeight <= top + 1) lo = mid + 1; else hi = mid;
  }
  return lo;
}
// スクロールに合わせて、選んでいる日と月のマス目を合わせ、端に近づいたら週を足す
calPage.body.addEventListener('scroll', ()=>{
  if(cal.frame) return;
  cal.frame = requestAnimationFrame(()=>{
    cal.frame = 0;
    const box = calPage.body;
    if(cal.jump){
      const row = calRowOf(cal.jump);
      if(row && Math.abs(row.offsetTop - box.scrollTop) > 2) return;
      cal.jump = null;
    }
    const k = calKey(calAdd(cal.from, calTopIndex()));
    if(k !== cal.sel){
      const [y, m, wasToday] = [cal.year, cal.month, cal.sel === todayStr()];
      calSelect(k);
      if(y !== cal.year || m !== cal.month || wasToday || k === todayStr()){ calRenderMonth(); calEnsure(); }
      else calGrid.querySelectorAll('.cal-cell').forEach(c=>c.classList.toggle('sel', c.dataset.k === k));
    }
    const before = box.scrollTop < CAL_EDGE, after = box.scrollHeight - box.scrollTop - box.clientHeight < CAL_EDGE;
    if(!before && !after) return;
    if(before) cal.from = calAdd(cal.from, -7 * CAL_SPAN);
    cal.weeks += CAL_SPAN;
    calRenderList();
  });
}, {passive:true});
// 指で触ったら、なめらかに動いている途中でも、見えている日に合わせ始める
['touchstart', 'wheel'].forEach(ev=>calPage.body.addEventListener(ev, ()=>{ cal.jump = null; }, {passive:true}));
// 月の左右のスワイプ
createCategorySwipe(calGrid, {
  canStart:()=>true,
  target:()=>calGrid.querySelector('.cal-cells'),
  canStep:()=>true,
  step:dir=>calShiftMonth(dir),
});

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
  const allDay = tmChoice(['時間を決める', '終日'], ev ? ev.allDay : false, ()=>syncAllDay());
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
  const startOf = ()=>allDay.value() ? calParse(sDate.value) : toDate(sDate.value, sTime.value);
  const endOf = ()=>allDay.value() ? calParse(eDate.value) : toDate(eDate.value, eTime.value);
  let dur = endOf() - startOf();
  const onStart = ()=>{
    if(!sDate.value || (!allDay.value() && !sTime.value)) return;
    const e = new Date(startOf().getTime() + Math.max(0, dur));
    if(allDay.value()) eDate.value = calKey(e); else fill(eDate, eTime, e);
  };
  const onEnd = ()=>{
    if(!eDate.value || (!allDay.value() && !eTime.value)) return;
    if(endOf() < startOf()){
      if(allDay.value()) eDate.value = sDate.value;
      else fill(eDate, eTime, new Date(startOf().getTime() + 3600000));
    }
    dur = endOf() - startOf();
  };
  [sDate, sTime].forEach(el=>el.addEventListener('change', onStart));
  [eDate, eTime].forEach(el=>el.addEventListener('change', onEnd));
  const syncAllDay = ()=>{
    sTime.hidden = eTime.hidden = allDay.value();
    if(!allDay.value() && endOf() <= startOf()) fill(eDate, eTime, new Date(startOf().getTime() + 3600000));
    dur = endOf() - startOf();
  };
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
    h('div', {class:'field'}, allDay.el),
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
      title:title.value.trim(), labelId, allDay:allDay.value(),
      start:allDay.value() ? sDate.value : `${sDate.value}T${sTime.value}`,
      end:allDay.value() ? eDate.value : `${eDate.value}T${eTime.value}`,
      recurrence:recur.value, author, location:location.value.trim(), memo:memo.value.trim(),
    };
    if(!fields.title){ toastError('タイトルを入れてください'); title.focus(); return; }
    if(!sDate.value || !eDate.value || (!allDay.value() && (!sTime.value || !eTime.value))){ toastError('開始と終了の日時を入れてください'); return; }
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
  tmTitle.textContent = '予定のラベル';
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
      h('h3', {}, 'ラベル'),
      ls.length ? ls.map((l, n)=>tmMoveRow({name:l.name, sub:[l.owner ? personName(l.owner) : '', l.active ? '' : '非表示'].filter(Boolean).join('・'),
        color:calColorOfId(l.colorId), off:!l.active, first:n === 0, last:n === ls.length - 1, open:()=>tmShow(calLabelEditView, l), move:d=>move(n, d)}))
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


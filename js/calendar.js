// 予定タブ：共有カレンダー（Googleカレンダー）の月のマス目と、その下の日別の一覧。予定の追加・編集・削除、ラベルの管理
// 予定の本体は Googleカレンダー（GAS の getCalendar で期間ごとに読む。書き込みは calendar）。ラベルは「予定ラベル」シート（起動時の getAll の calendarLabels）
// 期限のあるやること（js/reminder.js の todo.items）も、白抜きの丸でマスと一覧に重ねて出す。丸で完了、行のタップでやることの編集シート
// 月は ‹ › と左右のスワイプ（js/category-swipe.js）で変える。読み込みは表示中の月の前後1か月をまとめて取り、取った月は覚えておく
// 保存は返事を待たずに画面へ先に出し、失敗したら戻す（シートは閉じずに入力を残す）

const CAL_INFO = {title:'予定', sub:'日付をタップで一覧・長押しか＋で予定を追加'};
const CAL_LABEL_KEY = 'kurashilog.calLabel';   // 最後に使ったラベル
const CAL_AUTHOR_KEY = 'kurashilog.calAuthor'; // 最後に選んだ「入れた人」
const CAL_AUTHORS = ['れん', 'あず'];
const CAL_RECURRENCES = ['なし', '毎日', '毎週', '毎月', '毎年'];
const CAL_RECUR_OTHER = 'その他';
const CAL_RELOAD_MS = 60000; // タブを開いたとき、最後の読み込みからこれ以上たっていれば読み直す
const CAL_LONG_PRESS_MS = 500;
// マス目の大きさ（css/style.css の .cal-week の高さと合わせる）
const CAL_ROW_H = 62, CAL_HEAD_H = 30, CAL_LINE_H = 15;
const CAL_LINES = Math.floor((CAL_ROW_H - CAL_HEAD_H) / CAL_LINE_H); // 1日に出せる行の数
// Googleカレンダーの予定の色（colorId → 色と名前）。ラベルのない予定はカレンダーの色（グレー）
const CAL_COLORS = {
  1:['#7986CB', 'ラベンダー'], 2:['#33B679', 'セージ'], 3:['#8E24AA', 'ブドウ'], 4:['#E67C73', 'フラミンゴ'],
  5:['#F6BF26', 'バナナ'], 6:['#F4511E', 'ミカン'], 7:['#039BE5', 'ピーコック'], 8:['#616161', 'グラファイト'],
  9:['#3F51B5', 'ブルーベリー'], 10:['#0B8043', 'バジル'], 11:['#D50000', 'トマト'],
};
const CAL_NO_LABEL_COLOR = '#8A929C';
const CAL_DARK_TEXT = ['5']; // 帯の文字を暗くする色（明るい色）

// events：予定の id → 予定。loaded：読み込んだ月（"2026-11"）。pending：読み込み中の月 → Promise
const cal = {labels:[], events:new Map(), holidays:new Map(), loaded:new Set(), pending:new Map(),
  year:new Date().getFullYear(), month:new Date().getMonth(), sel:todayStr(), error:null, lastLoad:0, seq:0};

// ---------- 日付の小さな関数 ----------
const calPad = n=>String(n).padStart(2, '0');
function calKey(d){ return `${d.getFullYear()}-${calPad(d.getMonth() + 1)}-${calPad(d.getDate())}`; }
function calParse(ymd){ const [y, m, d] = ymd.slice(0, 10).split('-').map(Number); return new Date(y, m - 1, d); }
function calAdd(d, n){ const x = new Date(d); x.setDate(x.getDate() + n); return x; }
function calMonthKey(y, m){ const d = new Date(y, m, 1); return `${d.getFullYear()}-${calPad(d.getMonth() + 1)}`; }
function calMd(ymd){ const d = calParse(ymd); return `${d.getMonth() + 1}/${d.getDate()}（${CHORE_WEEKDAYS[d.getDay()]}）`; }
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
// 表示中の月の前後1か月のうち、まだ読んでいない月をまとめて読む
function calEnsure(){
  const keys = [-1, 0, 1].map(n=>calMonthKey(cal.year, cal.month + n));
  const missing = keys.filter(k=>!cal.loaded.has(k) && !cal.pending.has(k));
  if(!missing.length) return;
  const first = missing[0], last = missing[missing.length - 1];
  const from = `${first}-01`;
  const lastDate = calParse(`${last}-01`);
  const to = calKey(new Date(lastDate.getFullYear(), lastDate.getMonth() + 1, 0));
  // 間に読み込み済みの月があっても、まとめて1回で読む
  const span = keys.slice(keys.indexOf(first), keys.indexOf(last) + 1);
  calFetch(from, to, span);
}
function calFetch(from, to, keys){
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
// タブを開いたとき（main.js から呼ぶ）。開いているタブをもう一度押したら今日に戻る
function calTabShown(again){
  if(again) calGoToday();
  if(Date.now() - cal.lastLoad > CAL_RELOAD_MS && !cal.pending.size) calReloadVisible();
  else calEnsure();
  calRender();
  loadReminders(); // やることも重ねて出すので、やることタブと同じく読み直す
}
function calTabActive(){
  const b = document.querySelector('nav.tabbar button.active');
  return !!b && b.dataset.tab === 'cal';
}

// ---------- 月の移動 ----------
function calSetMonth(y, m){
  const d = new Date(y, m, 1);
  cal.year = d.getFullYear();
  cal.month = d.getMonth();
  const t = todayStr();
  cal.sel = t.slice(0, 7) === calMonthKey(cal.year, cal.month) ? t : `${calMonthKey(cal.year, cal.month)}-01`;
  calEnsure();
  calRender();
}
function calShiftMonth(dir){ calSetMonth(cal.year, cal.month + dir); }
function calGoToday(){ const d = new Date(); calSetMonth(d.getFullYear(), d.getMonth()); }

// ---------- その日の予定・やること ----------
function calEventsOn(k){
  return [...cal.events.values()].filter(ev=>calStartDay(ev) <= k && calEndDay(ev) >= k)
    .sort((a, b)=>(b.allDay - a.allDay) || a.start.localeCompare(b.start) || a.title.localeCompare(b.title, 'ja'));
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
    for(let n = 0; n < 62; n++){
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
const calScroll = document.getElementById('cal-scroll');

// やることが変わったとき（js/reminder.js の renderTodo から呼ぶ）
function calTodosChanged(){ calRender(); }

function calRender(){
  if(!calView) return;
  const first = new Date(cal.year, cal.month, 1);
  const gridStart = calAdd(first, -first.getDay());
  const gridEnd = calAdd(gridStart, 41);
  const todos = calTodoMap(calKey(gridStart), calKey(gridEnd));
  const mk = calMonthKey(cal.year, cal.month);

  const head = h('div', {class:'cal-head'},
    h('button', {type:'button', class:'cal-nav', 'aria-label':'前の月', onclick:()=>slideContent(-1, calMonthEl, ()=>calShiftMonth(-1))}, '‹'),
    h('div', {class:'cal-title'}, `${cal.year}年${cal.month + 1}月`),
    h('button', {type:'button', class:'cal-nav', 'aria-label':'次の月', onclick:()=>slideContent(1, calMonthEl, ()=>calShiftMonth(1))}, '›'),
    h('button', {type:'button', class:'edit-toggle cal-today', onclick:calGoToday}, '今日'),
    h('button', {type:'button', class:'edit-toggle', onclick:()=>openSheet('cal', calLabelsView)}, '管理'));
  const status = !cal.loaded.has(mk)
    ? (cal.pending.has(mk)
      ? h('p', {class:'cal-status'}, '予定を読み込み中…')
      : cal.error ? h('div', {class:'cal-status error'}, `予定を読めませんでした（${errMsg(cal.error)}）`,
        h('button', {type:'button', class:'text-btn', onclick:()=>{ cal.error = null; calEnsure(); }}, 'もう一度読み込む')) : '')
    : '';
  const month = h('div', {class:'cal-month', id:'cal-month'},
    h('div', {class:'cal-wd'}, CHORE_WEEKDAYS.map(w=>h('span', {}, w))),
    [...Array(6)].map((_, w)=>calWeekRow(calAdd(gridStart, w * 7), todos)));
  calView.replaceChildren(head, status, month, calDayView(todos.get(cal.sel) || []));
}
function calMonthEl(){ return document.getElementById('cal-month'); }

// 1週の行：終日・日をまたぐ予定は段（lane）に分けて帯で、時間のある予定とやることは空いている行に出す。入りきらない分は「+2」
function calWeekRow(ws, todos){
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
      if(lane >= CAL_LINES){ for(let c = c0; c <= c1; c++) hidden[c]++; return; }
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
    if(k === cal.sel) cell.classList.add('sel');
    cell.setAttribute('aria-label', calMd(k) + calHolidayName(k));
    cell.append(h('span', {class:'cal-dn'}, h('i', {}, String(d.getDate()))), h('span', {class:'cal-hn' + (calIsHoliday(k) ? '' : ' obs')}, calHolidayName(k)));
    const items = [
      ...events.filter(ev=>!calIsBar(ev) && calStartDay(ev) === k).sort((a, b)=>a.start.localeCompare(b.start)).map(ev=>({ev})),
      ...(todos.get(k) || []).map(t=>({t})),
    ];
    let line = 0, extra = hidden[i];
    const placed = []; // [{el, line}]
    items.forEach(it=>{
      while(occ[i].has(line)) line++;
      if(line >= CAL_LINES){ extra++; return; }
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
      const last = placed.find(p=>p.line === CAL_LINES - 1);
      let top = null;
      if(last){ last.el.remove(); extra++; top = last.line; }
      else if(!occ[i].has(CAL_LINES - 1)) top = CAL_LINES - 1;
      cell.append(top === null
        ? h('span', {class:'cal-more'}, `+${extra}`)
        : h('span', {class:'cal-item cal-more-line', style:`top:${CAL_HEAD_H + top * CAL_LINE_H}px`}, `+${extra}`));
    }
    calPressable(cell, k);
    row.append(cell);
  });
  return row;
}

// 日付のマス：タップで選ぶ、長押しでその日の予定の追加を開く
function calPressable(cell, k){
  let timer = 0, x0 = 0, y0 = 0, long = false;
  const clear = ()=>{ clearTimeout(timer); timer = 0; };
  cell.addEventListener('pointerdown', e=>{
    long = false;
    x0 = e.clientX; y0 = e.clientY;
    clear();
    timer = setTimeout(()=>{
      timer = 0;
      long = true;
      if(navigator.vibrate) navigator.vibrate(10);
      cal.sel = k;
      calRender();
      calOpenEvent(null, k);
    }, CAL_LONG_PRESS_MS);
  });
  cell.addEventListener('pointermove', e=>{ if(timer && Math.hypot(e.clientX - x0, e.clientY - y0) > 8) clear(); });
  ['pointerup', 'pointercancel', 'pointerleave'].forEach(ev=>cell.addEventListener(ev, clear));
  cell.addEventListener('contextmenu', e=>e.preventDefault());
  cell.addEventListener('click', ()=>{
    if(long){ long = false; return; }
    cal.sel = k;
    const d = calParse(k);
    // 前後の月の日をタップしたら、その月へ移る
    if(d.getMonth() !== cal.month || d.getFullYear() !== cal.year){
      const dir = d < new Date(cal.year, cal.month, 1) ? -1 : 1;
      slideContent(dir, calMonthEl, ()=>{ cal.year = d.getFullYear(); cal.month = d.getMonth(); cal.sel = k; calEnsure(); calRender(); });
      return;
    }
    calRender();
  });
}

// 選んだ日の一覧：予定（色の縦線・時刻・タイトル・入れた人）と、やること（丸で完了）
function calDayView(todos){
  const k = cal.sel;
  const events = calEventsOn(k);
  const out = h('div', {class:'cal-day'},
    h('div', {class:'cal-day-head'}, h('span', {}, calMd(k)), calHolidayName(k) ? h('small', {class:calIsHoliday(k) ? '' : 'obs'}, calHolidayName(k)) : ''));
  if(!events.length && !todos.length) out.append(h('p', {class:'empty-msg small'}, '予定はありません'));
  if(events.length){
    out.append(h('div', {class:'chore-month'}, h('span', {}, '予定')));
    events.forEach(ev=>out.append(calEventRow(ev, k)));
  }
  if(todos.length){
    out.append(h('div', {class:'chore-month'}, h('span', {}, 'やること')));
    todos.forEach(t=>out.append(calTodoRow(t)));
  }
  out.append(h('button', {type:'button', class:'text-btn cal-add-link', onclick:()=>calOpenEvent(null, k)}, '＋ 予定を追加'));
  return out;
}
function calEventRow(ev, k){
  const label = calLabelOf(ev);
  const multi = calEndDay(ev) > calStartDay(ev);
  let time, sub = [];
  if(ev.allDay) time = h('div', {class:'cal-ev-time'}, '終日');
  else {
    const s = calStartDay(ev) === k ? calTime(ev.start) : '';
    const e = calEndDay(ev) === k || !multi ? calTime(ev.end) : '';
    time = h('div', {class:'cal-ev-time'}, s || '〜', h('small', {}, e ? (s ? e : `${e}まで`) : ''));
  }
  if(multi) sub.push(`${calMd(calStartDay(ev))}〜${calMd(calEndDay(ev))}`);
  sub.push(label ? label.name : 'ラベルなし');
  if(ev.recurrence && ev.recurrence !== 'なし') sub.push(ev.recurrence === CAL_RECUR_OTHER ? 'くり返し' : ev.recurrence);
  if(ev.location) sub.push(ev.location);
  return h('button', {type:'button', class:'cal-ev-row' + (ev.saving ? ' saving' : ''), onclick:()=>{ if(!ev.saving) calOpenEvent(ev, k); }},
    h('span', {class:'cal-ev-line', style:`background:${calColorOf(ev)}`}),
    time,
    h('div', {class:'cal-ev-main'}, h('div', {class:'cal-ev-title'}, ev.title || '（タイトルなし）'), h('div', {class:'card-meta'}, sub.join(' ・ '))),
    h('span', {class:'cal-ev-by'}, ev.saving ? '保存中…' : ev.author));
}
// やることの行（やることタブの行と同じ見た目）。先の回は完了できない（行のタップで編集は開ける）
function calTodoRow({i, list, due, late, future}){
  const check = h('button', {type:'button', class:'todo-check', disabled:!!future, 'aria-label':'完了にする', onclick:()=>todoTapCheck(i, list)});
  const d = choreDueText(due, todoTimed(i));
  const meta = [];
  if(late) meta.push(h('span', {class:'exp expired'}, d.text));
  else if(todoTimed(i)) meta.push(`${due.getHours()}:${calPad(due.getMinutes())}`);
  meta.push(list.name);
  if(i.assignee) meta.push(personName(i.assignee));
  if(future) meta.push('くり返しの先の回');
  else if(i.cycle) meta.push(i.cycle);
  return h('div', {class:'todo-row cal-todo-row' + (future ? ' future' : '')}, check,
    h('div', {class:'todo-main', onclick:()=>openSheet('todo', tmTodoItemView, i, list)},
      h('div', {class:'todo-title'}, h('span', {}, i.title), i.qty ? h('span', {class:'todo-qty'}, todoQtyText(i.qty)) : ''),
      h('div', {class:'card-meta'}, meta.flatMap((m, n)=>n ? [' ・ ', m] : [m]))));
}

// ---------- 追加・編集のシート ----------
function calOpenEvent(ev, day){
  openSheet('cal', calEventView, ev, day || cal.sel || todayStr());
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

// ---------- 右下の＋と、左右のスワイプ ----------
const calFab = h('button', {type:'button', class:'fab', 'aria-label':'予定を追加', onclick:()=>calOpenEvent(null, cal.sel)}, '＋');
document.getElementById('cal-panel').append(calFab);
createCategorySwipe(calScroll, {
  canStart:()=>true,
  target:calMonthEl,
  canStep:()=>true,
  step:dir=>calShiftMonth(dir),
});
calRender();

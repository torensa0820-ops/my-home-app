// きょうタブ：今日の夕飯・確認待ち・今日のやること・予定・クーポン・早めに使う物を1画面にまとめる
// 「すべて見る」で、やること（家事型のリスト）の全部を右から重ねて開く（js/nav-stack.js。戻るボタンか、左端からのスワイプで戻る）
// ここで読み込むデータはない。ほかのファイルが読んだものを使い、変わるたびに描き直す

const TODO_FILTER_KEY = 'kurashilog.todoFilter';
// filter：「すべて見る」で選んでいるリストの id（空なら「すべて」）。noDueOpen・doneOpen：折りたたみを開いているか
const todayState = {filter:calLoadPref(TODO_FILTER_KEY), noDueOpen:false, doneOpen:false, day:''};
const todayPage = makePage('today-page');
let todoAllPage = null; // 開いている「すべて見る」（開いていなければ null）
todayPage.top.classList.add('orange');
const todayStack = createNavStack(document.getElementById('today-view'), todayPage.el, {onPop:()=>{ todoAllPage = null; renderToday(); }});

function todayTabShown(again){
  if(again){
    if(todayStack.depth() > 1) todayStack.pop(); else todayPage.body.scrollTop = 0;
  }
  calEnsure();
  mealTabShown();
  loadReminders();
}

// ---------- きょう ----------
function renderToday(){ navRender(todayStack, drawToday); }
function drawToday(){
  const k = todayStr();
  const d = new Date();
  todayPage.top.replaceChildren(pageHeader(`${d.getMonth() + 1}月${d.getDate()}日 ${CHORE_WEEKDAYS[d.getDay()]}曜`), todayDinner(k) || '');
  const wait = bootView();
  if(wait){ todayPage.body.replaceChildren(wait); return; }
  todayPage.body.replaceChildren(inboxButton() || '', ...todayTodos(), ...todayEvents(k), ...todayCoupons(), ...todayStock());
}
// 今日の夕飯。買い物リストに入れた材料がまだ残っていれば「〜を買う」、足りないかもしれない具材があればその名前も出す
function todayDinner(k){
  if(boot.state !== 'ok' || !meal.ready) return null;
  const rows = mealsOn(k).map(m=>{
    const buy = mealShopItems(m)[0];
    const missing = splitTags(m.missing);
    return h('div', {class:'dinner-row'},
      h('button', {type:'button', class:'dinner-main', onclick:()=>openSheet('cal', mealEditView, m)},
        h('small', {}, '今日の夕飯'), h('b', {}, mealName(m)),
        missing.length ? h('small', {}, `足りないかも：${missing.join('、')}`) : ''),
      buy ? h('button', {type:'button', class:'text-btn', onclick:()=>{ shopSelect(buy.listId); goTab('shop'); }}, `${buy.title}を買う`) : '');
  });
  if(!rows.length) rows.push(h('button', {type:'button', class:'dinner-row dinner-main', onclick:()=>openSheet('cal', mealAddView, k)},
    h('small', {}, '今日の夕飯'), h('b', {}, '＋ 夕飯')));
  return h('div', {class:'dinner-card'}, icon('pot', 30), h('div', {class:'dinner-list'}, rows));
}
// 今日までのやること（買い物の品目も、期限が今日までなら出す）と、期限なしの折りたたみ
function todayTodos(){
  const chores = todoListsOfKind('家事');
  const rows = [], noDue = [];
  [...chores, ...todoListsOfKind('買い物')].forEach(l=>todoItemsOf(l).forEach(i=>{
    const x = todoShown(i), due = todoDue(x);
    if(!todoIsOpen(x)) return;
    if(due){ if(due < todoTomorrow()) rows.push([i, l]); }
    else if(l.kind === '家事') noDue.push([i, l]);
  }));
  const byDue = (a, b)=>todoByDue(a[0], b[0]);
  const row = ([i, l])=>todoItemRow(i, l, {listName:l.kind === '買い物'});
  const total = chores.reduce((n, l)=>n + todoItemsOf(l).filter(i=>todoIsOpen(i) || todoIsLater(i)).length, 0);
  const left = noDue.filter(([i])=>!todo.fresh.has(i.id)).length;
  return [
    sectionHead('やること', h('button', {type:'button', class:'text-btn', onclick:openTodoAll}, `すべて見る ${total}件`)),
    ...(rows.length ? rows.sort(byDue).map(row) : [h('p', {class:'empty-msg small'}, '今日までのやることはありません')]),
    noDue.length ? todoFold(`期限なし ${left}件`, todayState, 'noDueOpen', noDue.sort(byDue).map(row)) : '',
  ];
}
function todayEvents(k){
  const evs = calEventsByDay(k, k).get(k) || [];
  const mk = k.slice(0, 7);
  const rows = evs.map(ev=>{
    const el = calListEvent(ev, k);
    return h('button', {type:'button', class:'line-row', onclick:()=>el._open()}, el);
  });
  const none = cal.loaded.has(mk) ? h('p', {class:'empty-msg small'}, '予定なし')
    : cal.error && !cal.pending.has(mk) ? calErrorStatus() : h('p', {class:'empty-msg small'}, '予定を読み込み中…');
  return [sectionHead('予定'), ...(rows.length ? rows : [none])];
}
// くり返しの日が今日のクーポンと、いま使えて期限が3日以内のクーポン
function todayCoupons(){
  const cs = sortedCoupons().filter(c=>['soon', 'urgent'].includes(couponState(c).cls));
  if(!cs.length) return [];
  return [sectionHead('今日使えるクーポン'), ...cs.map(c=>h('button', {type:'button', class:'line-row', onclick:()=>{ goTab('shop'); openCouponPage(); }},
    h('span', {class:'main'}, h('span', {class:'t1'}, c.title || 'クーポン'), h('span', {class:'t2'}, c.store || '店名不明')),
    h('span', {class:'right'}, couponState(c).label)))];
}
// 期限が3日以内か、過ぎた物
function todayStock(){
  const rows = groupStock().flatMap(g=>g.lots.filter(l=>Number(l.stock) > 0 && expInfo(l).cls).map(l=>({g, l})))
    .sort((a, b)=>toDateInputValue(a.l.expirationDate).localeCompare(toDateInputValue(b.l.expirationDate)));
  if(!rows.length) return [];
  return [sectionHead('早めに使う'), ...rows.map(({g, l})=>h('button', {type:'button', class:'line-row', onclick:()=>openItemEditor(g)},
    h('span', {class:'main'}, h('span', {class:'t1'}, `${[g.name, lotSize(l)].filter(Boolean).join(' ')} ${Number(l.stock)}個`)),
    h('span', {class:'right exp ' + expInfo(l).cls}, expInfo(l).label)))];
}
// 開いたまま日付が変わっていたら描き直す
document.addEventListener('visibilitychange', ()=>{ if(!document.hidden && todayState.day !== todayStr()){ todayState.day = todayStr(); renderTodo(); } });
todayState.day = todayStr();

// ---------- やること（すべて見る） ----------
function openTodoAll(){
  if(todayStack.busy() || todayStack.depth() > 1) return;
  todoAllPage = makePage();
  renderTodoAll();
  todayStack.push(todoAllPage.el);
}
function todoFilterList(){ return todoListsOfKind('家事').find(l=>String(l.id) === todayState.filter) || null; }
function setTodoFilter(id){
  todayState.filter = id;
  calSavePref(TODO_FILTER_KEY, id);
  renderTodoAll();
  todoAllPage.body.scrollTop = 0;
}
function renderTodoAll(){
  if(!todoAllPage) return;
  const lists = todoListsOfKind('家事');
  const cur = todoFilterList();
  const items = (cur ? [cur] : lists).flatMap(l=>todoItemsOf(l).map(i=>[i, l]));
  const count = l=>todoItemsOf(l).filter(i=>todoIsOpen(i) || todoIsLater(i)).length;
  const chip = (id, label, n, color = '')=>h('button', {type:'button', class:'chip' + ((cur ? String(cur.id) : '') === id ? ' on' : ''), onclick:()=>setTodoFilter(id)},
    color ? h('span', {class:'todo-dot', style:`background:${color}`}) : '', `${label} ${n}`);
  const chips = h('div', {class:'x-scroll todo-filter'}, chip('', 'すべて', lists.reduce((n, l)=>n + count(l), 0)), lists.map(l=>chip(String(l.id), l.name, count(l), l.color)));
  todoAllPage.top.replaceChildren(
    pageHeader('やること', {back:{label:'きょうに戻る', run:()=>todayStack.pop()},
      right:lists.length ? [headAdd('追加', ()=>openSheet('todo', tmTodoItemView, null, cur || lists[0]))] : []}), chips);
  showSelected(chips);

  const box = h('div', {class:'todo-all'});
  const shown = items.map(([i, l])=>({i, l, x:todoShown(i)})).sort((a, b)=>todoByDue(a.i, b.i));
  const open = shown.filter(r=>todoIsOpen(r.x));
  const row = r=>todoItemRow(r.i, r.l, {listName:!cur});
  [['今日まで', open.filter(r=>todoDue(r.x) && todoDue(r.x) < todoTomorrow())],
    ['期限なし', open.filter(r=>!todoDue(r.x))],
    ['今後の予定', shown.filter(r=>(todoIsOpen(r.x) && todoDue(r.x) && todoDue(r.x) >= todoTomorrow()) || todoIsLater(r.x))],
  ].forEach(([title, rows])=>{ if(rows.length) box.append(sectionHead(title), ...rows.map(row)); });
  if(!box.childNodes.length) box.append(h('p', {class:'empty-msg'}, lists.length ? 'やることはありません' : 'リストはまだありません'));
  const done = (cur ? [cur] : lists).flatMap(l=>todoDoneEntries(l).map(e=>({...e, l}))).sort((a, b)=>b.when - a.when);
  if(done.length) box.append(todoFold(`完了 ${done.length}件`, todayState, 'doneOpen', done.map(({i, l})=>todoItemRow(i, l, {done:true, listName:!cur}))));
  todoAllPage.body.replaceChildren(box);
}
// 横に並べたボタンのうち、選んでいるものがはみ出していれば、その行だけを横にずらして見せる
function showSelected(row){
  requestAnimationFrame(()=>{
    const on = row.querySelector('.on');
    if(!on || !row.isConnected) return;
    const r = on.getBoundingClientRect(), w = row.getBoundingClientRect();
    if(r.left < w.left || r.right > w.right) row.scrollLeft += r.left - w.left - 20;
  });
}
// 左右のスワイプで、絞り込みを隣に変える
function todoStep(dir){
  const ids = ['', ...todoListsOfKind('家事').map(l=>String(l.id))];
  const cur = todoFilterList();
  return ids[ids.indexOf(cur ? String(cur.id) : '') + dir];
}
createCategorySwipe(document.getElementById('today-view'), {
  canStart:()=>!!todoAllPage && !todayStack.busy(),
  target:()=>todoAllPage.body.querySelector('.todo-all'),
  canStep:dir=>todoStep(dir) !== undefined,
  step:dir=>setTodoFilter(todoStep(dir)),
});

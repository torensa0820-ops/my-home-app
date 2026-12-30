// やること・買う物：データの読み込みと判定、1件の行、追加・完了・取り消し、編集シート、リストとカテゴリの管理
// 画面は js/today.js（きょう・やることの「すべて見る」）と js/shop.js（買い物）が、ここの部品を使って描く
// カテゴリは type（家事 / 買い物）を持ち、中のリストの動き（店・在庫とのつながり）を決める。リストの kind はカテゴリの type と同じ
// データは GAS の getReminders（起動時は getAll にまとめて取得）。タブを開くたびに読み込み直す（5分ごとの処理や在庫の変更で行が増えるため）
// 完了・取り消しはすぐ画面に反映し、失敗したら元に戻して読み込み直す
// 周期の入力欄は js/rule-editor.js、周期の計算は gas/chore-rule.js（GAS と共通）

// fresh：いま完了にした行の id → {prev：完了する前の内容, undo：取り消す関数}。TODO_UNDO_MS のあいだは、元の場所にチェックの付いた形で残す
// server：id → GAS にある内容（くり返しを完了にするとき、古い内容を見ていないかを GAS が比べるのに使う）
// queue：id → 送っている途中の書き込み（同じ品目の操作は、前の返事を待ってから順に送る）。ops：送っている数、idle：0 になるのを待っている関数
const todo = {categories:[], lists:[], items:[], sale:{items:{}, verdicts:{}}, fresh:new Map(), loaded:false,
  server:new Map(), queue:new Map(), ops:0, idle:[]};
// カテゴリの種類（値はリストの kind と同じ）と、選ぶときの説明
const TODO_TYPES = [['家事', 'やること型', '期限・くり返し・担当で管理する'], ['買い物', '買い物型', '店ごとのリスト。クーポンや在庫とつながる']];
const TODO_ASSIGNEES = ['本人', '彼女'];
const TODO_COLORS = ['#E2BC7A', '#9DCBA4', '#9DBBDF', '#EE9F94', '#C9A6E4']; // リストの色の候補（空なら --chore）
const TODO_UNDO_MS = 5000; // 完了した直後に「取り消す」を出す時間
const TODO_CHORE_DONE_DAYS = 3; // 家事の完了を「完了」に出す日数（買い物は完了した翌日まで）

// 読み直し。書き込みが終わってから読み、読んでいる間に書き込みがあれば、その返事は古いので読み直す（js/common.js の freshReader）
const todoReader = freshReader(()=>getFromGas('action=getReminders'), async()=>{ while(todo.ops) await new Promise(r=>todo.idle.push(r)); });
// preloaded：起動時にまとめて取得したデータ（あれば通信しない）。ver：その取得を始めたときの todoReader.version()
function loadReminders(preloaded, ver){
  if(!preloaded) return todoReader.read().then(d=>{ if(d) todoApply(d); }).catch(todoShowLoadError);
  const old = todoReader.version() !== ver; // 起動の読み込みを待つ間に、リストやカテゴリを作った
  const made = old ? {lists:todo.lists, categories:todo.categories} : {lists:[], categories:[]};
  const add = (rows, more)=>[...(rows || []), ...more.filter(x=>!(rows || []).some(r=>String(r.id) === String(x.id)))];
  todoApply({...preloaded, lists:add(preloaded.lists, made.lists), categories:add(preloaded.categories, made.categories)});
  return old ? loadReminders() : Promise.resolve();
}
// 読み込んだデータに入れ替える。開いている編集シートが見ている行は、同じオブジェクトのまま中身を新しくする（献立の mealApply と同じ）
function todoApply(d){
  const merge = (old, rows)=>{
    const byId = new Map(old.map(x=>[String(x.id), x]));
    return (rows || []).map(x=>Object.assign(byId.get(String(x.id)) || {}, x));
  };
  todo.categories = merge(todo.categories, d.categories);
  todo.lists = merge(todo.lists, d.lists);
  todo.items = merge(todo.items, d.items);
  todo.server = new Map((d.items || []).map(x=>[String(x.id), {...x}]));
  todo.sale = d.sale || {items:{}, verdicts:{}};
  todo.loaded = true;
  renderTodo();
}
// 読み込み直しに失敗したとき。表示中のデータを残して知らせだけ出す（起動時の失敗は js/main.js の loadAll が画面に出す）
function todoShowLoadError(err){ toastError(errMsg(err)); }

// ---------- 書き込み ----------
// やること・リスト・カテゴリを変える通信（run）の間は、読み込みの返事を画面に入れない
function todoTrack(run){
  todo.ops++;
  todoReader.changed();
  return run().finally(()=>{
    todo.ops--;
    todoReader.changed();
    if(!todo.ops) todo.idle.splice(0).forEach(r=>r());
  });
}
// GAS に書き込む。id：やることの行の id（渡すと、同じ行の前の書き込みを待ってから送る）。payload は、送る直前に作る関数でもよい
function todoPost(payload, id = ''){
  const key = String(id);
  const send = async()=>{
    const res = await postToGas(typeof payload === 'function' ? payload() : payload);
    if(res.status === 'success' && res.item) todo.server.set(String(res.item.id), {...res.item});
    return res;
  };
  if(!key) return todoTrack(send);
  const done = ()=>{ if(todo.queue.get(key) === tail) todo.queue.delete(key); };
  const p = todoTrack(()=>(todo.queue.get(key) || Promise.resolve()).then(send).finally(done));
  const tail = p.catch(()=>{});
  todo.queue.set(key, tail);
  return p;
}
// GAS の返事を画面の行に入れる（同じ行に続けて書き込んでいるときは、最後の返事だけ）
function todoTake(i, saved){ if(!todo.queue.has(String(i.id))) Object.assign(todoNow(i), saved); }

// ---------- 小さな関数 ----------
const todoBySort = (a, b)=>(Number(a.sortOrder) || 0) - (Number(b.sortOrder) || 0);
function todoListOf(id){ return todo.lists.find(l=>String(l.id) === String(id)); }
function todoTypeLabel(type){ return (TODO_TYPES.find(([t])=>t === type) || [, type])[1]; }

// ---------- カテゴリ ----------
function todoCategories(){ return [...todo.categories].sort(todoBySort); }
// リストの入っているカテゴリ。categoryId がまだないリスト（setupReminderCategories の前に作ったものなど）は、種類が同じ最初のカテゴリに出す
function todoCategoryOfList(l){
  const cs = todoCategories();
  return cs.find(c=>String(c.id) === String(l.categoryId)) || cs.find(c=>c.type === l.kind) || null;
}
// カテゴリのリスト（all なら非表示のリストも）。カテゴリがまだなければ全リスト
function todoListsIn(c, all = false){
  return todo.lists.filter(l=>(all || l.active) && (!c || todoCategoryOfList(l) === c)).sort(todoBySort);
}
// 種類（家事 / 買い物）ごとの、表示中のリスト（カテゴリの並び順 → リストの並び順）
function todoListsOfKind(kind){
  const cs = todoCategories();
  const rank = l=>cs.indexOf(todoCategoryOfList(l));
  return todo.lists.filter(l=>l.active && l.kind === kind).sort((a, b)=>rank(a) - rank(b) || todoBySort(a, b));
}
// 画面での分け方に使う内容（いま完了にした行は、完了する前の内容で同じ場所に残す）
function todoShown(i){ const f = todo.fresh.get(i.id); return f ? {...i, ...f.prev} : i; }
function todoOpenCount(list){ return todoItemsOf(list).filter(todoIsOpen).length; }
const todoByDue = (a, b)=>(todoDue(todoShown(a)) || Infinity) - (todoDue(todoShown(b)) || Infinity) || String(a.createdAt || '').localeCompare(String(b.createdAt || ''));
function todoItemsOf(list){ return todo.items.filter(i=>String(i.listId) === String(list.id)); }
function todoRule(i){ return choreParseRule(i.rule); }
function todoDue(i){ return i.nextDue ? new Date(i.nextDue) : null; }
// 時刻を指定した行か（くり返しは rule.time。くり返しなしは期限が 0:00 ちょうどでなければ時刻あり。GAS と同じ）
function todoTimed(i){
  const r = todoRule(i);
  if(r) return !!r.time;
  const d = todoDue(i);
  return !!d && (d.getHours() !== 0 || d.getMinutes() !== 0);
}
function todoTomorrow(){ const d = choreDayStart(new Date()); d.setDate(d.getDate() + 1); return d; }
// まだ終わっていない：くり返しなしは status が空のもの、くり返しは今日までに期限が来たもの
function todoIsOpen(i){
  if(String(i.status || '') !== '') return false;
  if(!todoRule(i)) return true;
  const d = todoDue(i);
  return !!d && d < todoTomorrow();
}
// 先の予定のくり返し（件数には数えない）
function todoIsLater(i){ return String(i.status || '') === '' && !!todoRule(i) && !todoIsOpen(i); }
// 完了の欄に出すか：買い物は完了した翌日まで、家事は完了から3日
function todoDoneVisible(list, when){
  if(list.kind === '買い物') return choreDiffDays(new Date(), when) <= 1;
  return Date.now() - when.getTime() <= TODO_CHORE_DONE_DAYS * 86400000;
}
// 完了の欄：くり返しなしは status=done、くり返しは lastDone。新しい順
function todoDoneEntries(list){
  return todoItemsOf(list).filter(i=>!todo.fresh.has(i.id)).map(i=>{
    const when = todoRule(i) ? (i.lastDone ? new Date(i.lastDone) : null) : (i.status === 'done' && i.doneAt ? new Date(i.doneAt) : null);
    return when && !isNaN(when) && todoDoneVisible(list, when) ? {i, when} : null;
  }).filter(Boolean).sort((a, b)=>b.when - a.when);
}
function todoWhenText(d){
  return `${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2,'0')}`;
}
function todoQtyText(qty){
  const q = normText(qty);
  return !q ? '' : /^\d+$/.test(q) ? `×${q}` : q;
}
// その店の、いま使えるクーポン（未使用で、使える期間内）。店名の合わせ方は gas/shared.js の storeKey（GAS と共通）
function todoStoreCoupons(list){
  const aliases = storeAliases(list.store);
  if(!aliases.length) return [];
  return couponList.filter(c=>{
    if(String(c.status || '') !== '' || !aliases.includes(storeKey(c.store))) return false;
    const from = toDateInputValue(c.validFrom), until = toDateInputValue(c.validUntil);
    return (!from || daysFromToday(from) <= 0) && (!until || daysFromToday(until) >= 0);
  });
}
// 在庫の商品名（正規化したもの）→ 商品のまとまり（js/stock.js の groupStock）
function todoStockMap(){
  const map = new Map();
  groupStock().forEach(g=>map.set(normText(g.name), g));
  return map;
}

// ---------- 描画 ----------
// やることが変わったとき：買い物・すべて見る・予定と、きょう（calRender の中で描く）を描き直す
function renderTodo(){
  renderShop();
  navRender(todayStack, renderTodoAll);
  calRender();
}

// 1件の行：チェック（行のどこを押しても付け外し）・名前・個数・期限・印。右の「›」で編集
// opts.done：完了の欄の行。opts.listName：リストの名前も出す。opts.stock：在庫（todoStockMap。買い物のときだけ）
function todoItemRow(i, list, {done = false, listName = false, stock = null} = {}){
  const fresh = todo.fresh.get(i.id);
  const x = todoShown(i);
  const on = done || !!fresh;
  const rule = todoRule(x);
  const auto = done && i.doneBy === '自動';
  // 完了の欄：くり返しなしは押すと取り消す。くり返し（前の予定が分からない）と自動で完了したもの（在庫が足りている）は押せない
  const fixed = done && (!!rule || auto);
  const parts = [];
  let cls = '';
  if(done){
    if(rule){
      parts.push(`完了 ${todoWhenText(new Date(i.lastDone))}`);
      if(todoDue(i)) parts.push(`次回 ${choreDueText(todoDue(i), todoTimed(i)).text}`);
    } else {
      parts.push(auto ? '在庫が足りたので自動で完了' : `完了 ${todoWhenText(new Date(i.doneAt))}`);
    }
  } else {
    const due = todoDue(x);
    if(due){ const d = choreDueText(due, todoTimed(x)); parts.push(h('span', {class:'exp ' + d.cls}, d.text)); }
    else if(rule) parts.push('該当する日がありません');
  }
  if(listName) parts.push(list.name);
  if(!done && i.cycle) parts.push(i.cycle);
  if(i.assignee) parts.push(personName(i.assignee));
  if(stock && !done) todoShopMarks(i, stock).forEach(([text, c])=>parts.push(h('span', {class:c}, text)));
  // メモは別の行で、2行まで（改行は空白にして詰める。全文は編集シートで読む）
  const memo = String(i.memo || '').replace(/\s*[\r\n]+\s*/g, ' ').trim();
  const toggle = ()=>fresh ? fresh.undo() : done ? todoReopen(i) : todoTapCheck(i, list);
  const check = h('input', {type:'checkbox', checked:on, disabled:fixed, 'aria-label':`${i.title}（${on ? '完了を取り消す' : '完了にする'}）`,
    onclick:e=>{ e.preventDefault(); e.stopPropagation(); toggle(); }}); // 付け外しは描き直しで見せる
  return h('div', {class:'todo-row' + (on ? ' done' : '')},
    h('div', {class:'todo-tap', onclick:()=>{ if(!fixed) toggle(); }}, check,
      h('div', {class:'todo-main'},
        h('div', {class:'todo-title'}, i.title),
        parts.length ? h('div', {class:'todo-sub'}, parts.flatMap((m, n)=>n ? ['・', m] : [m])) : '',
        memo ? h('div', {class:'todo-memo'}, memo) : ''),
      i.qty ? h('span', {class:'todo-qty'}, todoQtyText(i.qty)) : ''),
    h('button', {type:'button', class:'todo-edit', 'aria-label':`${i.title}を編集`, onclick:()=>openSheet('todo', tmTodoItemView, i, list)}, icon('right', 16)));
}
// 折りたたみ（完了・期限なしなど）。state[key] に開いているかを覚えておき、描き直しても開いたままにする
function todoFold(label, state, key, rows){
  const box = h('details', {class:'fold', ontoggle:e=>{ state[key] = e.target.open; }}, h('summary', {}, label), rows);
  box.open = !!state[key];
  return box;
}
// 買い物の品目の印：在庫の数・セールチェックの判定・1回に買う上限
function todoShopMarks(i, stock){
  const marks = [];
  const g = i.stockItemName ? stock.get(normText(i.stockItemName)) : null;
  if(g){
    const total = stockTotal(g);
    marks.push([`在庫${total}`, total === 0 ? 'warn' : '']);
    if(total && g.reorderAt !== '') marks.push([`${g.reorderAt}個以下で買う`, '']);
  }
  const key = normText(i.stockItemName || i.title);
  const verdict = todo.sale.verdicts[key];
  if(verdict === '待ち') marks.push(['セール待ち', '']);
  if(verdict === '買い') marks.push(['ネットで買い', 'strong']);
  const item = todo.sale.items[key];
  if(item && item.pack) marks.push([item.pack, '']);
  return marks;
}

// ---------- 追加 ----------
// 名前だけですぐに追加する（個数・期限などは編集シートで）
// input：入れた欄。失敗したら文字を戻す
function todoQuickAdd(list, input){
  const title = normText(input.value);
  if(!title) return;
  input.value = '';
  todoPost({type:'reminder', action:'add', listId:list.id, title})
    .then(res=>{
      if(res.status !== 'success') throw new Error(res.message || '追加に失敗しました');
      todo.items.push(res.item);
      renderTodo();
    })
    .catch(err=>{
      toastError(errMsg(err));
      if(!input.value) input.value = title; // ほかの文字を入れ始めていなければ戻す
    });
}

// ---------- 完了・取り消し ----------
// 在庫に足すか聞くリスト（askStock）では、くり返しでない品目をチェックしたときに個数を聞く
function todoTapCheck(i, list){
  if(list.askStock && !todoRule(i)){ openSheet('todo', tmTodoAskStockView, i, list); return; }
  todoComplete(i, null);
}
// 画面をすぐ完了にして GAS に送る。下に「取り消す」を出す
// stockQty：在庫に足す個数（足さないなら null）
const todoNow = i=>todo.items.find(x=>x.id === i.id) || i; // 読み込み直しで行が作り直されていても、今の行を使う
function todoComplete(i, stockQty){
  const prev = {status:i.status, doneAt:i.doneAt, doneBy:i.doneBy, lastDone:i.lastDone, nextDue:i.nextDue, notifiedFor:i.notifiedFor};
  const rule = todoRule(i);
  const now = new Date();
  if(rule){
    const next = choreNextAfterDone(rule, now, todoDue(i));
    Object.assign(i, {lastDone:now.toISOString(), nextDue:next ? next.toISOString() : ''});
  } else {
    Object.assign(i, {status:'done', doneAt:now.toISOString(), doneBy:'アプリ'});
  }
  const undo = ()=>{
    todo.fresh.delete(i.id);
    hideTodoUndo();
    renderTodo();
    req.then(ok=>{ if(ok) todoUndo(todoNow(i), prev, stockQty); });
  };
  todo.fresh.set(i.id, {prev, undo});
  setTimeout(()=>{ const f = todo.fresh.get(i.id); if(f && f.undo === undo){ todo.fresh.delete(i.id); renderTodo(); } }, TODO_UNDO_MS);
  renderTodo();
  const req = todoPost(()=>{
    // 続けて操作したときも、戻す内容と比べる lastDone は GAS にある値にする
    const saved = todo.server.get(String(i.id));
    if(rule && saved) Object.assign(prev, {lastDone:saved.lastDone, nextDue:saved.nextDue, notifiedFor:saved.notifiedFor});
    return {type:'reminder', action:'done', id:i.id, addStock:stockQty || undefined, lastDoneWas:prev.lastDone || ''};
  }, i.id)
    .then(res=>{
      if(res.status !== 'success') throw new Error(res.message || '更新に失敗しました');
      todoTake(i, res.item);
      renderTodo();
      if(stockQty) loadStock();
      return true;
    })
    .catch(err=>{
      todo.fresh.delete(i.id);
      Object.assign(todoNow(i), prev);
      renderTodo();
      hideTodoUndo();
      toastError(errMsg(err));
      loadReminders(); // 時間切れでも GAS 側では完了済みのことがあるため、実際の状態に合わせる
      return false;
    });
  const next = rule && todoDue(i) ? `。次回：${choreDueText(todoDue(i), !!rule.time).text}` : '';
  showTodoUndo(`「${i.title}」を完了${stockQty ? `（在庫に${stockQty}個）` : ''}${next}`, undo, 'wrap');
}
// 完了を取り消す（くり返しは完了する前の lastDone・nextDue に戻す。在庫に足した分は減らす）
function todoUndo(i, prev, stockQty){
  const rule = todoRule(i);
  const cur = {...i};
  Object.assign(i, rule ? {lastDone:prev.lastDone, nextDue:prev.nextDue, notifiedFor:prev.notifiedFor} : {status:'', doneAt:'', doneBy:''});
  renderTodo();
  todoPost({type:'reminder', action:'undo', id:i.id, removeStock:stockQty || undefined,
    prev:rule ? {lastDone:prev.lastDone || '', nextDue:prev.nextDue || '', notifiedFor:prev.notifiedFor || ''} : undefined}, i.id)
    .then(res=>{
      if(res.status !== 'success') throw new Error(res.message || '取り消せませんでした');
      todoTake(i, res.item);
      renderTodo();
      if(stockQty) loadStock();
      toast('取り消しました');
    })
    .catch(err=>{ Object.assign(i, cur); renderTodo(); toastError(errMsg(err)); loadReminders(); });
}
// 完了の欄の丸を押したとき（くり返しなしだけ）：まだの状態に戻す
function todoReopen(i){ todoUndo(i, null, null); }

// 「取り消す」の帯（タブバーかシートの下のボタンの上に TODO_UNDO_MS のあいだ出す）
const todoUndoBar = h('div', {id:'undo-bar', role:'status'});
document.body.append(todoUndoBar);
// cls：帯に付けるクラス。wrap＝長い文を省略せずに折り返す、warn＝目立たせる知らせ（献立で、材料の期限を過ぎる日を選んだときなど）
function showTodoUndo(text, onUndo, cls = ''){
  clearTimeout(showTodoUndo._t);
  hideToast();
  todoUndoBar.className = cls;
  todoUndoBar.replaceChildren(h('span', {}, text), h('button', {type:'button', onclick:()=>{ hideTodoUndo(); onUndo(); }}, '取り消す'));
  todoUndoBar.classList.add('show');
  showTodoUndo._t = setTimeout(hideTodoUndo, TODO_UNDO_MS);
}
function hideTodoUndo(){
  clearTimeout(showTodoUndo._t);
  todoUndoBar.classList.remove('show');
}

// 在庫に足すか聞く（askStock のリスト）
function tmTodoAskStockView(i, list){
  tmTitle.textContent = '在庫に足す？';
  const name = i.stockItemName || i.title;
  const count = numberStepper(parseInt(normText(i.qty), 10) || 1, '足す個数');
  const qty = count.input;
  tmBody.append(
    h('p', {class:'tm-lead'}, `「${i.title}」を完了にします。在庫の「${name}」に足しますか？`),
    field('足す個数', count.el),
    h('p', {class:'tm-note'}, '在庫の登録と同じく、賞味期限なしの分に足します。レシートを撮る物は、夜の自動追加と二重にならないよう「足さずに完了」を選んでください。'));
  tmFoot.append(h('div', {class:'tm-pair'},
    h('button', {type:'button', class:'cancel-btn', onclick:()=>{ closeSheet(); todoComplete(i, null); }}, '足さずに完了'),
    h('button', {type:'button', class:'tm-btn', onclick:()=>{
      const n = Number(qty.value);
      if(!(n > 0) || Math.floor(n) !== n){ toastError('個数は1以上の整数で入れてください'); return; }
      closeSheet();
      todoComplete(i, n);
    }}, '足して完了')));
}
tmTodoAskStockView.short = true;

// ---------- 追加・編集のシート ----------
// i：編集する行（追加なら null）、list：入れるリスト。draft：名前の欄に最初に入れておく文字、onAdded：追加できたら呼ぶ
function tmTodoItemView(i, list, {draft = '', onAdded = null} = {}){
  tmTitle.textContent = i ? '編集' : '追加';
  // 名前は1行の文字列（Enter で改行しない）。長いと折り返して欄が伸びる。メモは改行でき、12行を超えたら欄の中でスクロール
  const title = autoGrow(h('textarea', {value:i ? i.title : draft, enterKeyHint:'done'}), {minRows:1, singleLine:true});
  const qty = h('input', {type:'text', value:i ? (i.qty ?? '') : '', placeholder:'例：2 ／ 2袋'});
  const memo = autoGrow(h('textarea', {value:i ? (i.memo || '') : ''}), {minRows:3, maxRows:12});
  // 移す先のリスト（カテゴリごとにまとめる。非表示のリストも、今入っているリストなら出す）
  const listOption = l=>h('option', {value:String(l.id)}, l.name);
  const movable = l=>l.active || String(l.id) === String(list.id);
  const cs = todoCategories();
  const listSel = h('select', {}, cs.length
    ? cs.map(c=>todoListsIn(c, true).filter(movable)).map((ls, n)=>ls.length ? h('optgroup', {label:cs[n].name}, ls.map(listOption)) : '')
    : todo.lists.filter(movable).sort(todoBySort).map(listOption));
  listSel.value = String(list.id);
  // 担当（なし・本人・彼女。画面では れん・あず と出す）
  let assignee = i ? (i.assignee || '') : '';
  const assigneeSeg = h('div', {class:'seg'}, ['', ...TODO_ASSIGNEES].map(a=>h('button', {type:'button', class:a === assignee ? 'on' : '', onclick:e=>{
    assignee = a;
    assigneeSeg.querySelectorAll('button').forEach(b=>b.classList.toggle('on', b === e.currentTarget));
  }}, a ? personName(a) : 'なし')));
  // 期限：期限なし・1回だけ（日付と、任意で時刻）・くり返す（周期の入力欄）
  const rule = i ? todoRule(i) : null;
  const due = i && !rule ? todoDue(i) : null;
  let mode = rule ? 'repeat' : due ? 'once' : 'none';
  const pad = n=>String(n).padStart(2, '0');
  const date = h('input', {type:'date', value:due ? `${due.getFullYear()}-${pad(due.getMonth() + 1)}-${pad(due.getDate())}` : todayStr()});
  const time = h('input', {type:'time', value:due && todoTimed(i) ? `${pad(due.getHours())}:${pad(due.getMinutes())}` : ''});
  const once = h('div', {}, h('div', {class:'pair'}, date, time), h('p', {class:'tm-note'}, '時刻を入れると、その時刻に通知します（空なら、その日の朝8:00にまとめて通知）。'));
  const editor = createRuleEditor(rule, rule ? i : null);
  const modeSeg = h('div', {class:'seg'}, [['none', '期限なし'], ['once', '1回だけ'], ['repeat', 'くり返す']].map(([k, label])=>h('button', {type:'button', value:k, onclick:()=>{ mode = k; syncMode(); }}, label)));
  const syncMode = ()=>{
    modeSeg.querySelectorAll('button').forEach(b=>b.classList.toggle('on', b.value === mode));
    once.hidden = mode !== 'once';
    editor.el.hidden = mode !== 'repeat';
  };
  syncMode();

  const save = h('button', {type:'button', class:'tm-btn tm-wide'}, i ? '保存' : '追加');
  tmBody.append(
    field('名前', title),
    h('div', {class:'row2'}, field('個数', qty), field('担当', assigneeSeg)),
    field('メモ', memo),
    field('リスト', listSel),
    field('期限', modeSeg),
    once, editor.el,
    i && i.source === '在庫' ? h('p', {class:'tm-note'}, `在庫の「${i.stockItemName}」が買う物になったので作った品目です。在庫が足りると自動で完了になります。`) : '',
    i && i.source !== '在庫' && i.stockItemName ? h('p', {class:'tm-note'}, `在庫の「${i.stockItemName}」の数を出しています（手で入れた品目なので、在庫が足りても自動では完了になりません）。`) : '');
  if(i){
    const deleteBtn = makeHoldButton('長押しで削除', reset=>{
      tm.busy = true;
      todoPost({type:'reminder', action:'delete', id:i.id}, i.id)
        .then(res=>{
          if(res.status !== 'success') throw new Error(res.message || '削除に失敗しました');
          todo.items = todo.items.filter(x=>String(x.id) !== String(i.id));
          tm.busy = false;
          closeSheet();
          renderTodo();
          toast('削除しました');
        })
        .catch(err=>{ tm.busy = false; toastError(errMsg(err)); reset(); });
    });
    tmBody.append(h('div', {class:'tm-section tm-danger'},
      h('h3', {}, '削除'),
      h('p', {class:'tm-note'}, i.source === '在庫'
        ? '在庫とつながる品目です。削除すると、在庫がいったん足りる（買う物でなくなる）まで作り直しません。'
        : 'スプレッドシートからこの行が削除されます。元に戻すことはできません。'),
      deleteBtn));
  }
  tmFoot.append(save);
  if(!i) title.focus(); // シートを開いた操作の中で呼ぶので、iPhone でもキーボードが出る

  save.addEventListener('click', ()=>{
    const payload = {type:'reminder', action:i ? 'edit' : 'add', id:i ? i.id : undefined, listId:listSel.value,
      title:normText(title.value), qty:normText(qty.value), memo:normText(memo.value), assignee, rule:null, due:''};
    if(!payload.title){ toastError('名前を入れてください'); return; }
    if(mode === 'once'){
      if(!date.value){ toastError('期限の日付を入れてください'); return; }
      payload.due = date.value + (time.value ? 'T' + time.value : '');
    }
    if(mode === 'repeat'){
      payload.rule = editor.get();
      const err = choreValidate(payload.rule);
      if(err){ toastError(err); return; }
    }
    save.disabled = true;
    save.textContent = '保存中…';
    tm.busy = true;
    todoPost(payload, i ? i.id : '')
      .then(res=>{
        if(res.status !== 'success') throw new Error(res.message || '保存に失敗しました');
        if(i) todoTake(i, res.item); else todo.items.push(res.item);
        if(!i && onAdded) onAdded();
        tm.busy = false;
        closeSheet();
        renderTodo();
        toast(i ? '保存しました' : '追加しました');
      })
      .catch(err=>{ tm.busy = false; toastError(errMsg(err)); save.disabled = false; save.textContent = i ? '保存' : '追加'; });
  });
}

// ---------- リストとカテゴリの管理 ----------
// カテゴリごとにリストを並べる（↑↓で並べ替え、タップで編集）。下のボタンから、カテゴリの管理とリストの追加
function tmTodoListsView(){
  tmTitle.textContent = 'リストとカテゴリ';
  const all = [...todo.lists].sort(todoBySort);
  const cs = todoCategories();
  // 入れ替えるのはカテゴリの中の隣どうし。sortOrder は全リストの通し番号なので、全体の並びの中で2つの位置を入れ替えて振り直す
  const move = (lists, n, d)=>{
    const m = n + d;
    if(m < 0 || m >= lists.length || tm.busy) return;
    const a = all.indexOf(lists[n]), b = all.indexOf(lists[m]);
    [all[a], all[b]] = [all[b], all[a]];
    all.forEach((l, k)=>{ l.sortOrder = k + 1; });
    const top = tmBody.scrollTop;
    tmRender();
    tmBody.scrollTop = top;
    renderTodo();
    tm.busy = true;
    todoPost({type:'reminderList', action:'reorder', ids:all.map(l=>l.id)})
      .then(res=>{ if(res.status !== 'success') throw new Error(res.message || '並べ替えに失敗しました'); })
      .catch(err=>{ toastError(errMsg(err)); loadReminders().then(()=>{ if(tmIsOpen(tmTodoListsView)) tmRender(); }); })
      .finally(()=>{ tm.busy = false; });
  };
  (cs.length ? cs : [null]).forEach(c=>{
    const lists = todoListsIn(c, true);
    tmBody.append(h('div', {class:'tm-section'},
      c ? sectionHead(c.name, todoTypeLabel(c.type)) : '',
      lists.length ? lists.map((l, n)=>{
        const count = todoOpenCount(l);
        const sub = [l.active ? '' : '一覧に出さない', `${count}件`, l.store ? `店：${l.store}` : '', l.askStock ? '在庫に足すか聞く' : ''].filter(Boolean).join('・');
        return tmMoveRow({name:l.name, sub, color:l.color, off:!l.active, first:n === 0, last:n === lists.length - 1,
          open:()=>tmShow(tmTodoListEditView, l), move:d=>move(lists, n, d)});
      }) : h('p', {class:'tm-note'}, 'リストはまだありません')));
  });
  tmBody.append(h('button', {type:'button', class:'cancel-btn', onclick:()=>tmShow(tmTodoCategoriesView)}, 'カテゴリの名前・並び順'));
  tmFoot.append(h('button', {type:'button', class:'tm-btn', onclick:()=>tmShow(tmTodoListNewView)}, '＋ 新しいリスト'));
}
// 並べ替えできる1行（リスト・カテゴリ・予定のラベルで共通）：色・名前と説明（押すと開く）・↑↓
function tmMoveRow({name, sub = '', color = '', off = false, first, last, open, move}){
  return h('div', {class:'move-row' + (off ? ' off' : '')},
    h('button', {type:'button', class:'move-main', onclick:open},
      color ? h('span', {class:'todo-dot', style:`background:${color}`}) : '',
      h('span', {class:'main'}, h('span', {class:'t1'}, name), sub ? h('span', {class:'t2'}, sub) : '')),
    h('button', {type:'button', class:'move-btn', disabled:first, 'aria-label':`${name}を上へ`, onclick:()=>move(-1)}, '↑'),
    h('button', {type:'button', class:'move-btn', disabled:last, 'aria-label':`${name}を下へ`, onclick:()=>move(1)}, '↓'));
}
// 2つから選ぶ欄。value() で選んだ方が2つ目か（true / false）を返す
function tmChoice(labels, second, onChange = ()=>{}){
  let v = !!second;
  const el = h('div', {class:'seg'}, labels.map((label, n)=>h('button', {type:'button', class:(n === 1) === v ? 'on' : '', onclick:e=>{
    v = n === 1;
    el.querySelectorAll('button').forEach(b=>b.classList.toggle('on', b === e.currentTarget));
    onChange();
  }}, label)));
  return {el, value:()=>v};
}
// リストの編集：名前・カテゴリ（種類が同じカテゴリだけ）・店・色・在庫に足すか聞く・表示
function tmTodoListEditView(l){
  tmTitle.textContent = 'リストを編集';
  const name = h('input', {type:'text', value:l.name});
  const cats = todoCategories().filter(c=>c.type === l.kind);
  const catSel = h('select', {}, cats.map(c=>h('option', {value:String(c.id)}, c.name)));
  const cur = todoCategoryOfList(l);
  if(cur) catSel.value = String(cur.id);
  let color = l.color || '';
  const colors = todoColorChips(color, c=>{ color = c; });
  const shop = todoShopFields(l);
  const hidden = tmChoice(['出す', '出さない'], !l.active);
  const save = h('button', {type:'button', class:'tm-btn tm-wide'}, '保存');
  // 削除は非表示のリストだけ。「その他・店未定」は GAS がエラーを返す（在庫の品目の行き先なので）
  const itemCount = todo.items.filter(i=>String(i.listId) === String(l.id)).length;
  const deleteBtn = makeHoldButton('長押しでリストを削除', reset=>{
    tm.busy = true;
    todoPost({type:'reminderList', action:'delete', id:l.id})
      .then(res=>{
        if(res.status !== 'success') throw new Error(res.message || '削除に失敗しました');
        todo.lists = todo.lists.filter(x=>String(x.id) !== String(l.id));
        todo.items = todo.items.filter(i=>String(i.listId) !== String(l.id));
        tm.busy = false;
        renderTodo();
        tm.stack.pop();
        tmRender();
        toast(`「${l.name}」を削除しました`);
      })
      .catch(err=>{ tm.busy = false; toastError(errMsg(err)); reset(); });
  });
  tmBody.append(field('名前', name),
    field('カテゴリ', catSel, h('p', {class:'tm-note'}, `移せるのは${todoTypeLabel(l.kind)}のカテゴリだけです。`)),
    l.kind === '買い物' ? shop.el : '', field('色', colors),
    field('一覧に', hidden.el),
    h('div', {class:'tm-section tm-danger'},
      h('h3', {}, '削除'),
      l.active
        ? h('p', {class:'tm-note'}, '一覧に出しているリストは削除できません。「出さない」にして保存すると、削除できるようになります。')
        : [h('p', {class:'tm-note'}, `中の品目${itemCount ? `${itemCount}件` : ''}（完了したものも）がいっしょに消えます。元に戻すことはできません。`), deleteBtn]));
  tmFoot.append(save);
  save.addEventListener('click', ()=>{
    const n = normText(name.value);
    if(!n){ toastError('リストの名前を入れてください'); return; }
    save.disabled = true;
    save.textContent = '保存中…';
    tm.busy = true;
    todoPost({type:'reminderList', action:'edit', id:l.id, name:n, categoryId:catSel.value, store:shop.store.value, color,
      askStock:shop.askStock.value(), active:!hidden.value()})
      .then(res=>{
        if(res.status !== 'success') throw new Error(res.message || '保存に失敗しました');
        Object.assign(l, res.list);
        tm.busy = false;
        renderTodo();
        tm.stack.pop();
        tmRender();
        toast('保存しました');
      })
      .catch(err=>{ tm.busy = false; toastError(errMsg(err)); save.disabled = false; save.textContent = '保存'; });
  });
}

// リストの編集と追加で共通の部品
// 色の候補（onPick に選んだ色を渡す。空は色なし）
function todoColorChips(color, onPick){
  const wrap = h('div', {class:'chips'}, ['', ...TODO_COLORS].map(c=>h('button', {type:'button', class:'chip todo-color' + (c === color ? ' on' : ''),
    style:c ? `--swatch:${c}` : '', 'aria-label':c || '色なし', onclick:e=>{
      onPick(c);
      wrap.querySelectorAll('.chip').forEach(b=>b.classList.toggle('on', b === e.currentTarget));
    }}, c ? '' : 'なし')));
  return wrap;
}
// 買い物型のリストだけの欄：店・在庫に足すか聞く
function todoShopFields(l){
  const store = h('input', {type:'text', value:l.store || '', placeholder:'例：DAISO,ダイソー'});
  const askStock = tmChoice(['そのまま完了', '在庫に足すか聞く'], l.askStock);
  const el = h('div', {},
    field('店', store, h('p', {class:'tm-note'}, 'クーポンの店名や、在庫の品目を入れる店の判断に使います。呼び方が違うときは「,」で区切って並べます（先頭の名前がクーポンの店名と合うように）。空なら、店が決まらない在庫の品目の行き先になります。')),
    field('チェックしたとき', askStock.el));
  return {el, store, askStock};
}

// ---------- カテゴリの管理（在庫のタグ管理と同じ流れ） ----------
// 一覧（新しいカテゴリを作る・↑↓で並べ替え）→ カテゴリの詳細（名前の変更・リストを入れる・削除）→ 入れるリストを選ぶ
function tmTodoCategoriesView(){
  tmTitle.textContent = 'カテゴリの管理';
  const cs = todoCategories();
  const name = h('input', {type:'text', placeholder:'例：用事'});
  const type = h('select', {}, TODO_TYPES.map(([t, label])=>h('option', {value:t}, label)));
  const next = h('button', {type:'button', class:'tm-btn'}, '次へ');
  next.addEventListener('click', ()=>{
    const n = normText(name.value);
    if(!n){ toastError('カテゴリの名前を入れてください'); return; }
    next.disabled = true;
    tm.busy = true;
    todoPost({type:'reminderCategory', action:'add', name:n, categoryType:type.value})
      .then(res=>{
        if(res.status !== 'success') throw new Error(res.message || '追加に失敗しました');
        todo.categories.push(res.category);
        tm.busy = false;
        renderTodo();
        tmShow(tmTodoCategoryView, res.category); // リストを続けて入れられるように詳細を開く
      })
      .catch(err=>{ tm.busy = false; next.disabled = false; toastError(errMsg(err)); });
  });
  const move = (n, d)=>{
    const m = n + d;
    if(m < 0 || m >= cs.length || tm.busy) return;
    [cs[n], cs[m]] = [cs[m], cs[n]];
    cs.forEach((c, k)=>{ c.sortOrder = k + 1; });
    tmRender();
    renderTodo();
    tm.busy = true;
    todoPost({type:'reminderCategory', action:'reorder', ids:cs.map(c=>c.id)})
      .then(res=>{ if(res.status !== 'success') throw new Error(res.message || '並べ替えに失敗しました'); })
      .catch(err=>{ toastError(errMsg(err)); loadReminders().then(()=>{ if(tm.stack.length) tmRender(); }); })
      .finally(()=>{ tm.busy = false; });
  };
  tmBody.append(
    h('div', {class:'tm-section'},
      h('h3', {}, '新しいカテゴリを作る'),
      h('div', {class:'tm-inline'}, name, type, next),
      TODO_TYPES.map(([, label, note])=>h('p', {class:'tm-note'}, `${label}：${note}`))),
    h('div', {class:'tm-section'},
      h('h3', {}, '登録済みのカテゴリ'),
      cs.length ? cs.map((c, n)=>tmMoveRow({name:c.name, sub:`${todoTypeLabel(c.type)}・${todoListsIn(c, true).length}リスト`,
        first:n === 0, last:n === cs.length - 1, open:()=>tmShow(tmTodoCategoryView, c), move:d=>move(n, d)}))
        : h('p', {class:'tm-note'}, 'カテゴリはまだありません')));
}
// カテゴリの詳細：名前の変更・リストを入れる・削除（リストが入っている間は削除できない）
function tmTodoCategoryView(c){
  tmTitle.textContent = c.name;
  const lists = todoListsIn(c, true);
  const input = h('input', {type:'text', value:c.name});
  const renameBtn = h('button', {type:'button', class:'tm-btn', onclick:()=>{
    const n = normText(input.value);
    if(!n || n === c.name) return;
    renameBtn.disabled = true;
    tm.busy = true;
    todoPost({type:'reminderCategory', action:'rename', id:c.id, name:n})
      .then(res=>{
        if(res.status !== 'success') throw new Error(res.message || '変更に失敗しました');
        Object.assign(c, res.category);
        tm.busy = false;
        renderTodo();
        tmRender();
        toast('名前を変更しました');
      })
      .catch(err=>{ tm.busy = false; renameBtn.disabled = false; toastError(errMsg(err)); });
  }}, '変更');
  const movable = todo.lists.some(l=>l.kind === c.type && todoCategoryOfList(l) !== c);
  const deleteBtn = makeHoldButton('長押しでカテゴリを削除', reset=>{
    tm.busy = true;
    todoPost({type:'reminderCategory', action:'delete', id:c.id})
      .then(res=>{
        if(res.status !== 'success') throw new Error(res.message || '削除に失敗しました');
        todo.categories = todo.categories.filter(x=>String(x.id) !== String(c.id));
        tm.busy = false;
        renderTodo();
        tm.stack.pop();
        tmRender();
        toast(`「${c.name}」を削除しました`);
      })
      .catch(err=>{ tm.busy = false; toastError(errMsg(err)); reset(); });
  });
  tmBody.append(
    h('p', {class:'tm-note tm-lead'}, `${todoTypeLabel(c.type)}・リスト${lists.length}件` + (lists.length ? `（${lists.map(l=>l.name).join('・')}）` : '')),
    h('div', {class:'tm-section'},
      h('h3', {}, '名前を変更'),
      h('div', {class:'tm-inline'}, input, renameBtn)),
    h('div', {class:'tm-section'},
      h('h3', {}, 'リストを入れる'),
      movable
        ? h('button', {type:'button', class:'tm-btn tm-wide', onclick:()=>tmShow(tmTodoCategoryMoveView, c)}, '入れるリストを選ぶ')
        : h('p', {class:'tm-note'}, `ほかのカテゴリに${todoTypeLabel(c.type)}のリストがありません。`)),
    h('div', {class:'tm-section tm-danger'},
      h('h3', {}, '削除'),
      lists.length
        ? h('p', {class:'tm-note'}, 'リストが入っている間は削除できません。先に、ほかのカテゴリの「リストを入れる」で移してください。')
        : [h('p', {class:'tm-note'}, 'このカテゴリがなくなります。'), deleteBtn]));
}
// カテゴリにリストを入れる：種類が同じ、ほかのカテゴリのリストを選ぶ（在庫のタグの「付ける行を選ぶ」と同じ）
function tmTodoCategoryMoveView(c){
  tmTitle.textContent = `「${c.name}」に入れる`;
  const selected = new Set();
  const submit = h('button', {type:'button', class:'tm-btn tm-wide'});
  const update = ()=>{
    submit.disabled = selected.size === 0;
    submit.textContent = selected.size ? `${selected.size}件を入れる` : '入れるリストを選んでください';
  };
  submit.addEventListener('click', ()=>{
    const lists = [...selected];
    submit.disabled = true;
    submit.textContent = '処理中…';
    tm.busy = true;
    todoPost({type:'reminderCategory', action:'move', id:c.id, listIds:lists.map(l=>l.id)})
      .then(res=>{
        if(res.status !== 'success') throw new Error(res.message || '移せませんでした');
        lists.forEach(l=>{ l.categoryId = c.id; });
        tm.busy = false;
        renderTodo();
        toast(`${lists.length}件のリストを「${c.name}」に入れました`);
        tm.stack.pop();
        tmRender();
      })
      .catch(err=>{ tm.busy = false; toastError(errMsg(err)); update(); });
  });
  update();
  tmFoot.append(submit);
  todo.lists.filter(l=>l.kind === c.type && todoCategoryOfList(l) !== c).sort(todoBySort).forEach(l=>{
    const from = todoCategoryOfList(l);
    const cb = h('input', {type:'checkbox', onchange:()=>{
      if(cb.checked) selected.add(l); else selected.delete(l);
      update();
    }});
    tmBody.append(h('label', {class:'tm-check'}, cb,
      h('div', {class:'main'}, h('div', {class:'t1'}, l.name),
        h('div', {class:'t2'}, [from ? `今は「${from.name}」` : '', l.active ? '' : '非表示'].filter(Boolean).join('・')))));
  });
}

// ---------- リストの追加 ----------
// カテゴリは選ぶか、「＋ 新しいカテゴリ」で名前と種類を入れる。買い物型なら店の欄も出す
function tmTodoListNewView(){
  tmTitle.textContent = '新しいリストを作る';
  const cs = todoCategories();
  const name = h('input', {type:'text', placeholder:'例：毎日のこと ／ カインズ'});
  const catSel = h('select', {}, cs.map(c=>h('option', {value:String(c.id)}, c.name)), h('option', {value:'__new__'}, '＋ 新しいカテゴリ'));
  catSel.value = cs.length ? String(cs[0].id) : '__new__';
  const catName = h('input', {type:'text', placeholder:'新しいカテゴリの名前'});
  let type = TODO_TYPES[0][0];
  const typeSeg = h('div', {class:'seg'}, TODO_TYPES.map(([t, label])=>h('button', {type:'button', value:t, onclick:()=>{ type = t; sync(); }}, label)));
  const typeNote = h('p', {class:'tm-note'});
  const newCat = h('div', {class:'todo-new-cat'}, catName, typeSeg, typeNote);
  let color = '';
  const colors = todoColorChips(color, c=>{ color = c; });
  const shop = todoShopFields({});
  const typeOf = ()=>catSel.value === '__new__' ? type : (cs.find(c=>String(c.id) === catSel.value) || {}).type;
  const sync = ()=>{
    newCat.hidden = catSel.value !== '__new__';
    typeSeg.querySelectorAll('button').forEach(b=>b.classList.toggle('on', b.value === type));
    typeNote.textContent = TODO_TYPES.find(([t])=>t === type)[2];
    shop.el.hidden = typeOf() !== '買い物';
  };
  catSel.addEventListener('change', ()=>{
    sync();
    if(catSel.value === '__new__') catName.focus();
  });
  sync();
  const submit = h('button', {type:'button', class:'tm-btn'}, 'このリストを作る');
  submit.addEventListener('click', ()=>{
    const n = normText(name.value);
    if(!n){ toastError('リストの名前を入れてください'); return; }
    const payload = {type:'reminderList', action:'add', name:n, color, store:shop.store.value, askStock:shop.askStock.value()};
    if(catSel.value === '__new__'){
      const cn = normText(catName.value);
      if(!cn){ toastError('新しいカテゴリの名前を入れてください'); return; }
      payload.newCategory = {name:cn, type};
    } else {
      payload.categoryId = catSel.value;
    }
    submit.disabled = true;
    submit.textContent = '作成中…';
    tm.busy = true;
    todoPost(payload)
      .then(res=>{
        if(res.status !== 'success') throw new Error(res.message || '作成に失敗しました');
        const {category, ...list} = res.list;
        if(category) todo.categories.push(category);
        todo.lists.push(list);
        tm.busy = false;
        renderTodo();
        if(tm.stack.length > 1){ tm.stack.pop(); tmRender(-1); } else closeSheet();
        toast(`「${list.name}」を作りました`);
      })
      .catch(err=>{ tm.busy = false; toastError(errMsg(err)); submit.disabled = false; submit.textContent = 'このリストを作る'; });
  });
  tmBody.append(field('名前', name), field('カテゴリ', catSel, newCat), shop.el, field('色', colors));
  tmFoot.append(submit);
}

// 献立：1週間の夕飯。「献立の確認」（レシートから Claude が作った候補。きょうの「確認待ち」から開く）と、予定タブの夕飯の列・編集シート
// データは GAS の getMeals（起動時は getAll にまとめて取得）。候補を作るのはアプリの外の Claude のタスクで、ここでは推測しない
// status：空＝確認待ち ／ 予定（date が空なら日が未定） ／ 違う ／ 削除
// 確認・日の割り当ては、すぐ画面に反映してから GAS に送り、「取り消す」を出す（やることの完了と同じ）。失敗したら元に戻して読み込み直す
// 予定タブの一覧の描画は js/calendar.js（calRender から mealDayItems・mealDrawDays を呼ぶ）

const MEAL_PLANNED = '予定', MEAL_WRONG = '違う', MEAL_DELETED = '削除';
const MEAL_RULE_CANDIDATE = '候補', MEAL_RULE_OFF = '無効';
const MEAL_WRONG_REASONS = ['昼・朝に食べる', '間食', '買い置き']; // 「違う」の理由（ほかに「ほか」で一言を書ける）
const MEAL_ADD_DAYS = 7;       // 「＋ 夕飯」を出す日（今日から何日先まで）
const MEAL_CHIP_FROM = -1, MEAL_CHIP_TO = 6; // 日のチップ（昨日から6日先まで）
const MEAL_LIST_KEY = 'kurashilog.mealList'; // 最後に選んだ買い物リスト

// ready：「献立」シートがあり、読めたか。lost：起動時に読めなかった（きょう・予定を開いたときに読み直す）
// server：id → GAS にある内容（送るときに、ほかの端末の変更と比べるのに使う）
// queue：id → 送っている途中の通信（同じ献立の操作は、前の返事を待ってから順に送る）。ops：送っている数。ver：書き込みのたびに増える番号
const meal = {ready:false, lost:false, items:[], rules:[], server:new Map(), queue:new Map(), ops:0, ver:0, lastLoad:0,
  wrong:{id:'', other:false, text:''}, shown:''};

// ---------- 読み込み ----------
// data：起動時にまとめて取得したデータ（古い GAS の返事にはない。そのときは献立を何も出さない）
function loadMeals(data){
  if(!data) return;
  if(data.error) toastError(`献立の読み込みに失敗しました（${errMsg({message:data.error})}）`);
  mealApply(data);
}
// 読み込んだデータに入れ替える。開いているシートが見ている行は、同じオブジェクトのまま中身を新しくする
function mealApply(data){
  const merge = (old, rows)=>{
    const byId = new Map(old.map(x=>[x.id, x]));
    return (rows || []).map(x=>Object.assign(byId.get(x.id) || {}, x));
  };
  meal.ready = data.ready !== false;
  meal.lost = false;
  meal.items = merge(meal.items, data.meals);
  meal.rules = merge(meal.rules, data.rules);
  meal.server = new Map([...(data.meals || []), ...(data.rules || [])].map(x=>[x.id, {...x}]));
  meal.lastLoad = Date.now();
  mealChanged();
}
// 読み直す。待っている間に書き込みがあれば、その返事は古いので使わない（次にタブを開いたときに読み直す）
function mealReload(){
  const ver = meal.ver;
  return getFromGas('action=getMeals')
    .then(d=>{
      if(!d || d.status === 'error') throw new Error((d && d.message) || '読めませんでした');
      if(meal.ops || meal.ver !== ver){ meal.lastLoad = 0; return; }
      mealApply(d);
    })
    .catch(err=>toastError('献立：' + errMsg(err)));
}
// きょう・予定タブを開いたとき（js/today.js・js/calendar.js から呼ぶ）。予定と同じ間隔で読み直す
function mealTabShown(){
  if(meal.lost || (meal.ready && Date.now() - meal.lastLoad > CAL_RELOAD_MS)){
    meal.lost = false;
    meal.lastLoad = Date.now();
    mealReload();
  }
}

// ---------- 小さな関数 ----------
function mealPending(){ return meal.items.filter(m=>m.status === ''); }
function mealRuleCandidates(){ return meal.rules.filter(r=>r.status === MEAL_RULE_CANDIDATE); }
function mealsOn(k){ return meal.items.filter(m=>m.status === MEAL_PLANNED && m.date === k); }
function mealsUndated(){ return meal.items.filter(m=>m.status === MEAL_PLANNED && !m.date); }
function mealName(m){ return m.title || '（名前なし）'; }
// 材料の期限を過ぎる日に入っているか
function mealOver(date, useBy){ return !!date && !!useBy && date > useBy; }
function mealOverText(useBy){ return `期限（${mdLabel(useBy)}）を過ぎる日です`; }
function mealPick(x, keys){ return Object.fromEntries(keys.map(k=>[k, x[k] || ''])); }
function mealTodayPlus(n){ return calKey(calAdd(calParse(todayStr()), n)); }

// ---------- 書き込み ----------
// 同じ献立の操作を、前の返事を待ってから順に送る。make：送る中身を作る関数（null を返せば何も送らない）
function mealSend(id, make){
  meal.ops++;
  meal.ver++;
  const p = (meal.queue.get(id) || Promise.resolve()).then(async ()=>{
    const payload = make();
    if(!payload) return null;
    const res = await postToGas(payload);
    if(res.status !== 'success') throw new Error(res.message || '保存に失敗しました');
    const saved = res.meal || res.rule;
    if(saved) meal.server.set(saved.id, {...saved});
    return res;
  }).finally(()=>{ meal.ops--; meal.ver++; });
  meal.queue.set(id, p.catch(()=>{}));
  return p;
}
// x（献立か決まり）の values の項目を書き換える通信。もう GAS にある内容と同じなら送らない
function mealSendEdit(x, values){
  const rule = meal.rules.includes(x);
  return mealSend(x.id, ()=>{
    const cur = meal.server.get(x.id) || x;
    if(Object.keys(values).every(k=>(cur[k] || '') === values[k])) return null;
    return rule
      ? {type:'mealRule', action:'edit', id:x.id, was:cur.status || '', ...values}
      : {type:'meal', action:'edit', id:x.id, was:mealPick(cur, [...new Set([...Object.keys(values), 'status'])]), ...values};
  });
}
// GAS の返事を画面に入れる（続けて操作しているときは、最後の返事だけ）
function mealTake(x, saved){
  if(saved && !meal.ops) Object.assign(x, saved);
  mealChanged();
}
function mealFailed(x, err){
  hideTodoUndo();
  Object.assign(x, meal.server.get(x.id) || {});
  mealChanged();
  toastError(errMsg(err));
  mealReload(); // 時間切れでも GAS 側では済んでいることがあるため、実際の状態に合わせる
}
// すぐ画面に反映して送り、「取り消す」を出す。warn：期限を過ぎる日のように、目立たせる知らせ
function mealSet(x, values, label, warn = ''){
  const prev = mealPick(x, Object.keys(values));
  Object.assign(x, values);
  mealChanged();
  mealSendEdit(x, values).then(res=>mealTake(x, res && (res.meal || res.rule))).catch(err=>mealFailed(x, err));
  mealShowUndo(x, prev, label, warn);
}
// 「取り消す」を出す。押したら prev の内容に戻す（前の通信が失敗していれば、もう戻っているので送らない）
function mealShowUndo(x, prev, label, warn = ''){
  showTodoUndo([label, warn].filter(Boolean).join('。'), ()=>{
    const rule = 'content' in x;
    if(!(rule ? meal.rules : meal.items).includes(x)) (rule ? meal.rules : meal.items).push(x);
    Object.assign(x, prev);
    mealChanged();
    mealSendEdit(x, prev)
      .then(res=>{ mealTake(x, res && (res.meal || res.rule)); if(res) toast('取り消しました'); })
      .catch(err=>mealFailed(x, err));
  }, warn ? 'wrap warn' : 'wrap');
}
// 日を決めて「予定」にする。extra：いっしょに直した項目
function mealAssign(m, date, extra = {}){
  const useBy = extra.useBy ?? m.useBy;
  mealSet(m, {...extra, date, status:MEAL_PLANNED},
    date ? `「${extra.title || mealName(m)}」を${calMd(date)}の夕飯に入れました` : `「${extra.title || mealName(m)}」を日が未定の献立にしました`,
    mealOver(date, useBy) ? mealOverText(useBy) : '');
}

// ---------- 描き直し ----------
function mealChanged(){
  calRender();
  document.querySelectorAll('#tm-body .meal-missing').forEach(el=>el._draw());
  mealRefreshReview();
}
// 開いている「献立の確認」を描き直す（中身が変わったときだけ。スクロールの位置は変えない）。残りがなければ「確認待ち」に戻る
function mealReviewKey(){ return JSON.stringify([mealPending(), mealRuleCandidates()]); }
function mealRefreshReview(){
  inboxRefresh();
  if(!tmIsOpen(mealReviewView) || meal.shown === mealReviewKey()) return;
  if(!mealPending().length && !mealRuleCandidates().length){ inboxBack(); return; }
  mealRedrawReview();
}
function mealRedrawReview(){
  const top = tmBody.scrollTop;
  tmRender();
  tmBody.scrollTop = top;
}

// 予定タブの1日に出す夕飯。決まっていない日（今日から MEAL_ADD_DAYS 日先まで）には「＋ 夕飯」
function mealDayItems(k){
  const dinners = mealsOn(k).map(m=>{
    const over = mealOver(m.date, m.useBy);
    const el = h('button', {type:'button', class:'dinner' + (over ? ' over' : ''), 'aria-label':`夕飯：${mealName(m)}`}, icon('pot', 16),
      h('span', {}, h('b', {}, mealName(m)), over ? h('small', {}, `期限 ${mdLabel(m.useBy)} を過ぎています`) : ''));
    el._open = ()=>openSheet('cal', mealEditView, m);
    return el;
  });
  if(dinners.length || k < todayStr() || k > mealTodayPlus(MEAL_ADD_DAYS)) return dinners;
  const add = h('button', {type:'button', class:'dinner-add'}, '＋ 夕飯');
  add._open = ()=>openSheet('cal', mealAddView, k);
  return [add];
}
// 「買い物に入れる」で入れた、この献立の材料のうち、まだ買っていない品目（メモの1行目が「献立：（献立名）」。gas/meal.js が書く）
function mealShopItems(m){
  const head = `献立：${m.title}`;
  return todo.items.filter(i=>{
    const line = String(i.memo || '').split('\n')[0];
    const list = todoListOf(i.listId);
    return m.title && todoIsOpen(i) && list && list.active && list.kind === '買い物' && (line === head || line.startsWith(head + ' '));
  });
}

// ---------- 日のチップ ----------
// 昨日（もう食べた物を記録するため）から6日先まで。その日の予定と夕飯も出す。横にスクロールし、最初は今日が見える
function mealDayChips(onPick){
  const today = todayStr();
  const wrap = h('div', {class:'meal-days'}, Array.from({length:MEAL_CHIP_TO - MEAL_CHIP_FROM + 1}, (_, i)=>{
    const k = mealTodayPlus(MEAL_CHIP_FROM + i);
    return h('button', {type:'button', class:'meal-day' + (k === today ? ' today' : ''), 'data-k':k, onclick:()=>onPick(k)});
  }));
  mealFillDays(wrap);
  requestAnimationFrame(()=>{ const t = wrap.querySelector('.today'); wrap.scrollLeft = t.offsetLeft - 20; });
  return wrap;
}
function mealFillDays(root){
  const days = root.querySelectorAll('.meal-day');
  if(!days.length) return;
  const events = calEventsByDay(mealTodayPlus(MEAL_CHIP_FROM), mealTodayPlus(MEAL_CHIP_TO));
  days.forEach(el=>{
    const k = el.dataset.k;
    const evs = events.get(k) || [];
    const near = {[mealTodayPlus(-1)]:'昨日 ', [todayStr()]:'今日 '}[k] || '';
    el.replaceChildren(h('b', {}, near + calMd(k)),
      ...mealsOn(k).map(m=>h('span', {class:'dinner'}, `夕飯：${mealName(m)}`)),
      ...evs.slice(0, 2).map(ev=>h('span', {}, h('i', {style:`background:${calColorOf(ev)}`}), ev.title)),
      evs.length > 2 ? h('span', {}, `ほか${evs.length - 2}件`) : '',
      !evs.length && cal.pending.has(k.slice(0, 7)) ? h('span', {}, '予定を読み込み中…') : '');
  });
}
// 予定が変わったとき（calRender から呼ぶ）
function mealDrawDays(){ mealFillDays(tmBody); }
// チップに出す日の予定をまだ読んでいなければ読む（ほかの月を見ているときなど）
function mealEnsureDays(){
  new Set([MEAL_CHIP_FROM, MEAL_CHIP_TO].map(n=>mealTodayPlus(n).slice(0, 7)))
    .forEach(k=>{ if(!cal.loaded.has(k) && !cal.pending.has(k)) calFetch([k]); });
}

// ---------- 献立の確認 ----------
// id：最初に見せる献立か決まり（「確認待ち」で押した1件）
function mealReviewView(id = ''){
  tmTitle.textContent = '献立の確認';
  meal.shown = mealReviewKey();
  mealEnsureDays();
  const pending = mealPending(), rules = mealRuleCandidates();
  if(!pending.length && !rules.length) tmBody.append(h('p', {class:'empty-msg'}, '確認する献立はありません'));
  if(pending.length) tmBody.append(h('div', {class:'tm-section'},
    h('h3', {}, `確認待ち（${pending.length}件）`),
    h('p', {class:'tm-note tm-lead'}, '食べる日を押すと、その日の夕飯に入ります。'),
    pending.map(mealReviewCard)));
  if(rules.length) tmBody.append(h('div', {class:'tm-section'},
    h('h3', {}, `献立の決まりの候補（${rules.length}件）`),
    rules.map(r=>h('div', {class:'import-info', 'data-id':r.id},
      r.kind ? h('div', {class:'sub'}, r.kind) : '',
      h('div', {}, r.content),
      h('div', {class:'meal-actions'},
        h('button', {type:'button', class:'row-action', onclick:()=>mealSet(r, {status:''}, '決まりを有効にしました')}, '今後もこうする'),
        h('button', {type:'button', class:'row-action', onclick:()=>mealSet(r, {status:MEAL_RULE_OFF}, '決まりを使わないことにしました')}, '使わない'))))));
  const first = id && [...tmBody.querySelectorAll('.import-info')].find(el=>el.dataset.id === id);
  if(first){
    tm.stack[tm.stack.length - 1][1] = []; // 描き直すときは、見ている位置のまま
    requestAnimationFrame(()=>{ if(first.isConnected) tmBody.scrollTop = first.offsetTop - 12; });
  }
}
// 名前・材料・期限・理由・確度
function mealInfo(m){
  return [
    h('div', {class:'top'}, h('span', {}, mealName(m)), m.confidence ? h('small', {class:'meal-conf'}, `確度 ${m.confidence}`) : ''),
    m.ingredients ? h('div', {class:'sub'}, `材料：${splitTags(m.ingredients).join('、')}`) : '',
    m.useBy ? h('div', {class:'sub'}, `期限 ${mdLabel(m.useBy)}`) : '',
    m.reason ? h('div', {class:'sub'}, `理由：${m.reason}`) : '',
  ];
}
function mealReviewCard(m){
  const w = meal.wrong;
  const toggle = ()=>{ meal.wrong = {id:w.id === m.id ? '' : m.id, other:false, text:''}; mealRedrawReview(); };
  return h('div', {class:'import-info', 'data-id':m.id}, mealInfo(m), mealMissingBox(m),
    mealDayChips(k=>mealAssign(m, k)),
    h('div', {class:'meal-actions'},
      h('button', {type:'button', class:'row-action', onclick:()=>mealAssign(m, '')}, 'あとで決める'),
      h('button', {type:'button', class:'row-action', onclick:()=>tmShow(mealFixView, m)}, '直す'),
      h('button', {type:'button', class:'row-action', 'aria-expanded':String(w.id === m.id), onclick:toggle}, '違う')),
    w.id === m.id ? mealWrongBox(m) : '');
}
// 「違う」の理由（任意）。選んだら「違う」にする。「ほか」は一言を書いてから
function mealWrongBox(m){
  const w = meal.wrong;
  const send = note=>{
    meal.wrong = {id:'', other:false, text:''};
    mealSet(m, note ? {status:MEAL_WRONG, note} : {status:MEAL_WRONG}, `「${mealName(m)}」を「違う」にしました`);
  };
  const text = h('input', {type:'text', value:w.text, placeholder:'任意', 'aria-label':'一言', oninput:e=>{ w.text = e.target.value; }});
  const other = h('div', {class:'tm-inline', hidden:!w.other}, text,
    h('button', {type:'button', class:'tm-btn', onclick:()=>send(normText(text.value) || 'ほか')}, '決定'));
  return h('div', {class:'meal-wrong'},
    h('div', {class:'sub'}, '理由（任意）'),
    h('div', {class:'chips'},
      MEAL_WRONG_REASONS.map(r=>h('button', {type:'button', class:'chip', onclick:()=>send(r)}, r)),
      h('button', {type:'button', class:'chip', onclick:()=>{ w.other = true; other.hidden = false; text.focus(); }}, 'ほか'),
      h('button', {type:'button', class:'chip', onclick:()=>send('')}, '理由なし')),
    other);
}
// 直してから日を選ぶ
function mealFixView(m){
  tmTitle.textContent = '献立を直す';
  const f = mealFields(m);
  const pick = date=>{
    const values = f.get();
    if(!values) return;
    tm.stack.pop(); // 一覧に戻る（描き直しか、残りがなければ閉じるのは、mealAssign の中の mealRefreshReview）
    mealAssign(m, date, values);
  };
  mealEnsureDays();
  tmBody.append(...f.els,
    field('食べる日', mealDayChips(pick)),
    h('div', {class:'meal-actions'}, h('button', {type:'button', class:'row-action', onclick:()=>pick('')}, 'あとで決める')));
}

// ---------- 入力欄（確認の「直す」と編集シートで共通） ----------
// get()：直した項目。名前が空なら知らせて null
function mealFields(m){
  const title = autoGrow(h('textarea', {value:m.title, enterKeyHint:'done'}), {minRows:1, singleLine:true});
  const ingredients = autoGrow(h('textarea', {value:splitTags(m.ingredients).join('、'), placeholder:'「、」で区切る'}), {minRows:1, singleLine:true});
  const useBy = h('input', {type:'date', value:m.useBy});
  const note = h('input', {type:'text', value:m.note, placeholder:'任意'});
  return {
    els:[field('名前', title), field('材料', ingredients), field('材料の期限（任意）', useBy), field('一言メモ', note)],
    useBy,
    get(){
      const v = {title:normText(title.value), ingredients:splitTags(ingredients.value).join(','), useBy:useBy.value, note:normText(note.value)};
      if(v.title) return v;
      toastError('名前を入れてください');
      title.focus();
      return null;
    },
  };
}

// ---------- 足りない具材 ----------
function mealShopLists(){ return todo.lists.filter(l=>l.active && l.kind === '買い物').sort(todoBySort); }
// 1つずつ「買い物に入れる」か「家にある」を選ぶ。どちらでも missing から外す（なくなれば何も出さない）
function mealMissingBox(m){
  const box = h('div', {class:'meal-missing'});
  let shown = null;
  box._draw = ()=>{
    const lists = mealShopLists();
    const key = JSON.stringify([m.missing, lists.map(l=>[l.id, l.name])]);
    if(key === shown) return;
    shown = key;
    const names = splitTags(m.missing);
    box.replaceChildren();
    if(!names.length) return;
    // 前に選んだリストを最初に選んでおく。まだ選んだことがなければ、違うリストに入れないよう、選んでもらう
    const sel = h('select', {class:'meal-list', 'aria-label':'入れる買い物リスト', onchange:()=>{
      calSavePref(MEAL_LIST_KEY, sel.value);
      document.querySelectorAll('#tm-body .meal-list').forEach(s=>{ s.value = sel.value; });
    }}, h('option', {value:''}, '入れるリストを選ぶ'), lists.map(l=>h('option', {value:String(l.id)}, l.name)));
    const saved = calLoadPref(MEAL_LIST_KEY);
    sel.value = lists.some(l=>String(l.id) === saved) ? saved : lists.length === 1 ? String(lists[0].id) : '';
    box.append(h('div', {class:'meal-missing-head'}, h('span', {}, '足りないかも'), sel),
      ...names.map(name=>{
        const add = h('button', {type:'button', class:'row-action'}, '買い物に入れる');
        const have = h('button', {type:'button', class:'row-action', onclick:()=>
          mealSet(m, {missing:splitTags(m.missing).filter(n=>n !== name).join(',')}, `「${name}」を「足りないかも」から外しました`)}, '家にある');
        add.addEventListener('click', ()=>mealAddToList(m, name, sel, [add, have]));
        return h('div', {class:'meal-missing-row'}, h('span', {}, name), add, have);
      }));
  };
  box._draw();
  return box;
}
function mealAddToList(m, name, sel, btns){
  const list = mealShopLists().find(l=>String(l.id) === sel.value);
  if(!list){ toastError('入れる買い物リストを選んでください'); sel.focus(); return; }
  calSavePref(MEAL_LIST_KEY, sel.value);
  btns.forEach(b=>{ b.disabled = true; });
  todoTrack(()=>mealSend(m.id, ()=>({type:'meal', action:'missing', id:m.id, name, listId:list.id}))) // 買い物リストの行も増える
    .then(res=>{
      if(res.item && !todo.items.some(i=>i.id === res.item.id)){ todo.items.push(res.item); renderTodo(); }
      m.missing = res.meal.missing;
      mealTake(m, res.meal);
      toast(res.existed ? `「${name}」は「${list.name}」にすでに入っています` : `「${name}」を「${list.name}」に入れました`);
    })
    .catch(err=>{ btns.forEach(b=>{ b.disabled = false; }); mealFailed(m, err); });
}

// ---------- 夕飯の編集 ----------
function mealEditView(m){
  tmTitle.textContent = '夕飯を編集';
  const f = mealFields(m);
  let dated = !!m.date;
  const date = h('input', {type:'date', value:m.date || todayStr(), 'aria-label':'日'});
  const seg = h('div', {class:'seg'}, [[true, '日を決める'], [false, '未定']].map(([v, label])=>h('button', {type:'button', class:v === dated ? 'on' : '', onclick:e=>{
    dated = v;
    seg.querySelectorAll('button').forEach(b=>b.classList.toggle('on', b === e.currentTarget));
    sync();
  }}, label)));
  const limit = h('p', {class:'tm-note'});
  const sync = ()=>{
    date.hidden = !dated;
    const over = dated && mealOver(date.value, f.useBy.value);
    limit.textContent = !f.useBy.value ? '' : over ? mealOverText(f.useBy.value) : `期限 ${mdLabel(f.useBy.value)}`;
    limit.classList.toggle('warn', over);
  };
  [date, f.useBy].forEach(el=>el.addEventListener('change', sync));
  sync();

  // もう1回分：id を先に決めておき、送り直しても二重に作らない
  const copyId = crypto.randomUUID();
  const copy = h('button', {type:'button', class:'cancel-btn'}, 'もう1回分を残す');
  copy.addEventListener('click', ()=>{
    copy.disabled = true;
    mealSend(copyId, ()=>({type:'meal', action:'copy', id:copyId, from:m.id}))
      .then(res=>{
        meal.items.push(res.meal);
        mealChanged();
        toast(`「${mealName(res.meal)}」をもう1回分、日が未定で残しました`);
      })
      .catch(err=>{ copy.disabled = false; toastError(errMsg(err)); });
  });
  const save = h('button', {type:'button', class:'tm-btn tm-wide'}, '保存');
  const [name, ...rest] = f.els;
  tmBody.append(name, field('日', seg, h('div', {class:'meal-date'}, date), limit), ...rest, mealMissingBox(m),
    h('div', {class:'tm-section'}, copy, h('p', {class:'tm-note'}, '同じ名前・材料の献立を、日が未定でもう1つ作ります。直した内容は、先に保存してください。')),
    h('div', {class:'tm-section tm-danger'},
      h('h3', {}, '削除'),
      makeHoldButton('長押しで削除', ()=>{ closeSheet(); mealSet(m, {status:MEAL_DELETED}, `「${mealName(m)}」を削除しました`); })));
  tmFoot.append(save);

  save.addEventListener('click', ()=>{
    const all = f.get();
    if(!all) return;
    if(dated && !date.value){ toastError('日を入れてください'); return; }
    all.date = dated ? date.value : '';
    const values = Object.fromEntries(Object.entries(all).filter(([k, v])=>v !== (m[k] || '')));
    if(!Object.keys(values).length){ closeSheet(); return; }
    const prev = mealPick(m, Object.keys(values));
    save.disabled = true;
    save.textContent = '保存中…';
    tm.busy = true;
    mealSendEdit(m, values)
      .then(res=>{
        Object.assign(m, values);
        tm.busy = false;
        closeSheet();
        mealTake(m, res && res.meal);
        mealShowUndo(m, prev, '保存しました', mealOver(m.date, m.useBy) && ('date' in values || 'useBy' in values) ? mealOverText(m.useBy) : '');
      })
      // 入力を残したいので、シートは閉じない
      .catch(err=>{ tm.busy = false; save.disabled = false; save.textContent = '保存'; toastError(errMsg(err)); mealReload(); });
  });
}

// ---------- 「＋ 夕飯」 ----------
// k の日に、新しい名前を入れて足すか、日が未定の献立から選ぶ。確認待ちの献立があれば、確認の画面も開ける
function mealAddView(k){
  tmTitle.textContent = `${calMd(k)}の夕飯`;
  const undated = mealsUndated(), pending = mealPending();
  const name = h('input', {type:'text', placeholder:'例：カレー', enterKeyHint:'done', 'aria-label':'新しい献立の名前'});
  const add = h('button', {type:'submit', class:'tm-btn'}, '決める');
  let sent = {id:'', title:''}; // 同じ名前で送り直すときは同じ id にして、二重に足さない
  const form = h('form', {class:'tm-inline meal-new', onsubmit:e=>{
    e.preventDefault();
    const title = normText(name.value);
    if(!title){ toastError('名前を入れてください'); name.focus(); return; }
    if(tm.busy) return;
    if(sent.title !== title) sent = {id:crypto.randomUUID(), title};
    add.disabled = true;
    tm.busy = true;
    mealSend(sent.id, ()=>({type:'meal', action:'add', id:sent.id, title, date:k}))
      .then(res=>{
        const m = res.meal;
        meal.items.push(m);
        tm.busy = false;
        closeSheet();
        mealChanged();
        mealShowUndo(m, {status:MEAL_DELETED}, `「${m.title}」を${calMd(k)}の夕飯に入れました`);
      })
      .catch(err=>{ tm.busy = false; add.disabled = false; toastError(errMsg(err)); });
  }}, name, add);
  tmBody.append(h('div', {class:'tm-section'}, h('h3', {}, '新しく入れる'), form));
  if(undated.length) tmBody.append(h('div', {class:'tm-section'},
    sectionHead('日が未定の献立', '押すとこの日に入る'),
    undated.map(m=>h('div', {class:'move-row'},
      h('button', {type:'button', class:'move-main', onclick:()=>{ closeSheet(); mealAssign(m, k); }},
        h('span', {class:'main'}, h('span', {class:'t1'}, mealName(m)),
          h('span', {class:'t2'}, m.ingredients ? splitTags(m.ingredients).join('、') : '', m.ingredients && m.useBy ? '・' : '',
            m.useBy ? h('span', {class:mealOver(k, m.useBy) ? 'exp expired' : ''}, `期限 ${mdLabel(m.useBy)}`) : ''))),
      h('button', {type:'button', class:'row-action meal-fix', onclick:()=>tmShow(mealEditView, m)}, '直す')))));
  if(pending.length) tmBody.append(h('div', {class:'tm-section'},
    sectionHead('確認待ちの献立'),
    pending.map(m=>linkRow(mealName(m), m.useBy ? `材料の期限 ${mdLabel(m.useBy)}` : '', ()=>tmShow(mealReviewView)))));
  if(!undated.length && !pending.length) name.focus();
}
mealAddView.short = true;

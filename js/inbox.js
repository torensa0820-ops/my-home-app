// 確認待ち：Claude がレシートなどから作った候補（献立・決まり・クーポン・在庫）を1か所に集めたシート。きょうの画面のボタンから開く
// 1件の確認の画面は、それぞれのファイルにある（js/meal.js・js/coupon.js・js/stock-import.js）
// 自動で在庫に足した分も、ここから「取り消す」で個数を戻せる

function inboxGroups(){
  return [['献立', mealPending().length + mealRuleCandidates().length], ['在庫', stockImp.pending.length], ['クーポン', sortedCoupons(true).length]].filter(([, n])=>n);
}
function inboxCount(){ return inboxGroups().reduce((sum, [, n])=>sum + n, 0); }
const inboxEmpty = ()=>!inboxCount() && !stockImp.auto.length;

// きょうの画面のボタン（なければ出さない）
function inboxButton(){
  if(inboxEmpty()) return null;
  const n = inboxCount();
  return h('button', {type:'button', class:'inbox-btn', onclick:()=>openSheet('inbox', inboxView)}, icon('inbox', 20),
    h('b', {}, n ? `確認待ち ${n}件` : `自動で足した分 ${stockImp.auto.length}件`),
    h('span', {}, inboxGroups().map(([name, k])=>name + k).join('・')), icon('right', 16));
}

function inboxView(){
  const n = inboxCount();
  tmTitle.textContent = n ? `確認待ち ${n}件` : '確認待ち';
  const section = (title, right, rows)=>{ if(rows.length) tmBody.append(h('div', {class:'tm-section'}, sectionHead(title, right), rows)); };
  const meals = mealPending(), rules = mealRuleCandidates(), coupons = sortedCoupons(true), stocks = stockImp.pending;
  section('献立', `${meals.length + rules.length}件`, [
    ...meals.map(m=>linkRow(mealName(m), ['レシートから推測', m.useBy ? `材料の期限 ${mdLabel(m.useBy)}` : ''].filter(Boolean).join('・'), ()=>tmShow(mealReviewView, m.id))),
    ...rules.map(r=>linkRow(`決まり：${r.content}`, '今後もこうするかを選ぶ', ()=>tmShow(mealReviewView, r.id)))]);
  section('クーポン', `${coupons.length}件`, coupons.map(c=>linkRow(c.title || 'クーポン',
    [c.store || '店名不明', toDateInputValue(c.validUntil) ? `期限 ${mdLabel(toDateInputValue(c.validUntil))}` : ''].filter(Boolean).join('・'), ()=>tmShow(tmCouponCandidate, c))));
  section('在庫', `${stocks.length}件`, stocks.map(it=>linkRow(it.itemName || '品名不明', [normText(it.size), '在庫に追加するか選ぶ'].filter(Boolean).join('・'),
    ()=>tmShow(tmStockImportItem, it), {right:`×${Number(it.qty) || 1}`})));
  section('自動で足した分', `今日を含めて${stockImp.autoDays}日`, stockImp.auto.map(it=>{
    const undo = h('button', {type:'button', class:'row-action'}, '取り消す');
    undo.addEventListener('click', ()=>undoStockImport(it, undo));
    return h('div', {class:'link-row'}, h('span', {class:'main'}, h('span', {class:'t1'}, `${it.itemName || '品名不明'} ＋${Number(it.qty) || 0}`),
      h('span', {class:'t2'}, [normText(it.size), it.location, stockImportDay(it) ? `${stockImportDay(it)}のレシート` : ''].filter(Boolean).join('・'))), undo);
  }));
}
// 確認待ちの中身が変わったとき：きょうのボタンと、開いているシートを描き直す
function inboxChanged(){
  renderToday();
  inboxRefresh();
}
// 開いている「確認待ち」を描き直す（スクロールの位置は変えない）。何もなくなったら閉じる
function inboxRefresh(){
  if(!tmIsOpen(inboxView) || tm.busy) return;
  if(inboxEmpty()){ closeSheet(); return; }
  const top = tmBody.scrollTop;
  tmRender();
  tmBody.scrollTop = top;
}
// 1件の確認が終わったとき：前の画面（確認待ちの一覧など）に戻る。戻る先がないか、一覧が空なら閉じる
function inboxBack(){
  if(tm.stack.length < 2){ closeSheet(); return; }
  tm.stack.pop();
  if(tmTop() === inboxView && inboxEmpty()){ closeSheet(); return; }
  tmRender(-1);
}

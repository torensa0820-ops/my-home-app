// 買い物タブ：店（買い物型のリスト）ごとの買う物と、その店で使えるクーポン。下の欄から品目を足す
// 「全クーポン」で、すべてのクーポンを右から重ねて開く（js/nav-stack.js）。クーポンのデータと券の形は js/coupon.js

const SHOP_KEY = 'kurashilog.shopList';
const shopState = {listId:calLoadPref(SHOP_KEY), doneOpen:false};
const shopPage = makePage('shop-page');
let couponPage = null; // 開いている「全クーポン」（開いていなければ null）
shopPage.top.classList.add('orange');
const shopStack = createNavStack(document.getElementById('shop-view'), shopPage.el, {onPop:()=>{ couponPage = null; renderShop(); }});

// 品目の追加欄。描き直しても入力中の文字が消えないよう、1回だけ作る
const shopInput = h('input', {type:'text', placeholder:'買う物を追加', 'aria-label':'買う物を追加', enterKeyHint:'enter'});
const shopAdd = h('form', {class:'add-bar', onsubmit:e=>{ e.preventDefault(); const l = shopList(); if(l) todoQuickAdd(l, shopInput); }},
  shopInput, h('button', {type:'submit', class:'tm-btn'}, '追加'));
shopPage.foot.append(shopAdd);

function shopTabShown(again){
  if(again){
    if(shopStack.depth() > 1) shopStack.pop(); else shopPage.body.scrollTop = 0;
  }
  loadReminders();
}
function shopLists(){ return todoListsOfKind('買い物'); }
function shopList(){ const ls = shopLists(); return ls.find(l=>String(l.id) === shopState.listId) || ls[0] || null; }
function shopSelect(id){
  shopState.listId = String(id);
  calSavePref(SHOP_KEY, shopState.listId);
  renderShop();
  shopPage.body.scrollTop = 0;
}

function renderShop(){ navRender(shopStack, drawShop); }
function drawShop(){
  const lists = shopLists(), cur = shopList();
  const chips = h('div', {class:'x-scroll store-tabs'}, lists.map(l=>h('button', {type:'button', class:'store-tab' + (l === cur ? ' on' : ''), 'aria-pressed':String(l === cur),
    onclick:()=>{ if(l !== cur) shopSelect(l.id); }}, l.name, ' ', rollNumber(h('span'), 'todo:' + l.id, todoOpenCount(l)))));
  shopPage.top.replaceChildren(
    pageHeader('買い物', {right:[h('button', {type:'button', class:'text-btn head-link', onclick:openCouponPage}, icon('ticket', 20), '全クーポン')]}),
    lists.length ? chips : '');
  showSelected(chips);
  const wait = bootView();
  shopAdd.hidden = !cur || !!wait;
  if(wait){ shopPage.body.replaceChildren(wait); return; }
  if(!cur){
    shopPage.body.replaceChildren(h('p', {class:'empty-msg'}, 'リストはまだありません'),
      h('button', {type:'button', class:'cancel-btn', onclick:()=>openSheet('todo', tmTodoListNewView)}, '＋ 新しいリスト'));
    return;
  }
  const items = todoItemsOf(cur).sort(todoByDue);
  const stock = todoStockMap();
  const open = items.filter(i=>todoIsOpen(todoShown(i)));
  const later = items.filter(i=>todoIsLater(todoShown(i)));
  const done = todoDoneEntries(cur);
  shopPage.body.replaceChildren(h('div', {class:'shop-body'},
    h('div', {class:'tickets'}, todoStoreCoupons(cur).map(c=>couponTicket(c, {store:!!storePrefix(cur.store, c.store)}))),
    sectionHead('買う物', `残り ${todoOpenCount(cur)}件`),
    open.length ? open.map(i=>todoItemRow(i, cur, {stock})) : h('p', {class:'empty-msg small'}, '買う物はありません'),
    h('button', {type:'button', class:'text-btn more-add', onclick:()=>openSheet('todo', tmTodoItemView, null, cur,
      {draft:shopInput.value, onAdded:()=>{ shopInput.value = ''; }})}, '＋ 個数・メモ・期限を付けて追加'),
    later.length ? [sectionHead('今後の予定'), later.map(i=>todoItemRow(i, cur, {stock}))] : '',
    done.length ? todoFold(`カゴに入れた ${done.length}件`, shopState, 'doneOpen', done.map(({i})=>todoItemRow(i, cur, {done:true}))) : ''));
}
// 左右のスワイプで、隣の店に変える
function shopStep(dir){ const ls = shopLists(); return ls[ls.indexOf(shopList()) + dir]; }
createCategorySwipe(document.getElementById('shop-view'), {
  canStart:()=>!couponPage && !shopStack.busy(),
  target:()=>shopPage.body.querySelector('.shop-body'),
  canStep:dir=>!!shopStep(dir),
  step:dir=>shopSelect(shopStep(dir).id),
});

// ---------- 全クーポン ----------
function openCouponPage(){
  if(shopStack.busy() || shopStack.depth() > 1) return;
  couponPage = makePage();
  couponPage.top.append(pageHeader('クーポン', {back:{label:'買い物に戻る', run:()=>shopStack.pop()}}));
  drawCouponPage();
  shopStack.push(couponPage.el);
}
// 店ごとに、期限の近い順で並べる（店の順も、いちばん期限の近いクーポンの順）
function drawCouponPage(){
  if(!couponPage) return;
  const wait = bootView() || (couponErr ? loadErrorView(couponErr, ()=>loadCoupons()) : null);
  if(wait){ couponPage.body.replaceChildren(wait); return; }
  const stores = new Map();
  sortedCoupons().forEach(c=>{
    const k = storeKey(c.store);
    if(!stores.has(k)) stores.set(k, []);
    stores.get(k).push(c);
  });
  couponPage.body.replaceChildren(...(stores.size ? [...stores.values()].flatMap(cs=>[sectionHead(cs[0].store || '店名不明'),
    h('div', {class:'tickets'}, cs.map(c=>couponTicket(c, {full:true})))]) : [h('p', {class:'empty-msg'}, '使えるクーポンはありません')]));
}

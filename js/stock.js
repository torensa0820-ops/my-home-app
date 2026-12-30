// 在庫タブ：「⚠️」（少ない物・期限が近い物）とカテゴリの切り替え、検索と絞り込み、一覧（賞味期限・容量ごとのロットを商品ごとにまとめて表示）、登録、商品の編集と削除

// ---------- 在庫 ----------
// 在庫は1行＝1ロット（賞味期限・容量ごと）。画面では商品名ごとにまとめて表示する
// 容量（size）は「2L」のような文字。空は普段の量
function groupStock(){
  const map = new Map();
  stockCache.forEach(r=>{
    const name = String(r.itemName);
    if(!map.has(name)) map.set(name, []);
    map.get(name).push(r);
  });
  // 期限の早い順（期限なしは最後）。同じ期限なら容量の空（通常）を先にする
  const expKey = r=>toDateInputValue(r.expirationDate) || '9999-99-99';
  return [...map.entries()].map(([name, lots])=>{
    lots.sort((a,b)=>expKey(a).localeCompare(expKey(b)) || lotSize(a).localeCompare(lotSize(b)));
    const pick = key=>(lots.find(l=>l[key]) || {})[key] || '';
    // 買う目安は 0 も有効な値なので pick を使わない
    const reorderAt = lots.map(l=>parseReorderAt(l.reorderAt)).find(v=>v !== '') ?? '';
    const buyFlag = lots.some(l=>normText(l.buyFlag) === BUY_FLAG);
    return {name, lots, category:pick('category'), location:pick('location'), tags:pick('tags'), modelNumber:pick('modelNumber'), reorderAt, buyFlag};
  });
}

// ---------- 買う物 ----------
// 買う物になった商品は、GAS が買い物リストに行を作る（gas/reminder.js の syncStockReminders）
// 印の値（BUY_FLAG）・買う目安の読み方（parseReorderAt）・買う物の判定（stockBuyReason）は gas/shared.js（GAS と共通）
let stockSheetColumns = []; // 在庫シートの列名。reorderAt・buyFlag・size の列がない古いシートでは、その機能を画面に出さない

function stockTotal(g){ return g.lots.reduce((s,l)=>s + (Number(l.stock) || 0), 0); }
// なぜ買う物なのかの説明。買う物でなければ ''
function buyReason(g){
  return stockBuyReason({total:stockTotal(g), reorderAt:g.reorderAt, buyFlag:g.buyFlag,
    stockTag:splitTags(g.tags).includes('ストック'), model:!!g.modelNumber});
}
function isBuyItem(g){ return buyReason(g) !== ''; }
// 「買い物リストに入れる」を出すか。個数が1個でも、開けたばかりか残りわずかかは数字で分からないので手で印を付ける
function canMemoBuy(g){
  return stockSheetColumns.includes('buyFlag') && stockTotal(g) === 1 && g.reorderAt === '' && !g.modelNumber;
}
// 買い物リストに入れる・外す（buyFlag の印。GAS が買い物リストの行を作る・自動で完了にする）。画面はすぐに切り替え、失敗したら元に戻す
function toggleBuyFlag(g){
  const prev = g.lots.map(l=>l.buyFlag);
  const undo = ()=>{ g.lots.forEach((l,i)=>{ l.buyFlag = prev[i]; }); renderStockList(); };
  const on = !g.buyFlag;
  g.lots.forEach(l=>{ l.buyFlag = on ? BUY_FLAG : ''; });
  renderStockList();
  postToGas({type:'stock', action:'setBuyFlag', target:g.name, value:on})
    .then(res=>{
      if(res.status !== 'success'){ undo(); toastError(res.message || '更新に失敗しました'); return; }
      toast(on ? '買い物リストに入れました' : '買い物リストから外しました');
      loadReminders();
    })
    // 時間切れでも GAS 側では更新済みのことがあるため、一覧を読み込み直して実際の状態に合わせる
    .catch(err=>{ undo(); toastError(errMsg(err)); loadStock(); loadReminders(); });
}
function makeBuyButton(g){
  return h('button', {type:'button', class:'buy-btn' + (g.buyFlag ? ' on' : ''), 'aria-pressed':String(g.buyFlag), onclick:()=>toggleBuyFlag(g)}, icon('cart', 17), g.buyFlag ? '買い物リストに入れ済み' : '買い物リストに入れる');
}

// ---------- カテゴリ ----------
// 見出しはこの順に並べ、ほかのカテゴリは件数の多い順で後ろに足す。カテゴリが空の商品は「未分類」に出す
const STOCK_CATEGORIES = ['食品', '日用品', '医薬品', '家具・家電', '住宅設備', 'PC周辺機器'];

function stockCategoryOf(g){ return g.category || UNCATEGORIZED; }
// カテゴリの入力候補（決まったカテゴリと、登録済みのほかのカテゴリ）
function stockCategoryOptions(){
  const extra = uniqSorted(stockCache.map(r=>r.category)).filter(c=>!STOCK_CATEGORIES.includes(c) && c !== UNCATEGORIZED);
  return [...STOCK_CATEGORIES, ...extra];
}
// タグの候補：カテゴリ c の商品に付いているタグと、在庫全体のタグ
function stockTagsOf(c){ return groupStock().filter(g=>stockCategoryOf(g) === c).flatMap(g=>splitTags(g.tags)); }
function stockAllTags(){ return uniqSorted(stockCache.flatMap(r=>splitTags(r.tags))); }
// 登録・編集画面のタグの候補を、カテゴリの欄で選んだカテゴリのタグにする（選び直すたびに合わせる）。合わせる関数を返す
function stockTagSync(picker, catSelect, catInput){
  const sync = categoryTagSync(picker, ()=>[getHybridValue(catSelect, catInput)], stockTagsOf, stockAllTags);
  catSelect.addEventListener('change', sync);
  catInput.addEventListener('input', sync);
  return sync;
}
// 期限の表示（「期限 10/5」）と、3日以内・期限切れの判定
function expInfo(lot){
  const exp = toDateInputValue(lot.expirationDate);
  if(!exp) return {label:'', cls:''};
  const days = daysFromToday(exp);
  return {label:`期限 ${mdLabel(exp)}`, cls: days < 0 ? 'expired' : days <= 3 ? 'soon' : ''};
}
// ロットの容量（空は普段の量）
function lotSize(lot){ return normText(lot.size); }
// 複数ロットの商品の、ロットの行のラベル（「2L ・ 期限 12/5」）
// 容量が空のロットは、ほかのロットに容量があるとき（anySize）だけ「通常サイズ」と出す
function lotLabel(lot, anySize){
  const e = expInfo(lot);
  const size = lotSize(lot) || (anySize ? '通常サイズ' : '');
  if(!size && !e.label) return h('span', {class:'lot-exp'}, '期限なし');
  return h('span', {class:'lot-exp'}, size, size && e.label ? '・' : '', e.label ? h('span', {class:'exp ' + e.cls}, e.label) : '');
}

// ---------- 画面 ----------
// tab：選んでいる切り替え。care＝「⚠️」（少ない・期限が近い）、食品、日用品、other＝ほかのカテゴリ（カテゴリごとの見出しを付ける）
// q：検索の文字。cats・tags・mode：絞り込み。検索か絞り込みをしている間は、切り替えに関係なく全体から探して、カテゴリの見出しを付けて出す
// kept：「⚠️」で個数を変えた商品。足りて条件から外れても、タブを移るまでは同じ場所に残す（行が詰まって、続けて押した指が隣の商品に当たるのを防ぐ）
const STOCK_TAB_KEY = 'kurashilog.stockTab';
const STOCK_TABS = ['care', '食品', '日用品', 'other'];
const stockView = {tab:STOCK_TABS.includes(stockSavedTab()) ? stockSavedTab() : 'care', q:'', cats:new Set(), tags:new Set(), mode:'any', kept:{low:new Set(), near:new Set()}, err:null};
function stockSavedTab(){ try { return localStorage.getItem(STOCK_TAB_KEY) || ''; } catch(_){ return ''; } }

const stockPage = makePage('stock-page');
const stockSearch = h('input', {type:'search', placeholder:'商品名・場所・タグ', 'aria-label':'商品名・場所・タグでさがす', enterKeyHint:'search',
  oninput:()=>{ stockView.q = stockSearch.value; renderStockList(); stockPage.body.scrollTop = 0; },
  onkeydown:e=>{ if(e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) stockSearch.blur(); }});
const stockFilterBtn = h('button', {type:'button', class:'filter-btn', 'aria-label':'絞り込む', onclick:()=>{
  // まだ絞り込んでいなければ、見ているカテゴリを選んだ状態から始める
  if(!stockFiltering() && ['食品', '日用品'].includes(stockView.tab)) stockView.cats.add(stockView.tab);
  openSheet('stock', tmStockFilterView);
}}, icon('filter', 20));
const stockSeg = h('div', {class:'stock-seg', role:'group', 'aria-label':'在庫の切り替え'});
stockPage.top.append(pageHeader('在庫', {right:[headAdd('登録', ()=>openSheet('stock', tmStockAddView))]}),
  h('div', {class:'search-row'}, h('label', {class:'search-box'}, icon('search', 20), stockSearch), stockFilterBtn), stockSeg);
document.getElementById('stock-panel').append(stockPage.el);

const stockFilterCount = ()=>stockView.cats.size + stockView.tags.size;
function stockFiltering(){ return stockFilterCount() > 0 || !!normText(stockView.q); }
function stockTabShown(again){
  stockView.kept.low.clear();
  stockView.kept.near.clear();
  if(again) stockPage.body.scrollTop = 0;
  renderStockList();
}
// 切り替えを押したら、検索と絞り込みは外す
function stockSelectTab(tab){
  stockView.tab = tab;
  try { localStorage.setItem(STOCK_TAB_KEY, tab); } catch(_){}
  stockView.kept.low.clear();
  stockView.kept.near.clear();
  stockClearFilter();
  stockPage.body.scrollTop = 0;
}
function stockClearFilter(){
  stockView.q = stockSearch.value = '';
  stockView.cats.clear();
  stockView.tags.clear();
  renderStockList();
}
// 検索と絞り込みの条件に合うか（カテゴリはいずれか、タグは mode、文字は商品名・収納場所・タグ・型番のどれかに含む）
function stockMatches(g){
  if(stockView.cats.size && !stockView.cats.has(stockCategoryOf(g))) return false;
  const tags = splitTags(g.tags);
  if(stockView.tags.size && ![...stockView.tags][stockView.mode === 'all' ? 'every' : 'some'](t=>tags.includes(t))) return false;
  const fold = v=>String(v || '').normalize('NFKC').toLowerCase();
  const text = fold([g.name, g.location, g.tags, g.modelNumber].join(' '));
  return fold(stockView.q).split(/\s+/).every(w=>text.includes(w));
}
const stockIsNear = g=>g.lots.some(l=>Number(l.stock) > 0 && expInfo(l).cls !== '');

function renderStockList(){
  const all = groupStock();
  const filtering = stockFiltering();
  const tabOf = g=>['食品', '日用品'].includes(stockCategoryOf(g)) ? stockCategoryOf(g) : 'other';
  const count = t=>all.filter(g=>tabOf(g) === t).length;
  stockSeg.replaceChildren(...STOCK_TABS.map(t=>h('button', {type:'button', class:!filtering && stockView.tab === t ? 'on' : '', 'aria-pressed':String(!filtering && stockView.tab === t),
    onclick:()=>stockSelectTab(t)}, t === 'care' ? h('span', {class:'care', role:'img', 'aria-label':'気にする物'}, '⚠️') : [t === 'other' ? 'ほか' : t, ' ', String(count(t))])));
  stockFilterBtn.classList.toggle('on', stockFilterCount() > 0);
  const box = h('div', {id:'stock-list'});
  stockPage.body.replaceChildren(box);
  const wait = bootView() || (stockView.err ? loadErrorView(stockView.err, ()=>loadStock()) : null);
  if(wait){ box.append(wait); return; }
  if(!all.length){ box.append(h('p', {class:'empty-msg'}, 'まだ登録された商品がありません')); return; }
  const byCategory = gs=>categoryCounts(gs.map(stockCategoryOf), STOCK_CATEGORIES)
    .forEach(({name})=>box.append(sectionHead(name), ...gs.filter(g=>stockCategoryOf(g) === name).map(g=>stockRow(g))));
  if(filtering){
    const hit = all.filter(stockMatches);
    box.append(stockFilterStatus(hit.length));
    byCategory(hit);
    if(!hit.length) box.append(h('p', {class:'empty-msg'}, '該当する商品がありません'));
  } else if(stockView.tab === 'care'){
    const low = all.filter(g=>isBuyItem(g) || stockView.kept.low.has(g.name));
    const near = all.filter(g=>!low.includes(g) && (stockIsNear(g) || stockView.kept.near.has(g.name)));
    if(low.length) box.append(sectionHead('少ない', '買い物リストに入っています'), ...low.map(g=>stockRow(g, true)));
    if(near.length) box.append(sectionHead('期限が近い'), ...near.map(g=>stockRow(g, true)));
    if(!low.length && !near.length) box.append(h('p', {class:'empty-msg'}, '該当する商品がありません'));
  } else if(stockView.tab === 'other') byCategory(all.filter(g=>tabOf(g) === 'other'));
  else box.append(...all.filter(g=>tabOf(g) === stockView.tab).map(g=>stockRow(g)));
}
// 絞り込みの結果の件数と、外せる条件
function stockFilterStatus(n){
  const chip = (set, v)=>h('button', {type:'button', class:'chip on', onclick:()=>{ set.delete(v); renderStockList(); }}, `${v} ×`);
  return h('div', {class:'filter-status'}, h('b', {}, `${n}件`),
    h('div', {class:'x-scroll'}, [...stockView.cats].map(c=>chip(stockView.cats, c)), [...stockView.tags].map(t=>chip(stockView.tags, t))),
    h('button', {type:'button', class:'text-btn', onclick:stockClearFilter}, '絞り込みを解除'));
}
// 1商品の行：名前（押すと編集）・期限・収納場所など・＋−。care：「⚠️」の行（買い物リストに入っていることは見出しに書いてあるので出さない）
function stockRow(g, care = false){
  const model = !!g.modelNumber; // 型番を入れた商品（家具・家電や設備）は個数を増減しないので、＋−を出さず、型番を表示する
  const single = model || g.lots.length === 1;
  const exp = single && !model ? expInfo(g.lots[0]) : null;
  const buyBtn = canMemoBuy(g);
  const parts = [
    exp && exp.label ? h('span', {class:'exp ' + exp.cls}, exp.label) : '',
    exp ? lotSize(g.lots[0]) : '',
    g.location, model ? `型番 ${g.modelNumber}` : '',
    care ? '' : splitTags(g.tags).join('・'),
    model ? '' : g.reorderAt !== '' ? `${g.reorderAt}個以下で買う` : isBuyItem(g) && !care && !buyBtn ? '買い物リストにあり' : '',
  ].filter(Boolean);
  const info = h('button', {type:'button', class:'stock-info', onclick:()=>openItemEditor(g)},
    h('span', {class:'t1'}, g.name), parts.length ? h('span', {class:'t2'}, parts.flatMap((p, n)=>n ? ['・', p] : [p])) : '');
  return h('div', {class:'stock-row', 'data-name':g.name},
    h('div', {class:'stock-main'}, info,
      model ? icon('right', 16) : single ? makeStepper(g.lots[0]) : h('span', {class:'stock-total'}, '計 ', rollNumber(h('span'), 'total:' + g.name, stockTotal(g)))),
    single ? '' : g.lots.map(l=>h('div', {class:'lot'}, lotLabel(l, g.lots.some(lotSize)), makeStepper(l))),
    buyBtn ? makeBuyButton(g) : '');
}
// 左右のスワイプで切り替える（一覧だけを横に送る）
createCategorySwipe(stockPage.body, {
  canStart:()=>!stockFiltering() && boot.state === 'ok',
  target:()=>document.getElementById('stock-list'),
  canStep:dir=>!!STOCK_TABS[STOCK_TABS.indexOf(stockView.tab) + dir],
  step:dir=>stockSelectTab(STOCK_TABS[STOCK_TABS.indexOf(stockView.tab) + dir]),
});

// ---------- 個数の＋− ----------
// ロットの個数を＋−するボタン（idで更新）
// 個数で「買い物リストに入れる」や「⚠️」の中身が変わるので、そのたびに一覧を描き直す
// 続けて押したときは、最後に押してから BUMP_WAIT_MS 待ち、足した数をまとめて1回で送る（GAS の呼び出しを減らす）
const BUMP_WAIT_MS = 600;
const pendingBumps = new Map(); // ロットの id → {delta：まだ送っていない数, timer}
const bumpsInFlight = new Set(); // 送っている途中の書き込み
function makeStepper(lot){
  const count = rollNumber(h('span', {class:'count'}), 'lot:' + lot.id, Number(lot.stock) || 0);
  const bump = delta=>{
    stockReader.changed();
    const g = groupStock().find(x=>x.lots.some(l=>l.id === lot.id));
    if(isBuyItem(g)) stockView.kept.low.add(g.name);
    if(stockIsNear(g)) stockView.kept.near.add(g.name);
    lot.stock = (Number(lot.stock) || 0) + delta;
    // 増えたら GAS 側で buyFlag の印が外れるので、画面でも同じ商品の全ロットから外す
    if(delta > 0) stockCache.forEach(r=>{ if(String(r.itemName) === String(lot.itemName)) r.buyFlag = ''; });
    renderStockList();
    renderToday();
    const p = pendingBumps.get(lot.id) || {delta:0};
    p.delta += delta;
    clearTimeout(p.timer);
    p.timer = setTimeout(()=>sendBump(lot.id), BUMP_WAIT_MS);
    pendingBumps.set(lot.id, p);
  };
  return h('div', {class:'stepper'},
    h('button', {type:'button', 'aria-label':`${lot.itemName}を減らす`, onclick:()=>bump(-1)}, icon('minus', 18, 2.6)), count,
    h('button', {type:'button', 'aria-label':`${lot.itemName}を増やす`, onclick:()=>bump(1)}, icon('plus', 18, 2.6)));
}
// まとめた数を送る
function sendBump(id){
  const p = pendingBumps.get(id);
  pendingBumps.delete(id);
  if(!p) return Promise.resolve();
  clearTimeout(p.timer);
  if(!p.delta) return Promise.resolve(); // ＋と−で打ち消した
  const req = postToGas({type:'stock', action:'bump', id, value:p.delta})
    .then(res=>{ if(res.status !== 'success') throw new Error(res.message || '更新に失敗しました'); })
    // 失敗したら一覧を読み込み直して実際の個数に合わせる（時間切れでも GAS 側では更新済みのことがある）
    .catch(err=>{ toastError(errMsg(err)); setTimeout(()=>loadStock()); })
    .finally(()=>bumpsInFlight.delete(req));
  bumpsInFlight.add(req);
  return req;
}
// 待っている分をすぐに送り、送っている途中のものと合わせて終わるのを待つ
// （一覧を読み込み直す前に呼ぶ。先に読むと、まだ書いていない古い個数で画面を描き直してしまう）
function flushBumps(){
  [...pendingBumps.keys()].forEach(sendBump);
  return Promise.all([...bumpsInFlight]);
}
// アプリを閉じる・ほかのアプリに切り替えるときは、待たずに送る
document.addEventListener('visibilitychange', ()=>{ if(document.hidden) flushBumps(); });

// ---------- 読み込み ----------
// 読み込み直す前に、＋−のまだ送っていない分を送る。読んでいる間に＋−を押したら、その返事は古いので読み直す
const stockReader = freshReader(()=>getFromGas('action=getStock'), async()=>{ while(pendingBumps.size || bumpsInFlight.size) await flushBumps(); });
// preloaded：起動時にまとめて取得したデータ（あれば通信しない）
function loadStock(preloaded){
  return (preloaded ? Promise.resolve(preloaded) : stockReader.read())
    .then(rows=>{
      if(!rows) return;
      stockCache = rows;
      stockSheetColumns = Object.keys(rows[0] || {});
      stockView.err = null;
      // 名称変更・削除で無くなったカテゴリ・タグは、絞り込みからも外す
      const cats = groupStock().map(stockCategoryOf), tags = stockAllTags();
      stockView.cats.forEach(c=>{ if(!cats.includes(c)) stockView.cats.delete(c); });
      stockView.tags.forEach(t=>{ if(!tags.includes(t)) stockView.tags.delete(t); });
      renderStockList();
      renderShop(); // 買う物の行に在庫の数を出している
      renderToday();
    })
    .catch(err=>{ stockView.err = err; renderStockList(); });
}

// ---------- 絞り込み ----------
// 選ぶたびに、下の「N件を表示」の数が変わる。カテゴリはいずれか、タグは「いずれか」か「すべて」を選べる
function tmStockFilterView(){
  tmTitle.textContent = '絞り込む';
  const all = groupStock();
  const toggle = (set, v)=>{ if(set.has(v)) set.delete(v); else set.add(v); draw(); };
  const cats = h('div', {class:'chips'}), tagBox = h('div', {class:'chips'});
  const search = h('input', {type:'search', placeholder:'タグの名前', 'aria-label':'タグを検索', oninput:()=>draw()});
  const mode = tmChoice(['いずれかを含む', 'すべてを含む'], stockView.mode === 'all', ()=>{ stockView.mode = mode.value() ? 'all' : 'any'; draw(); });
  const show = h('button', {type:'button', class:'tm-btn', onclick:closeSheet});
  const counts = tmTagCounts();
  function draw(){
    const chip = (set, name, n)=>h('button', {type:'button', class:'chip' + (set.has(name) ? ' on' : ''), 'aria-pressed':String(set.has(name)), onclick:()=>toggle(set, name)}, `${name} ${n}`);
    cats.replaceChildren(...categoryCounts(all.map(stockCategoryOf), STOCK_CATEGORIES).map(c=>chip(stockView.cats, c.name, c.count)));
    const q = search.value.trim().toLowerCase();
    // 候補は、選んでいるカテゴリの商品に付いているタグ（選んでも0件になるタグを出さない）と、選んでいるタグ
    const usable = uniqSorted([...all.filter(g=>!stockView.cats.size || stockView.cats.has(stockCategoryOf(g))).flatMap(g=>splitTags(g.tags)), ...stockView.tags]);
    const shown = usable.filter(t=>!q || t.toLowerCase().includes(q));
    tagBox.replaceChildren(...(shown.length ? shown.map(t=>chip(stockView.tags, t, counts[t] || 0)) : [h('p', {class:'tm-note'}, usable.length ? '該当するタグがありません' : 'タグはまだありません')]));
    show.textContent = `${all.filter(stockMatches).length}件を表示`;
    renderStockList();
    stockPage.body.scrollTop = 0;
  }
  tmBody.append(field('カテゴリ（いずれかを含む）', cats), field('タグの条件', mode.el), field('タグを検索', search), field('タグ', tagBox),
    linkRow('タグを管理', '', ()=>tmShow(tmListView)));
  tmFoot.append(h('div', {class:'tm-pair'}, h('button', {type:'button', class:'cancel-btn fit', onclick:()=>{ stockClearFilter(); tmRender(); }}, '解除'), show));
  draw();
}

// ---------- 登録 ----------
// 登録済みの商品名なら、カテゴリ・収納場所・タグ・型番を入れておく（買い足し用）。入力中は、名前の合う登録済みの商品を候補に出す
function tmStockAddView(){
  tmTitle.textContent = '在庫を登録';
  const name = h('input', {type:'text', placeholder:'例：ティッシュ', enterKeyHint:'done'});
  const hints = h('div', {class:'chips name-hints'});
  const known = h('p', {class:'tm-note'});
  const count = numberStepper(1);
  const catSelect = h('select');
  const catInput = h('input', {type:'text', class:'hybrid-input', placeholder:'新しいカテゴリを入力'});
  setupHybrid(catSelect, catInput, stockCategoryOptions());
  // 見ているカテゴリ（絞り込みで1つだけ選んでいれば、それ）を最初に選んでおく
  const cats = stockFiltering() ? [...stockView.cats] : [stockView.tab];
  setHybridValue(catSelect, catInput, cats.length === 1 && stockCategoryOptions().includes(cats[0]) ? cats[0] : '');
  const locSelect = h('select');
  const locInput = h('input', {type:'text', class:'hybrid-input', placeholder:'新しい収納場所を入力'});
  setupHybrid(locSelect, locInput, uniqSorted(stockCache.map(r=>r.location)));
  const chips = h('div', {class:'chips', id:'s-tags-chips'});
  const tagInput = h('input', {type:'text', id:'s-tags-input', placeholder:'新しいタグを入力して改行で追加'});
  const hasSize = stockSheetColumns.includes('size');
  const exp = h('input', {type:'date'}), size = h('input', {type:'text', placeholder:'通常'}), model = h('input', {type:'text', placeholder:'例：EC-CT12'});
  const more = h('details', {class:'fold'}, h('summary', {}, '賞味期限・容量・型番（任意）'),
    h('div', {class:'pair'}, field('賞味期限', exp), hasSize ? field('容量', size) : ''),
    hasSize ? h('p', {class:'tm-note'}, '普段と違う容量の物を買ったときだけ入れます（例：2L、1200g）。空なら普段の量として扱います。') : '',
    field('型番', model, h('p', {class:'tm-note'}, '型番を入れた商品は家具・家電や設備の記録として扱い、一覧では個数の＋−の代わりに型番を表示します。')));
  const save = h('button', {type:'button', class:'tm-btn'}, 'この商品を登録');
  tmBody.append(field('商品名', name, hints, known), field('個数', count.el),
    h('div', {class:'pair'}, field('カテゴリ', catSelect, catInput), field('収納場所', locSelect, locInput)),
    field('タグ（複数選択可）', chips, tagInput, h('p', {class:'tm-note'}, TAG_LIMIT_NOTE),
      h('p', {class:'tm-note'}, 'タグ「ストック」を付けた商品は、撮ったレシートにあれば夜に自動で個数を足します。')), more);
  tmFoot.append(save);

  const picker = createTagPicker('s-tags-chips', 's-tags-input');
  picker.render(stockAllTags());
  const syncTags = stockTagSync(picker, catSelect, catInput);
  syncTags();
  const groups = groupStock();
  let filled = ''; // 登録済みの内容を入れた商品名（同じ名前のまま、直した内容を上書きしない）
  const drawName = ()=>{
    const q = normText(name.value);
    const g = groups.find(x=>normText(x.name) === q);
    hints.replaceChildren(...(q && !g ? groups.filter(x=>normText(x.name).toLowerCase().includes(q.toLowerCase())).slice(0, 4) : [])
      .map(x=>h('button', {type:'button', class:'chip', onclick:()=>{ name.value = x.name; drawName(); }}, x.name)));
    known.textContent = g ? `「${g.name}」は在庫に登録済みです。賞味期限${hasSize ? 'と容量' : ''}が同じなら個数を足します。` : '';
    if(!g || filled === g.name) return;
    filled = g.name;
    setHybridValue(catSelect, catInput, g.category);
    setHybridValue(locSelect, locInput, g.location);
    picker.set(splitTags(g.tags));
    syncTags();
    model.value = g.modelNumber || '';
    more.open = true; // 買い足しは期限を入れることが多い
  };
  name.addEventListener('input', drawName);
  name.focus();

  save.addEventListener('click', ()=>{
    const target = normText(name.value);
    if(!target){ toastError('商品名を入力してください'); name.focus(); return; }
    save.disabled = true;
    save.textContent = '保存中…';
    tm.busy = true;
    postToGas({type:'stock', target, value:Number(count.input.value) || 0, category:getHybridValue(catSelect, catInput), location:getHybridValue(locSelect, locInput),
      tags:picker.value(), expirationDate:exp.value, size:normText(size.value), modelNumber:normText(model.value)})
      .then(res=>{
        if(res.status !== 'success') throw new Error(res.message || '登録に失敗しました');
        tm.busy = false;
        closeSheet();
        toast('登録しました');
        loadStock();
      })
      .catch(err=>{ tm.busy = false; toastError(errMsg(err)); save.disabled = false; save.textContent = 'この商品を登録'; });
  });
}

// ---------- 編集 ----------
function openItemEditor(g){ openSheet('stock', tmItemView, g); }
// 商品の編集：商品情報（全ロット共通）と、賞味期限・容量ごとの個数（ロット）をまとめて保存する
function tmItemView(g){
  tmTitle.textContent = '商品を編集';
  const name = h('input', {type:'text', value:g.name});
  const catSelect = h('select');
  const catInput = h('input', {type:'text', class:'hybrid-input', placeholder:'新しいカテゴリを入力'});
  setupHybrid(catSelect, catInput, stockCategoryOptions());
  setHybridValue(catSelect, catInput, g.category);
  const locSelect = h('select');
  const locInput = h('input', {type:'text', class:'hybrid-input', placeholder:'新しい収納場所を入力'});
  setupHybrid(locSelect, locInput, uniqSorted(stockCache.map(r=>r.location)));
  if(g.location) locSelect.value = g.location;
  const chips = h('div', {class:'chips', id:'e-tags-chips'});
  const tagInput = h('input', {type:'text', id:'e-tags-input', placeholder:'新しいタグを入力して改行で追加'});
  const model = h('input', {type:'text', value:g.modelNumber || ''});
  const hasReorder = stockSheetColumns.includes('reorderAt');
  const reorder = h('input', {type:'number', min:'0', step:'1', inputMode:'numeric', value:g.reorderAt});
  const save = h('button', {type:'button', class:'tm-btn tm-wide'}, '保存');

  // 賞味期限・容量ごとの行。既存ロットは id を持ち、×で消すと deleteIds に入る
  // size の列がない古いシートでは、容量の欄を出さない
  const hasSize = stockSheetColumns.includes('size');
  const lotClass = 'lot-edit' + (hasSize ? '' : ' no-size');
  const lotRows = [];
  const deleteIds = [], deleteWas = {}; // deleteWas：消した行の、シートを開いたときの個数（id → 個数）
  const lotList = h('div');
  const addLotRow = (lot)=>{
    const exp = h('input', {type:'date', value:lot ? toDateInputValue(lot.expirationDate) : '', 'aria-label':'賞味期限'});
    const size = h('input', {type:'text', value:lot ? lotSize(lot) : '', placeholder:'通常', 'aria-label':'容量'});
    const was = lot ? Number(lot.stock) || 0 : undefined; // 開いたときの個数。GAS が、ほかの端末で変わっていないかを比べる
    const count = h('input', {type:'number', value:lot ? was : 1, inputMode:'numeric', 'aria-label':'個数'});
    const entry = {id: lot ? lot.id : undefined, was, exp, size, count};
    const row = h('div', {class:lotClass}, exp, hasSize ? size : '', count,
      h('button', {type:'button', class:'lot-remove', 'aria-label':'この行を削除', onclick:()=>{
        if(lotRows.length <= 1){ toastError('行は1つ以上必要です（商品ごと消すときは「長押しで削除」から）'); return; }
        if(entry.id !== undefined){ deleteIds.push(entry.id); deleteWas[entry.id] = was; }
        lotRows.splice(lotRows.indexOf(entry), 1);
        row.remove();
      }}, '×'));
    lotRows.push(entry);
    lotList.append(row);
  };
  g.lots.forEach(addLotRow);

  const reorderField = hasReorder ? field('買う目安', reorder,
    h('p', {class:'tm-note'}, '合計がこの個数以下になったら、買い物リストに自動で入れます。天然水など本数で判断できる物に入れてください。空欄なら、残り1個のときに「買い物リストに入れる」を押して判断します。')) : '';
  tmBody.append(
    field('商品名', name),
    h('div', {class:'field'},
      h('div', {class:lotClass + ' lot-head'}, h('label', {}, '賞味期限'), hasSize ? h('label', {}, '容量') : '', h('label', {}, '個数'), h('span')),
      lotList,
      h('button', {type:'button', class:'cancel-btn', onclick:()=>addLotRow(null)}, hasSize ? '＋ 期限・容量の違う物を追加' : '＋ 賞味期限を追加'),
      h('p', {class:'tm-note'}, hasSize
        ? '賞味期限や容量の違う物を買い足したときは、行を追加して個数を入れてください。容量は「2L」「1200g」のように入れ、普段の量の物は空のままにします。'
        : '賞味期限の違うものを買い足したときは、行を追加して期限ごとに個数を入れてください。')),
    reorderField,
    h('div', {class:'pair'}, field('カテゴリ', catSelect, catInput), field('収納場所', locSelect, locInput)),
    field('タグ（複数選択可）', chips, tagInput,
      h('p', {class:'tm-note'}, TAG_LIMIT_NOTE),
      h('p', {class:'tm-note'}, 'タグ「ストック」を付けると、撮ったレシートにあれば夜に自動で個数を足します。')),
    field('型番', model),
    stockDeleteSection(g)
  );
  tmFoot.append(save);

  // タグ候補はカテゴリの欄で選んだカテゴリのタグ。この商品に付いているタグを選択済みにしておく
  const picker = createTagPicker('e-tags-chips', 'e-tags-input');
  splitTags(g.tags).forEach(t=>picker.select(t));
  picker.render(stockAllTags());
  stockTagSync(picker, catSelect, catInput)();

  save.addEventListener('click', ()=>{
    const itemName = normText(name.value);
    if(!itemName){ toastError('商品名を入力してください'); return; }
    const lots = lotRows.map(r=>({id:r.id, expirationDate:r.exp.value, size:hasSize ? normText(r.size.value) : undefined, stock:Number(r.count.value) || 0, was:r.was}));
    const keys = lots.map(l=>l.expirationDate + '|' + (l.size || ''));
    if(new Set(keys).size !== keys.length){ toastError(hasSize ? '同じ賞味期限・容量の行が重複しています' : '同じ賞味期限の行が重複しています'); return; }
    // 数値の欄に数字以外を入れると value が空になるので、badInput でも確かめる
    const reorderText = reorder.value.trim();
    const reorderAt = parseReorderAt(reorderText);
    if(reorder.validity.badInput || (reorderText && reorderAt === '')){ toastError('買う目安は0以上の整数で入れてください'); return; }
    save.disabled = true;
    save.textContent = '保存中…';
    tm.busy = true;
    // 開く前に押した＋−が先に届くのを待つ（後から届くと、自分の＋−とぶつかって断られる）
    flushBumps().then(()=>postToGas({
      type:'stock', action:'editItem', oldName:g.name, itemName,
      category:getHybridValue(catSelect, catInput),
      location:getHybridValue(locSelect, locInput),
      tags:picker.value(),
      modelNumber:normText(model.value),
      reorderAt:hasReorder ? reorderAt : undefined,
      lots, deleteIds, deleteWas
    }))
      .then(async res=>{
        const ok = res.status === 'success';
        // シートの内容が変わっていて断られたときも読み直す（開き直せば、今の個数が出る）
        if(ok || /読み込み直してください/.test(res.message)) await loadStock();
        if(!ok) throw new Error(res.message || '保存に失敗しました');
      })
      .then(()=>{ tm.busy = false; toast('保存しました'); closeSheet(); })
      .catch(err=>{ tm.busy = false; toastError(errMsg(err)); save.disabled = false; save.textContent = '保存'; });
  });
}

// 削除（長押し）。商品単位（その商品の全ロット）。1つのロットだけ消すときは、ロットの行の × で
function stockDeleteSection(g){
  const stock = stockTotal(g);
  const warn = (stock > 0 ? `在庫がまだ ${stock} 個残っています。` : '') + (g.lots.length > 1 ? `期限・容量の異なる${g.lots.length}件をすべて削除します。` : '');
  return h('div', {class:'tm-section tm-danger'},
    h('h3', {}, '削除'),
    warn ? h('p', {class:'tm-note warn'}, warn) : '',
    h('p', {class:'tm-note'}, 'スプレッドシートからこの商品の行が削除されます。元に戻すことはできません。'),
    makeHoldButton('長押しで削除', reset=>{
      tm.busy = true;
      postToGas({type:'stock', action:'delete', target:g.name})
        .then(res=>{
          if(res.status !== 'success') throw new Error(res.message || '削除に失敗しました');
          stockCache = stockCache.filter(r=>String(r.itemName) !== g.name);
          tm.busy = false;
          closeSheet();
          renderStockList();
          renderToday();
          toast(`「${g.name}」を削除しました`);
        })
        .catch(err=>{ tm.busy = false; toastError(errMsg(err)); reset(); });
    }));
}

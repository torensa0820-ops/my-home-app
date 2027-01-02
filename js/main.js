// 起動：タブ切り替え、最新版の読み込み、各タブのデータ読み込み

// ---------- タブ切り替え ----------
// タブの画面は、タブバーと同じ並びで横に並んでいるものとして動かす（右のタブを押したら右から入る）
const tabbar = document.querySelector('nav.tabbar');
const tabButtons = [...tabbar.querySelectorAll('button[data-tab]')]; // 真ん中の「撮る」はタブではない
const tabThumb = tabbar.querySelector('.tab-thumb');
const TAB_ORDER = tabButtons.map(b=>b.dataset.tab);
const tabPanel = tab=>document.getElementById(tab + '-panel');
const activeTab = ()=>tabbar.querySelector('button.active').dataset.tab;
// タブを開いたとき（again：開いているタブをもう一度押した）
const TAB_SHOWN = {today:todayTabShown, shop:shopTabShown, cal:calTabShown, stock:stockTabShown};
let tabSliding = null; // 動いている途中のタブの切り替えを、最後の位置まで送って終わらせる関数
// from のパネルを出し、to のパネルを dir の側（1＝右、-1＝左）から入れる
function slideTabPanels(from, to, dir){
  if(tabSliding) tabSliding();
  from.classList.remove('active');
  to.classList.add('active');
  const ms = motionMs();
  if(!ms) return;
  const els = [from, to];
  from.classList.add('tab-leaving');
  els.forEach(el=>{ el.style.transition = 'none'; });
  from.style.transform = 'translateX(0)';
  to.style.transform = `translateX(${dir * 100}%)`;
  void to.offsetWidth; // 置いた位置を確定させてから動かす
  els.forEach(el=>{ el.style.transition = motionTransition(ms); });
  from.style.transform = `translateX(${-dir * 100}%)`;
  to.style.transform = 'translateX(0)';
  // 動き終わったら transform を外す（付けたままだと、パネルの中の position:fixed の位置がずれる）
  const done = ()=>{
    clearTimeout(timer);
    tabSliding = null;
    from.classList.remove('tab-leaving');
    els.forEach(el=>{ el.style.transition = el.style.transform = ''; });
  };
  const timer = setTimeout(done, ms);
  tabSliding = done;
}
// ---------- タブバーのハイライト（水滴の動き） ----------
// ハイライトの位置 pos（0＝左端のタブ 〜 TAB_ORDER.length - 1＝右端のタブ。途中の値ならタブの間）を毎フレーム計算して動かす
// ・押している間は、指の位置を tabSticky で変換した位置をばねで追う（タブの上で少し引っかかる）
// ・指を離したときやタップしたときは、ばねで行き先へ寄せる（勢いを引き継ぎ、少し行き過ぎてから戻る）
// ・形は動く速さに合わせて横に伸びて縦に縮み、タブの間では少し伸びる。形もばねで追うので、止まるとぷにっと縮んでから戻る
// ・押している間は少し膨らむ
// 「視差効果を減らす」がオンなら、伸び縮みとばねは使わずにすぐ置く
const THUMB_STICK = 0.85;                          // タブの上での引っかかりの強さ（0＝なし 〜 1＝タブの真上で一瞬止まる）
const THUMB_CHASE = {freq:6, damping:0.9};         // 押している間、指の位置を追うばね（1秒に揺れる回数と減衰。速く追い、ほとんど行き過ぎない）
const THUMB_SPRING = {freq:2.4, damping:0.62};     // 行き先へ寄せるばね（減衰が 1 未満だと少し行き過ぎる）
const THUMB_CALM = {freq:4, damping:1};            // 押したのを取りやめたとき、元のタブへ静かに戻すばね（行き過ぎない。形も揺らさない）
const THUMB_SHAPE_SPRING = {freq:4, damping:0.35}; // 形のばね（減衰を小さくして、ぷるっと揺らす）
const THUMB_STRETCH = 0.00018;                     // 動く速さ（px/秒）に対する横の伸び
const THUMB_STRETCH_MAX = 0.35;                    // 速さによる横の伸びの上限
const THUMB_BRIDGE = 0.12;                         // タブの間にいるときの横の伸び
const THUMB_SQUASH = 0.5;                          // 横に伸びた分に対して縦に縮む割合
const THUMB_LIFT = 1.08;                           // 押している間の大きさ
// to：ばねの行き先（null なら止まっている）。chase なら指を追うばね、そうでなければ寄せるばね（calm なら静かに戻すばね）
// onMove(pos)：動いている間、毎フレーム呼ぶ。onSettle()：寄せるばねが行き先で止まったら呼ぶ
const thumb = {pos:TAB_ORDER.indexOf(activeTab()), vel:0, to:null, chase:false, calm:false, held:false, shape:0, shapeVel:0, lift:1, frame:0, last:0, onMove:null, onSettle:null};

// 指の位置 p をハイライトの位置にする（タブの上では動きが鈍く、タブの間では速い。k が 1 以下なら向きは逆にならない）
function tabSticky(p){
  const i = Math.floor(p), f = p - i;
  return i + f - THUMB_STICK * Math.sin(2 * Math.PI * f) / (2 * Math.PI);
}
// 各タブの真ん中の位置（px）。買い物と予定の間には「撮る」があるので、間隔は同じではない
const tabCenters = ()=>tabButtons.map(b=>b.offsetLeft + b.offsetWidth / 2);
// タブの間隔の平均（px）
const tabPitch = ()=>{ const c = tabCenters(); return (c[c.length - 1] - c[0]) / (c.length - 1) || 1; };
// タブの番号の単位の位置 pos を px にする（端より外は、間隔の平均で延ばす）
function tabX(pos){
  const c = tabCenters(), last = c.length - 1;
  if(pos <= 0) return c[0] + pos * tabPitch();
  if(pos >= last) return c[last] + (pos - last) * tabPitch();
  const i = Math.floor(pos);
  return c[i] + (c[i + 1] - c[i]) * (pos - i);
}
// ばねで x を target に dt 秒だけ近づける（[x, v] を返す）
function springStep(x, v, target, {freq, damping}, dt){
  const w = 2 * Math.PI * freq;
  v += (-w * w * (x - target) - 2 * damping * w * v) * dt;
  return [x + v * dt, v];
}
function renderThumb(){
  const sx = thumb.lift * (1 + thumb.shape), sy = thumb.lift * (1 - thumb.shape * THUMB_SQUASH);
  tabThumb.style.transform = `translateX(${tabX(thumb.pos)}px) translateX(-50%) scale(${sx}, ${sy})`;
}
function thumbTick(now){
  const dt = thumb.last ? Math.min(0.032, (now - thumb.last) / 1000) : 0;
  thumb.last = now;
  if(thumb.to !== null){
    const spring = thumb.chase ? THUMB_CHASE : thumb.calm ? THUMB_CALM : THUMB_SPRING;
    for(let t = dt; t > 0; t -= 0.004) [thumb.pos, thumb.vel] = springStep(thumb.pos, thumb.vel, thumb.to, spring, Math.min(t, 0.004));
  }
  const f = thumb.pos - Math.floor(thumb.pos);
  const stretch = thumb.calm ? 0 : Math.min(THUMB_STRETCH_MAX, Math.abs(thumb.vel) * tabPitch() * THUMB_STRETCH) + (thumb.to !== null ? THUMB_BRIDGE * Math.sin(Math.PI * f) : 0);
  for(let t = dt; t > 0; t -= 0.004) [thumb.shape, thumb.shapeVel] = springStep(thumb.shape, thumb.shapeVel, stretch, thumb.calm ? THUMB_CALM : THUMB_SHAPE_SPRING, Math.min(t, 0.004));
  const lift = thumb.held ? THUMB_LIFT : 1;
  thumb.lift += (lift - thumb.lift) * (1 - Math.exp(-dt * 18));
  if(!thumb.chase && thumb.to !== null && Math.abs(thumb.pos - thumb.to) < 0.002 && Math.abs(thumb.vel) < 0.02){
    thumb.pos = thumb.to;
    thumb.vel = 0;
    thumb.to = null;
  }
  renderThumb();
  if(thumb.onMove) thumb.onMove(thumb.pos);
  if(thumb.to === null && thumb.onSettle){ const done = thumb.onSettle; thumb.onSettle = null; done(); }
  const still = thumb.to === null && Math.abs(thumb.shape) < 0.002 && Math.abs(thumb.shapeVel) < 0.02 && Math.abs(lift - thumb.lift) < 0.002;
  if(still){
    thumb.frame = thumb.last = 0;
    thumb.shape = thumb.shapeVel = 0;
    thumb.lift = lift;
    renderThumb();
  } else thumb.frame = requestAnimationFrame(thumbTick);
}
function runThumb(){
  if(!motionMs()){
    // 動かさずに置く
    if(thumb.to !== null) thumb.pos = thumb.to;
    if(!thumb.chase) thumb.to = null;
    thumb.vel = thumb.shape = thumb.shapeVel = 0;
    thumb.lift = 1;
    renderThumb();
    if(thumb.onMove) thumb.onMove(thumb.pos);
    if(thumb.to === null && thumb.onSettle){ const done = thumb.onSettle; thumb.onSettle = null; done(); }
    return;
  }
  if(!thumb.frame) thumb.frame = requestAnimationFrame(thumbTick);
}
// 押している間は膨らませる
function holdThumb(on){
  thumb.held = on;
  runThumb();
}
// 押している間、ハイライトに pos を追わせる
function chaseThumb(pos, onMove = null){
  thumb.chase = true;
  thumb.calm = false;
  thumb.to = pos;
  thumb.onMove = onMove;
  thumb.onSettle = null;
  runThumb();
}
// ハイライトをばねで to のタブへ寄せる（今の勢いのまま。calm なら勢いを消して、揺らさずに戻す）
function springThumb(to, onMove = null, onSettle = null, calm = false){
  thumb.chase = false;
  thumb.calm = calm;
  if(calm) thumb.vel = thumb.shapeVel = 0;
  thumb.to = to;
  thumb.onMove = onMove;
  thumb.onSettle = onSettle;
  runThumb();
}
renderThumb();
window.addEventListener('resize', renderThumb);

// ---------- 触覚 ----------
// Android：navigator.vibrate で、押したりドラッグしたりして選ぶタブが変わるたびに軽く振動させる
// iPhone：navigator.vibrate がなく、iOS 26.5 からはスクリプトでスイッチ（<input type="checkbox" switch>）を押しても振動しない
//   指でスイッチを直接押したときだけ振動するので、バーの上に見えないスイッチ（index.html の .tab-haptic）を重ねておく
//   バーをタップすると振動する。ドラッグしたときは click にならないので振動しない
function haptic(){
  if(navigator.vibrate) navigator.vibrate(8);
}

// ボタンとハイライトを tab の色にする
function markTab(tab){
  tabButtons.forEach(b=>b.classList.toggle('active', b.dataset.tab === tab));
  tabbar.dataset.active = tab;
  document.body.dataset.tab = tab;
}
// タブを離れる前に、入力中の欄のキーボードを閉じる
function leaveTab(){
  if(document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
}
// tab を選ぶ（画面は今のタブから横にスライドさせる）
function selectTab(tab){
  const from = activeTab();
  const again = tab === from;
  leaveTab();
  if(!again){
    const dir = TAB_ORDER.indexOf(tab) > TAB_ORDER.indexOf(from) ? 1 : -1;
    markTab(tab);
    slideTabPanels(tabPanel(from), tabPanel(tab), dir);
  }
  springThumb(TAB_ORDER.indexOf(tab));
  TAB_SHOWN[tab](again);
}
// ほかの画面から tab を開く（開いていれば何もしない）
function goTab(tab){ if(activeTab() !== tab) selectTab(tab); }
// 指やマウスはバーに重ねたスイッチ（.tab-haptic）に当たるので、ボタンの click はキーボードで押したときだけ
// （指で押したときは、下の「タブバーを指で押す・ドラッグする」で切り替える）
tabButtons.forEach(btn=>btn.addEventListener('click', ()=>selectTab(btn.dataset.tab)));

// ---------- タブバーを指で押す・ドラッグする ----------
// バーのどこを押しても、ハイライトが指の位置へ向かい、指を動かせばついてくる
// ドラッグすると、タブの画面もハイライトと一緒に横に動く
// （ハイライトが隣のタブまで動くと、パネルは画面1枚分動く。タブの上で少し引っかかるのも同じ）
// 指を離したら一番近いタブへばねで寄せて切り替える。はじいたときは、はじいた向きのタブに寄せる
// タップ（動かさずに離した）のときは、ハイライトだけ先に寄せ、切り替えはスイッチの change まで待つ
// ホームバーのスワイプ（アプリを閉じる・アプリの一覧を開く）もタブバーの上から始まるので、次の2つでは動かさない
// ・ボタンより下の余白を押した（スイッチもここには重ねない。css の .tab-haptic）
// ・横より先に上へ動かした（元のタブへ静かに戻し、指を離しても切り替えない）
// iPhone の Safari は、押している間や指を離したときに新しく見えるもの（隣のパネル、描き直した一覧）が出ると、
// そのタップを click にしない。するとスイッチが切り替わらず振動しないので、それまでは画面を変えない
const TAB_DRAG_MOVED = 6;    // この距離横に動いたらドラッグにする（動かさずに離したら、そのタブを押したことにする）
const TAB_SWIPE_UP = 8;      // ドラッグになる前に、この距離上へ（横より大きく）動いたら取りやめる
const TAB_DRAG_FLICK = 0.4;  // 指を離したとき、この速さ（px/ms）以上ではじいていれば、その向きのタブに寄せる
const TAB_DRAG_RUBBER = 0.2; // 端のタブより先へ動かしたときに、ハイライトが指についてくる割合
const TAB_DRAG_RUBBER_MAX = 0.12; // 端のタブより先へ出す上限（タブの間隔に対して）
const TAB_CONTENT_DEAD = 0.1; // ハイライトがタブからこの分ずれるまでは、画面を動かさない（タブの端を押しただけで画面がずれないように）
const TAB_TAP_WAIT = 400;    // タップのあと、スイッチの change が来なくても切り替えるまでの時間（ms）
const tabHapticInput = tabbar.querySelector('.tab-haptic input');
let tabDrag = null; // {id, x0, y0, x, t, v, moved, start, near, p}
let tabTap = null;  // 切り替えを待っているタップ {tab, timer}

// 待っているタップのタブに切り替える
function commitTabTap(){
  const t = tabTap;
  if(!t) return;
  tabTap = null;
  clearTimeout(t.timer);
  selectTab(t.tab);
}
tabHapticInput.addEventListener('change', commitTabTap);

// 指の x 座標を、タブの番号の単位にする（0＝左端のタブの真ん中）
function fingerTab(x){
  const c = tabCenters(), last = c.length - 1, px = x - tabbar.getBoundingClientRect().left;
  if(px <= c[0]) return (px - c[0]) / tabPitch();
  if(px >= c[last]) return last + (px - c[last]) / tabPitch();
  const i = c.findIndex((v, n)=>px < c[n + 1]);
  return i + (px - c[i]) / (c[i + 1] - c[i]);
}
// p の位置に合わせて、パネルを並べる（p のタブが画面いっぱい。タブの間なら、その両隣を並べて見せる）
function placeTabPanels(p){
  TAB_ORDER.forEach((tab, i)=>{
    const el = tabPanel(tab);
    el.classList.toggle('tab-leaving', !el.classList.contains('active') && Math.abs(i - p) < 1);
    el.style.transition = 'none';
    el.style.transform = `translateX(${(i - p) * 100}%)`;
  });
}
// ハイライトの位置 pos に合わせて画面を動かす（lo〜hi の外には出さない。ばねで行き過ぎたハイライトに、パネルまではついていかない）
function moveTabContent(pos, lo = 0, hi = TAB_ORDER.length - 1){
  const c = Math.min(hi, Math.max(lo, pos));
  const i = Math.min(Math.floor(c), TAB_ORDER.length - 2);
  const p = i + Math.min(1, Math.max(0, (c - i - TAB_CONTENT_DEAD) / (1 - 2 * TAB_CONTENT_DEAD)));
  placeTabPanels(p);
}
// ハイライトに指の位置 raw（タブの番号の単位）を追わせる（ドラッグになっていれば、画面も）
function chaseFinger(d, raw){
  d.p = Math.min(TAB_ORDER.length - 1, Math.max(0, raw));
  const over = raw - d.p; // 端のタブより先へ動かした分
  const pos = tabSticky(d.p) + Math.sign(over) * Math.min(TAB_DRAG_RUBBER_MAX, Math.abs(over) * TAB_DRAG_RUBBER);
  chaseThumb(pos, d.moved ? p=>moveTabContent(p) : null);
  const near = Math.round(d.p);
  if(near !== d.near){
    d.near = near;
    tabbar.dataset.active = TAB_ORDER[near];
    haptic();
  }
}

// setPointerCapture はしない（すると click がスイッチに届かず、iPhone で振動しない）
// 指は押した要素に捕まえられたままなので、バーの外に出ても pointermove は届く。マウスでも追えるよう window で受ける
tabbar.addEventListener('pointerdown', e=>{
  if(!e.isPrimary || e.target.closest('#camera-btn')) return;
  if(e.clientY >= tabButtons[0].getBoundingClientRect().bottom) return; // 下の余白
  commitTabTap();
  if(tabSliding) tabSliding();
  const start = TAB_ORDER.indexOf(activeTab());
  tabDrag = {id:e.pointerId, x0:e.clientX, y0:e.clientY, x:e.clientX, t:e.timeStamp, v:0, moved:false, start, near:start};
  holdThumb(true);
  chaseFinger(tabDrag, fingerTab(e.clientX));
});
window.addEventListener('pointermove', e=>{
  const d = tabDrag;
  if(!d || e.pointerId !== d.id) return;
  const up = d.y0 - e.clientY;
  if(!d.moved && up >= TAB_SWIPE_UP && up > Math.abs(e.clientX - d.x0)){ endTabDrag(e, true); return; }
  if(!d.moved && Math.abs(e.clientX - d.x0) >= TAB_DRAG_MOVED){
    d.moved = true;
    leaveTab();
  }
  const dt = e.timeStamp - d.t;
  if(dt > 0) d.v = (e.clientX - d.x) / dt;
  d.x = e.clientX;
  d.t = e.timeStamp;
  chaseFinger(d, fingerTab(e.clientX));
});
// 指を離したら近いタブへばねで寄せる。cancel（指が取り消された・上へ動かした）なら、押し始めたときのタブに静かに戻す
// 指がバーの外で離れることもあるので、window で受ける
function endTabDrag(e, cancel){
  const d = tabDrag;
  if(!d || e.pointerId !== d.id) return;
  tabDrag = null;
  holdThumb(false);
  if(!d.moved){
    // タップ：ハイライトだけ寄せて、切り替えはスイッチの change（来なければ TAB_TAP_WAIT ms 後）まで待つ
    const to = cancel ? d.start : Math.round(d.p);
    tabbar.dataset.active = TAB_ORDER[to];
    springThumb(to, null, null, cancel);
    if(!cancel) tabTap = {tab:TAB_ORDER[to], timer:setTimeout(commitTabTap, TAB_TAP_WAIT)};
    return;
  }
  const v = e.timeStamp - d.t > 100 ? 0 : d.v; // 止めてから離したときは、はじいたことにしない
  let to = Math.round(d.p);
  if(cancel) to = d.start;
  else if(Math.abs(v) >= TAB_DRAG_FLICK) to = v > 0 ? Math.ceil(d.p) : Math.floor(d.p);
  markTab(TAB_ORDER[to]);
  TAB_ORDER.forEach((tab, i)=>tabPanel(tab).classList.toggle('active', i === to));
  // 止まるまで、画面は行き先との間だけを動かす。止まったら（ほかの切り替えが始まったときも）transform を外す
  const from = Math.min(TAB_ORDER.length - 1, Math.max(0, thumb.pos));
  const lo = Math.min(from, to), hi = Math.max(from, to);
  const finish = ()=>{
    tabSliding = null;
    thumb.onMove = thumb.onSettle = null;
    TAB_ORDER.forEach(tab=>{
      const el = tabPanel(tab);
      el.classList.remove('tab-leaving');
      el.style.transition = el.style.transform = '';
    });
  };
  tabSliding = finish;
  springThumb(to, pos=>moveTabContent(pos, lo, hi), finish, cancel);
  if(to !== d.start) TAB_SHOWN[TAB_ORDER[to]](false);
}
window.addEventListener('pointerup', e=>endTabDrag(e, false));
window.addEventListener('pointercancel', e=>endTabDrag(e, true));

// 最新版の読み込み：ページと、ページが読み込んでいるスクリプト・CSSをキャッシュを使わずに取り直して
// キャッシュを上書きし、再読み込みする（GitHub Pages は10分間キャッシュされるため）。「…」（設定と管理）のボタンから呼ぶ
function reloadLatest(btn){
  btn.disabled = true;
  btn.textContent = '読み込み中…';
  const files = [...document.querySelectorAll('script[src], link[rel="stylesheet"]')].map(el=>el.src || el.href);
  Promise.all([location.href.split('#')[0], ...files].map(u=>fetch(u, {cache:'reload'})))
    .catch(()=>{})
    .finally(()=>location.reload());
}

// ---------- 初期化 ----------
// 起動時のデータは1回のリクエストでまとめて取得する（再試行しても失敗したら、各タブに理由と「もう一度読み込む」を出す）
// boot.state：loading（読み込み中）・ok・error（boot.err に理由）
function loadAll(){
  boot.state = 'loading';
  boot.err = cal.error = null;
  renderAll();
  const todoVer = todoReader.version();
  return getFromGas('action=getAll')
    .then(all=>{
      boot.state = 'ok';
      loadStock(all.stock);
      loadStockImports(all.stockImports || {pending:[], auto:[]});
      loadCoupons(all.coupons || []);
      loadReminders(all.reminders, todoVer);
      loadMeals(all.meals);
      loadCalLabels(all.calendarLabels || []); // 予定は続けて今月の前後を読み始める
    })
    .catch(err=>{
      appKeyNeedsLoad = !!appKeyProblem;
      boot.state = 'error';
      boot.err = err;
      cal.error = err;
      meal.lost = true;
      renderAll();
    });
}
function renderAll(){ renderStockList(); renderTodo(); renderCoupons(); }
loadAll();

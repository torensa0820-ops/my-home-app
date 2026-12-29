// 画面の部品：タブの画面の枠（題名・中身・下の入力欄）、編集用のシート、長押しボタン

// ---------- タブの画面の枠 ----------
// top（題名など）と foot（下に固定する入力欄）は動かさず、body だけがスクロールする
// 描き直すときは top・body の中身だけを入れ替えるので、スクロールの位置と入力中の文字は残る
function makePage(cls = ''){
  const top = h('div', {class:'page-top'}), body = h('div', {class:'page-body'}), foot = h('div', {class:'page-foot'});
  return {el:h('div', {class:'page ' + cls}, top, body, foot), top, body, foot};
}
// 題名の行。back：{label, run} なら左に「戻る」の矢印。right：右に並べるボタン。いちばん右に「…」（設定と管理）を出す
function pageHeader(title, {back = null, right = []} = {}){
  return h('header', {class:'page-head' + (back ? ' has-back' : '')},
    back ? h('button', {type:'button', class:'head-back', 'aria-label':back.label, onclick:back.run}, icon('left')) : '',
    typeof title === 'string' ? h('h1', {}, title) : title, right,
    h('button', {type:'button', class:'menu-btn', 'aria-label':'設定と管理', onclick:()=>openMenu()}, icon('more', 24, 3.4)));
}
// 題名の右の黒いボタン（「＋ 登録」など）
function headAdd(label, onclick){ return h('button', {type:'button', class:'head-add', onclick}, icon('plus', 16, 2.6), label); }
// 中身の見出し。right：右端に出す文字やボタン
function sectionHead(title, right = ''){
  return h('div', {class:'sec-head'}, h('h2', {}, title), right ? h('span', {class:'sec-right'}, right) : '');
}
// 名前・説明・右の文字・「›」の1行（押すと開く）
function linkRow(title, sub, onclick, {right = '', iconName = ''} = {}){
  return h('button', {type:'button', class:'link-row', onclick},
    iconName ? icon(iconName) : '',
    h('span', {class:'main'}, h('span', {class:'t1'}, title), sub ? h('span', {class:'t2'}, sub) : ''),
    right ? h('span', {class:'right'}, right) : '', icon('right', 16));
}

// ---------- 長押しボタン ----------
const HOLD_MS = 1500;

// 長押しで実行するボタン。onDone(reset) の reset で元に戻せる
function makeHoldButton(label, onDone){
  const span = h('span', {}, label);
  const btn = h('button', {type:'button', class:'hold-btn'}, h('div', {class:'fill'}), span);
  let timer;
  const reset = ()=>{ btn.disabled = false; btn.classList.remove('holding'); span.textContent = label; };
  const cancel = ()=>{ clearTimeout(timer); if(!btn.disabled) btn.classList.remove('holding'); };
  btn.addEventListener('pointerdown', e=>{
    if(btn.disabled) return;
    e.preventDefault();
    btn.classList.add('holding');
    timer = setTimeout(()=>{ btn.disabled = true; span.textContent = '処理中…'; onDone(reset); }, HOLD_MS);
  });
  ['pointerup','pointerleave','pointercancel'].forEach(ev=>btn.addEventListener(ev, cancel));
  btn.addEventListener('contextmenu', e=>e.preventDefault());
  return btn;
}

// ---------- 個数の入力欄（−・数字・＋） ----------
function numberStepper(value, label = '個数'){
  const input = h('input', {type:'number', value, inputMode:'numeric', 'aria-label':label});
  const add = d=>{ input.value = Math.max(0, (Number(input.value) || 0) + d); };
  return {input, el:h('div', {class:'stepper num'},
    h('button', {type:'button', 'aria-label':'減らす', onclick:()=>add(-1)}, icon('minus', 18, 2.6)), input,
    h('button', {type:'button', 'aria-label':'増やす', onclick:()=>add(1)}, icon('plus', 18, 2.6)))};
}

// ---------- 編集用のシート ----------
// 編集・確認・撮影・設定で共通に使う、画面の大部分を覆うシート
// tm.sheet はどのデータの画面か（撮影中かの判定に使う）
// tm.busy の間（保存・削除の通信中）は閉じられないようにする
const tm = {sheet:null, stack:[], busy:false};
const tmBackdrop = document.getElementById('tm-backdrop');
const tmSheet = tmBackdrop.querySelector('.sheet');
const tmHead = tmBackdrop.querySelector('.tm-head');
const tmBody = document.getElementById('tm-body');
const tmFoot = document.getElementById('tm-foot');
const tmTitle = document.getElementById('tm-title');
const tmBack = document.getElementById('tm-back');

// シートを開いて最初の画面を表示する。view は画面を描く関数、args はその引数
function openSheet(sheet, view, ...args){
  hideToast(); // 前の操作の知らせが、シートのボタンに重ならないようにする
  tm.sheet = sheet;
  tm.stack = [];
  tmBackdrop.dataset.sheet = sheet;
  tmBackdrop.classList.add('show');
  document.body.classList.add('sheet-open');
  tmShow(view, ...args);
}
function closeSheet(){
  if(tm.busy) return;
  tmBackdrop.classList.remove('show');
  document.body.classList.remove('sheet-open');
}
const tmTop = ()=>tm.stack.length ? tm.stack[tm.stack.length - 1][0] : null; // いちばん上の画面
const tmIsOpen = view=>tmBackdrop.classList.contains('show') && tmTop() === view;
// 画面は「一覧 → タグ詳細 → 付与する行の選択」のように積み重ね、「戻る」で1つ前に戻る
// 奥へ進むときは中身と題名が右から入り、戻るときは右へ出る（js/motion.js の swapContent）
function tmShow(view, ...args){
  const deeper = tm.stack.length > 0; // シートを開いた最初の画面は動かさない
  tm.stack.push([view, args]);
  tmRender(deeper ? 1 : 0);
}
// dir：1＝奥へ、-1＝戻る、0（省略）＝動かさずに描き直す
function tmRender(dir = 0){
  const [view, args] = tm.stack[tm.stack.length - 1];
  swapContent(dir, [{el:tmBody}, {el:tmTitle, fade:true}], ()=>{
    tmBody.innerHTML = '';
    tmFoot.innerHTML = '';
    tmBody.scrollTop = 0;
    tmBack.style.visibility = tm.stack.length > 1 ? 'visible' : 'hidden';
    view(...args);
    tmFit(view, dir);
  });
}
// 短い画面（view.short）はシートを中身の高さに、ほかは画面いっぱい近くまでの高さにする
function tmFit(view, dir){
  tmSheet.style.transition = dir ? '' : 'none';
  const last = tmBody.lastElementChild;
  const full = tmBackdrop.clientHeight;
  const need = view.short && last ? tmHead.offsetHeight + last.offsetTop + last.offsetHeight + tmFoot.offsetHeight + 56 : 0;
  const short = need > 0 && need < full * .8;
  tmSheet.style.height = short ? `calc(${Math.ceil(need)}px + var(--safe-bottom))` : '';
  document.documentElement.style.setProperty('--foot-h', (short ? Math.ceil(need) : tmFoot.offsetHeight) + 'px'); // 「取り消す」の帯と知らせを、下のボタンの上に出す（低いシートでは、シートの上）
  if(!dir){ void tmSheet.offsetHeight; tmSheet.style.transition = ''; }
}
tmBack.addEventListener('click', ()=>{ if(!tm.busy && tm.stack.length > 1){ tm.stack.pop(); tmRender(-1); } });
document.getElementById('tm-close').addEventListener('click', closeSheet);
tmBackdrop.addEventListener('click', e=>{ if(e.target === tmBackdrop) closeSheet(); });

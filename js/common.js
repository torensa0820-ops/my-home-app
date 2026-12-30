// 共通：GASとの通信、トースト、要素作成、日付・タグの小さな関数、アプリ全体の状態

/* ▼▼▼ ここにデプロイしたGASのウェブアプリURLを貼り付けてください ▼▼▼ */
const GAS_URL = "https://script.google.com/macros/s/AKfycbzCsng8oDxwQnSnUlxz1m3ANECSSH1tkmK1GIhowAkyhAM_ao7BydA1venB-zGssbL1/exec";
/* ▲▲▲ 例: https://script.google.com/macros/s/xxxxx/exec ▲▲▲ */

let stockCache = [];
// 起動時のまとめての読み込みの状態（js/main.js の loadAll）。err：失敗した理由
const boot = {state:'loading', err:null};
// 起動時のデータがまだない・読めなかったときに、一覧の代わりに出すもの。読めていれば null
function bootView(){
  if(boot.state === 'loading') return h('p', {class:'empty-msg'}, '読み込み中…');
  return boot.state === 'error' ? loadErrorView(boot.err, loadAll) : null;
}

// ---------- トースト ----------
// 画面下に一時的に出す知らせ。文字数が多いほど長く出し（2秒＋1文字60ms、最大7秒）、下にスワイプすればすぐ消せる
// 成功・完了は toast、エラーや入力の不足は toastError（アイコンの色と記号が変わる）
const TOAST_MIN_MS = 2000, TOAST_PER_CHAR_MS = 60, TOAST_MAX_MS = 7000;
const TOAST_SWIPE_PX = 36; // これより下に引いて離したら消す

function toast(msg, kind = 'ok'){
  const el = document.getElementById('toast');
  if(!toast._ready){ toastSwipe(el); toast._ready = true; }
  el.replaceChildren(h('span', {class:'toast-icon', 'aria-hidden':'true'}, kind === 'error' ? '!' : '✓'), h('span', {class:'toast-msg'}, msg));
  el.dataset.kind = kind;
  el.classList.remove('dragging');
  el.style.transform = el.style.opacity = '';
  el.classList.add('show');
  toastHideLater(el, Math.min(TOAST_MAX_MS, TOAST_MIN_MS + String(msg).length * TOAST_PER_CHAR_MS));
}
function toastError(msg){ toast(msg, 'error'); }
// すぐ消す（シートを開いたとき）
function hideToast(){
  clearTimeout(toast._t);
  document.getElementById('toast').classList.remove('show');
}
function toastHideLater(el, ms){
  clearTimeout(toast._t);
  toast._t = setTimeout(()=>el.classList.remove('show'), ms);
}
// 指で下に引くとついてきて、TOAST_SWIPE_PX より下で離すか素早く払うと消える。それ以外は元に戻して、少し時間を足してまた待つ
function toastSwipe(el){
  let startY = null, dy = 0, startT = 0;
  el.addEventListener('pointerdown', e=>{
    if(!el.classList.contains('show')) return;
    startY = e.clientY; dy = 0; startT = e.timeStamp;
    clearTimeout(toast._t);
    el.classList.add('dragging');
    el.setPointerCapture(e.pointerId);
  });
  el.addEventListener('pointermove', e=>{
    if(startY === null) return;
    const d = e.clientY - startY;
    dy = d > 0 ? d : d / 4; // 上には少しだけ動かす（引っぱれないことを見せる）
    el.style.transform = `translateY(${dy}px)`;
    el.style.opacity = dy > 0 ? Math.max(0, 1 - dy / 120) : '';
  });
  const end = e=>{
    if(startY === null) return;
    startY = null;
    el.classList.remove('dragging');
    const fast = dy > 16 && dy / Math.max(1, e.timeStamp - startT) > 0.6; // 短くても素早く払ったら消す
    if(dy > TOAST_SWIPE_PX || fast){
      el.style.transform = `translateY(${dy + 40}px)`;
      el.style.opacity = '0';
      el.classList.remove('show');
    } else {
      el.style.transform = el.style.opacity = '';
      toastHideLater(el, TOAST_MIN_MS);
    }
  };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
}

// ---------- GASとの通信 ----------
// GAS は混み具合によって応答に数十秒かかることがあるため、時間切れを設け、取得は再試行する
const GET_TIMEOUT_MS = 20000;  // 取得：これ以上応答がなければ打ち切って再試行する
const GET_RETRIES = 2;         // 取得：失敗したときの再試行の回数
const POST_TIMEOUT_MS = 60000; // 書き込み：再試行しないので長めに待つ

// fetch に時間切れを付けて、応答を JSON として読む。失敗したら理由の分かるエラーにする
async function fetchJson(url, options, timeoutMs){
  const ctrl = new AbortController();
  const timer = setTimeout(()=>ctrl.abort(), timeoutMs);
  let res, text;
  try {
    res = await fetch(url, {...options, signal:ctrl.signal});
    text = await res.text();
  } catch(err) {
    throw new Error(err.name === 'AbortError' ? `時間切れ（${timeoutMs / 1000}秒以上応答がありません）` : '通信エラー');
  } finally {
    clearTimeout(timer);
  }
  try { return JSON.parse(text); }
  catch(_) {
    // GAS がエラーのページ（HTML）を返したときは、その内容の一部を出す
    const detail = text.replace(/<(style|script)[\s\S]*?<\/\1>/g, ' ').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
    throw new Error(`GASのエラー（${res.status}）${detail ? '：' + detail : ''}`);
  }
}
// 合言葉（この端末にだけ保存する。GAS のスクリプトプロパティの値と同じもの）。入力欄は js/app-key.js
const APP_KEY_STORAGE = 'kurashilog.appKey';
let appKey = (()=>{ try { return localStorage.getItem(APP_KEY_STORAGE) || ''; } catch(_){ return ''; } })();

// GAS に合言葉を付けて送る。合言葉は URL に残らないよう、取得のときも本文に入れる
// 合言葉で断られたら入力欄を出す（返り値の message は、一覧やトーストに出す文に差し替える）
async function sendToGas(payload, timeoutMs, key = appKey){
  const res = await fetchJson(GAS_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(key ? {...payload, key} : payload)
  }, timeoutMs);
  if(res && res.auth){
    res.message = APP_KEY_TEXT[res.auth] || res.message;
    // 確認中の合言葉（checkKey）と、送っている間に入れ直した古い合言葉の失敗では、入力欄を出さない
    if(payload.type !== 'checkKey' && key === appKey) appKeyRejected(res.auth);
  }
  return res;
}
// GASからデータを取得する。失敗したら少し待って再試行する（取得は何度送っても結果が変わらないので安全）
// query は「action=getCalendar&from=…」の形。合言葉で断られたときは再試行しない
async function getFromGas(query){
  const payload = {...Object.fromEntries(new URLSearchParams(query)), type:'get'};
  for(let attempt = 0; ; attempt++){
    let res;
    try {
      res = await sendToGas(payload, GET_TIMEOUT_MS);
      if(res && res.retry) throw new Error(res.message);
    } catch(err) {
      if(attempt >= GET_RETRIES) throw err;
      await new Promise(r=>setTimeout(r, 1500 * (attempt + 1)));
      continue;
    }
    if(res && res.auth) throw new Error(res.message);
    return res;
  }
}
// GASに書き込む。時間切れでも GAS 側では処理が済んでいることがあるため、二重に書き込まないよう再試行はしない
function postToGas(payload){ return sendToGas(payload, POST_TIMEOUT_MS); }
// 一覧の読み直し。待っている間に画面で変えた内容を、変える前に始めた読み込みの返事で上書きしないようにする
// get：取得する関数、ready：取得を始める前に待つ関数（送っている途中の書き込みなど）
// changed()：画面の内容を変えたとき・書き込みが終わったときに呼ぶ。読んでいる途中なら、その返事は使わずに読み直す
// read()：読んだデータを返す。先に、もっと新しい読み込みが終わっていれば null（何もしなくてよい）
function freshReader(get, ready){
  let ver = 0, started = 0, applied = 0, cur = null;
  return {
    version:()=>ver,
    changed(){ ver++; },
    async read(){
      for(let first = true; ; first = false){
        await ready();
        // 読み直すときは、同じ変更のあとに始まった読み込みがあれば、それを待つ（通信を増やさない）
        if(first || cur.ver !== ver) cur = {no:++started, ver, data:get()};
        const mine = cur, data = await mine.data;
        if(mine.no < applied) return null;
        if(mine.ver === ver){ applied = mine.no; return data; }
      }
    },
  };
}
// 一覧の読み込みに失敗したときの表示。理由と「もう一度読み込む」ボタンを出す
function loadErrorView(err, retry){
  return h('div', {class:'load-error'},
    h('p', {}, '読み込みに失敗しました'),
    h('p', {class:'reason'}, errMsg(err)),
    h('button', {type:'button', class:'cancel-btn', onclick:retry}, 'もう一度読み込む'));
}

function setupHybrid(selectEl, inputEl, presetValues){
  selectEl.innerHTML = '';
  presetValues.forEach(v=>{
    const opt = document.createElement('option');
    opt.value = v; opt.textContent = v;
    selectEl.appendChild(opt);
  });
  const blank = document.createElement('option');
  blank.value=''; blank.textContent='（未選択）';
  selectEl.insertBefore(blank, selectEl.firstChild);
  const newOpt = document.createElement('option');
  newOpt.value='__new__'; newOpt.textContent='＋ 新規入力';
  selectEl.appendChild(newOpt);
  selectEl.value = ''; // 先頭の候補が自動選択されないよう「（未選択）」にする
  inputEl.style.display = 'none';
  selectEl.onchange = () => {
    if(selectEl.value === '__new__'){ inputEl.style.display='block'; inputEl.value=''; inputEl.focus(); }
    else { inputEl.style.display='none'; }
  };
}
function getHybridValue(selectEl, inputEl){
  return normText(selectEl.value === '__new__' ? inputEl.value : selectEl.value);
}

// プルダウン＋新規入力の組み合わせに値を入れる（候補になければ新規入力欄に入れる）
function setHybridValue(selectEl, inputEl, v){
  v = String(v || '').trim();
  const has = [...selectEl.options].some(o=>o.value === v && v !== '__new__');
  if(!v || has){ selectEl.value = v; inputEl.style.display = 'none'; }
  else { selectEl.value = '__new__'; inputEl.style.display = 'block'; inputEl.value = v; }
}

// 文字列の正規化（normText）とタグの分解（splitTags）は gas/shared.js（GAS と共通）
// 重複と空欄を除いて五十音順に並べる
function uniqSorted(values){
  return [...new Set(values.map(v=>String(v ?? '').trim()).filter(Boolean))].sort((a,b)=>a.localeCompare(b,'ja'));
}

// 担当（シートの値は 本人 / 彼女）を、画面では名前で出す（予定の「入れた人」と同じ呼び方）
const PERSON_NAMES = {'本人':'れん', '彼女':'あず'};
function personName(v){ return PERSON_NAMES[v] || v || ''; }

function todayStr(){ const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`; }

// 要素を作る小さなヘルパー。文字列の子要素はテキストとして入るのでエスケープ不要
function h(tag, props = {}, ...children){
  const el = document.createElement(tag);
  Object.entries(props).forEach(([k, v])=>{
    if(k === 'class') el.className = v;
    else if(k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if(k.includes('-')) el.setAttribute(k, v);
    else el[k] = v;
  });
  children.flat().forEach(c=>{ if(c != null && c !== false) el.append(c); });
  return el;
}
// 線のアイコン（24×24 の線画。色は文字の色と同じ）
const ICONS = {
  left:'M15 5l-7 7 7 7', right:'M9 5l7 7-7 7', plus:'M12 5v14M5 12h14', minus:'M5 12h14', more:'M5 12h.01M12 12h.01M19 12h.01',
  key:'M12.5 15.5a4.5 4.5 0 1 1-9 0 4.5 4.5 0 0 1 9 0zM11.3 12.2l8.2-8.2M16 7.5l3 3', box:'M21 8l-9-5-9 5v8l9 5 9-5zM3 8l9 5 9-5M12 13v8',
  ticket:'M3 7h18v3.5a1.5 1.5 0 0 0 0 3V17H3v-3.5a1.5 1.5 0 0 0 0-3zM14 7v10', check:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0zM8 12l3 3 5-6',
  cal:'M4 5h16v15H4zM4 10h16M8 3v4M16 3v4', inbox:'M3 13h5l1.5 3h5L16 13h5M3 13l3-8h12l3 8v6H3z', cart:'M3 4h2.5l2 11h10l2-8H6.3M9 19.5h.01M16.5 19.5h.01',
  cam:'M4 8h3l1.6-2.4h6.8L17 8h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1zM15.5 13a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0z',
  search:'M17 10.5a6.5 6.5 0 1 1-13 0 6.5 6.5 0 0 1 13 0zM15.5 15.5L21 21', filter:'M4 6h16M7 12h10M10 18h4', pot:'M4 10h16v6a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4zM2 10h20M9 6V4M15 6V4',
};
function icon(name, size = 22, width = 2){
  const el = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  Object.entries({viewBox:'0 0 24 24', width:size, height:size, 'stroke-width':width, class:'icon', 'aria-hidden':'true'}).forEach(([k, v])=>el.setAttribute(k, v));
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p.setAttribute('d', ICONS[name]);
  el.append(p);
  return el;
}
// 見出し付きの入力欄（編集シートやフォームの1項目）
function field(label, ...inputs){ return h('div', {class:'field'}, h('label', {}, label), inputs); }

// textarea の高さを中身に合わせて伸び縮みさせる
// minRows：最初の高さ（行数）。maxRows：これより伸ばさず、欄の中でスクロールさせる（省略で上限なし）
// singleLine：Enter で改行させず、貼り付けた文の改行は空白1つにする（1行の文字列として保存する欄）
// 画面に入って幅が決まったとき・幅が変わったとき（ResizeObserver）と、入力のたびに高さを合わせる
function autoGrow(ta, {minRows = 1, maxRows = Infinity, singleLine = false} = {}){
  ta.rows = minRows;
  ta.classList.add('autogrow');
  const fit = ()=>{
    if(!ta.isConnected || !ta.clientWidth) return;
    const cs = getComputedStyle(ta);
    const line = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.5;
    const pad = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
    const border = parseFloat(cs.borderTopWidth) + parseFloat(cs.borderBottomWidth);
    // いったん縮めて測ると、まわりのスクロールが端に寄ることがあるので、測ったあとに戻す
    const scrolled = [];
    for(let p = ta.parentElement; p; p = p.parentElement) if(p.scrollTop) scrolled.push([p, p.scrollTop]);
    ta.style.height = 'auto';
    const content = ta.scrollHeight - pad;
    const max = line * maxRows;
    const inner = Math.min(Math.max(content, line * minRows), max);
    ta.style.height = Math.ceil(inner + pad + border) + 'px';
    ta.style.overflowY = content > max + 1 ? 'auto' : 'hidden';
    scrolled.forEach(([p, top])=>{ p.scrollTop = top; });
  };
  if(singleLine){
    ta.addEventListener('keydown', e=>{ if(e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) e.preventDefault(); });
    ta.addEventListener('input', ()=>{
      const v = ta.value;
      if(!/[\r\n]/.test(v)) return;
      const oneLine = s=>s.replace(/[ \t]*[\r\n]+[ \t]*/g, ' ');
      const pos = ta.selectionStart;
      const head = oneLine(v.slice(0, pos));
      ta.value = head + oneLine(v.slice(pos));
      ta.setSelectionRange(head.length, head.length);
    });
  }
  ta.addEventListener('input', fit);
  let width = 0;
  if(window.ResizeObserver){
    new ResizeObserver(()=>{ if(ta.clientWidth && ta.clientWidth !== width){ width = ta.clientWidth; fit(); } }).observe(ta);
  }
  requestAnimationFrame(fit);
  ta._fit = fit; // 値を JS から入れ替えたときに呼ぶ
  return ta;
}
function errMsg(err){
  const m = err && err.message;
  return !m || m === 'Failed to fetch' || m === 'Load failed' ? '通信エラー' : m.replace(/^Error:\s*/, '');
}

// レシート・クーポンの写真（Google ドライブのファイル）を開くリンク。複数枚なら「写真1」「写真2」…
function photoLinks(fileIds, label = 'レシートの写真を開く'){
  const ids = (fileIds || []).filter(Boolean);
  if(!ids.length) return '';
  return h('div', {class:'photo-links'}, ids.map((id, i)=>h('a', {
    href:`https://drive.google.com/file/d/${encodeURIComponent(id)}/view`, target:'_blank', rel:'noopener'
  }, ids.length > 1 ? `写真${i + 1}` : label)));
}
// "2026-10-20" → "10/20"
function mdLabel(ymd){ return ymd ? `${Number(ymd.slice(5,7))}/${Number(ymd.slice(8,10))}` : ''; }
// 今日から yyyy-mm-dd までの日数（過ぎていれば負）
function daysFromToday(ymd){
  const today = new Date(); today.setHours(0,0,0,0);
  return Math.round((new Date(ymd + 'T00:00:00') - today) / 86400000);
}

// シートの日付（ISO文字列や「2026/10/5」など）を <input type="date"> 用の yyyy-mm-dd にする
function toDateInputValue(v){
  if(!v) return '';
  const s = String(v);
  if(s.includes('T')){
    const d = new Date(s);
    if(isNaN(d)) return '';
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
  }
  const m = s.match(/^(\d{4})[-\/](\d{1,2})[-\/](\d{1,2})/);
  return m ? `${m[1]}-${m[2].padStart(2,'0')}-${m[3].padStart(2,'0')}` : '';
}

// カメラ読み込み（レシート・クーポン・郵便物の撮影）：写真を縮めて GAS に送り、Google ドライブに保存する（読み取りは Claude が行う。即時の読み取りが有効なら数分後、そうでなければ毎晩 2:51）
// タブバーの真ん中の「撮る」から開く。長いレシート・通知は「続きを撮る」で同じ1件に写真を足す
// 撮影はカメラだけ（アルバムからは選ばない）。カメラで撮った写真は iPhone の「写真」アプリには保存されない
// 郵便物は1枚撮るごとに「送る前に隠す」画面を出し、指で塗った四角を黒で画素に焼き込んでから送る

const RECEIPT_MAX_SIDE = 1600;     // 送る前に長い辺をこの大きさまで縮める（px）
const RECEIPT_JPEG_QUALITY = 0.8;
const RECEIPT_MAX_BYTES = 5 * 1024 * 1024; // GAS が受け取る1枚の上限
const RECEIPT_KIND_MAIL = '郵便物';
const RECEIPT_KINDS = ['レシート', 'クーポン', RECEIPT_KIND_MAIL]; // 撮影の種類（並び順）
const REDACT_MIN_PX = 8; // 隠す四角の縦か横がこれ未満（画面上の px）ならタップとみなして無視する
// current：撮影中の1件（{id, kind, count}。続きを撮ると同じ1件に足す）、kind：選んでいる種類、sending：送信中、
// summary：最近撮った分と未読・読取中の件数、leadBox：撮影の画面の説明文、redact：隠す画面で塗っている写真（{url, img, rects, kind}。送る・捨てると null）
const capture = {current:null, kind:'レシート', sending:false, summary:null, summaryBox:null, leadBox:null, redact:null};
// 読み取りが終わるのを待つ間の、一覧の自動の読み込み直し（撮影シートを開いている間だけ）
const RECEIPT_POLL_MS = 60000;          // 読み込み直す間隔
const RECEIPT_POLL_MAX_MS = 15 * 60000; // 開いてから（写真を送る・読み直しを頼むと、そこから）続ける長さ
const receiptPoll = {timer:0, until:0, seq:0}; // seq：一覧の読み込みの通し番号（遅れて届いた古い返事を捨てる）

document.getElementById('camera-btn').addEventListener('click', ()=>{
  releaseRedact();
  capture.current = null;
  openSheet('receipt', tmCapture);
  extendReceiptPoll();
  loadReceiptSummary();
});
// 隠す画面のままシートを閉じたら、塗る前の写真を捨てる
['tm-close', 'tm-backdrop'].forEach(id=>document.getElementById(id).addEventListener('click', ()=>{
  if(!tmBackdrop.classList.contains('show')){ releaseRedact(); stopReceiptPoll(); }
}));

// カメラを開いて写真を撮る（ボタンのタップの中で呼ぶ）
function pickPhoto(onPick){
  const input = h('input', {type:'file', accept:'image/*', class:'photo-input'});
  input.setAttribute('capture', 'environment'); // iPhone の Safari でカメラを直接開く（アルバムの選択肢は出さない）
  input.addEventListener('change', ()=>{
    const file = input.files && input.files[0];
    input.remove();
    if(file) onPick(file);
  });
  input.addEventListener('cancel', ()=>input.remove());
  document.body.append(input); // iPhone の Safari で確実に開くよう、ページに置いてから押す
  input.click();
}

// 写真のファイルを読み込む（{img, url}。url は使い終わったら URL.revokeObjectURL で解放する）
function loadPhoto(file){
  return new Promise((resolve, reject)=>{
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = ()=>resolve({img, url});
    img.onerror = ()=>{ URL.revokeObjectURL(url); reject(new Error('写真を読み込めませんでした')); };
    img.src = url;
  });
}

// 読み込んだ写真を長い辺 1600px・JPEG に縮めて base64 にする（iPhone の HEIC もここで JPEG になる）
// rects（写真の幅・高さに対する割合 {x, y, w, h}）の場所は黒で塗りつぶし、画素に焼き込む
function photoToJpeg(img, rects = []){
  const scale = Math.min(1, RECEIPT_MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
  const canvas = document.createElement('canvas');
  const W = canvas.width = Math.round(img.naturalWidth * scale);
  const H = canvas.height = Math.round(img.naturalHeight * scale);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff'; // 透明な部分（PNG など）を白にする
  ctx.fillRect(0, 0, W, H);
  ctx.drawImage(img, 0, 0, W, H);
  ctx.fillStyle = '#000';
  rects.forEach(r=>{
    // 端の画素が塗り残らないよう、外側に丸める
    const x0 = Math.max(0, Math.floor(r.x * W)), y0 = Math.max(0, Math.floor(r.y * H));
    const x1 = Math.min(W, Math.ceil((r.x + r.w) * W)), y1 = Math.min(H, Math.ceil((r.y + r.h) * H));
    ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
  });
  const dataUrl = canvas.toDataURL('image/jpeg', RECEIPT_JPEG_QUALITY);
  canvas.width = canvas.height = 0; // 塗る前の画像が残らないよう、すぐ解放する
  const b64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
  if(b64.length * 3 / 4 > RECEIPT_MAX_BYTES) throw new Error('写真が大きすぎます（1枚 5MB まで）');
  return b64;
}

function shrinkPhoto(file){
  return loadPhoto(file).then(({img, url})=>{
    try { return photoToJpeg(img); }
    finally { URL.revokeObjectURL(url); }
  });
}

// 写真を撮って送る。郵便物は送る前に隠す画面を出す。続きのときは撮影中の1件に足す
function sendPhoto(kind){
  if(capture.sending) return;
  pickPhoto(file=>{
    if(kind === RECEIPT_KIND_MAIL) openRedact(file, kind);
    else uploadPhoto(kind, shrinkPhoto(file));
  });
}

// 縮めた写真（image：JPEG の base64 を返す Promise）を送る。dir は撮影の画面を描き直すときの向き
function uploadPhoto(kind, image, dir = 0){
  const cont = capture.current;
  capture.sending = true;
  tm.busy = true;
  tmRender(dir);
  image
    .then(image=>postToGas({type:'receipt', action:'upload', kind, receiptId:cont ? cont.id : '', image}))
    .then(res=>{
      if(res.status !== 'success') throw new Error(res.message || '送信に失敗しました');
      capture.current = {id:res.id, kind, count:res.count};
      extendReceiptPoll();
      toast(res.count > 1 ? `${res.count}枚目を送りました` : `${kind}を送りました`);
    })
    // 時間切れでも GAS 側では保存できていることがあるので、最近撮った分を読み込み直して確かめられるようにする
    .catch(err=>toastError(errMsg(err)))
    .finally(()=>{
      capture.sending = false;
      tm.busy = false;
      if(tmBackdrop.classList.contains('show')) tmRender();
      loadReceiptSummary();
    });
}

// ---------- 撮影の画面 ----------
function tmCapture(){
  releaseRedact(); // 隠す画面から戻ったとき（戻る・撮り直す）は、塗る前の写真を捨てる
  tmTitle.textContent = '撮る';
  const busy = capture.sending;
  const btn = (label, cls, onclick)=>h('button', {type:'button', class:cls, disabled:busy, onclick}, label);
  const cur = capture.current;
  capture.leadBox = null;
  if(busy) tmBody.append(h('div', {class:'capture-status'}, '送信中…（写真を縮めて保存しています）'));
  if(cur){
    const what = cur.kind === RECEIPT_KIND_MAIL ? '長い通知' : '長いレシート';
    const next = btn('続きを撮る', 'tm-btn tm-wide capture-main', ()=>sendPhoto(cur.kind));
    next.prepend(icon('cam', 20));
    tmBody.append(
      h('div', {class:'capture-sent'},
        h('b', {}, `${cur.kind}を送りました（${cur.count}枚）`),
        h('span', {}, `${what}は続きを撮ると、同じ1件にまとめます。`)),
      next,
      btn('終わる（別の1件を撮る）', 'cancel-btn', ()=>{ capture.current = null; tmRender(); }));
  } else {
    capture.leadBox = h('p', {class:'tm-note tm-lead'}); // 文は drawReceiptSummary で入れる（即時の読み取りが有効かで変わる）
    const kindBox = h('div', {class:'capture-kind'});
    const open = btn('カメラを開く', 'capture-open', ()=>sendPhoto(capture.kind));
    open.prepend(icon('cam', 42));
    const drawKinds = ()=>kindBox.replaceChildren(
      h('div', {class:'seg capture-seg', role:'radiogroup', 'aria-label':'撮影の種類'}, RECEIPT_KINDS.map(k=>h('button', {
        type:'button', role:'radio', class:capture.kind === k ? 'on' : '', 'aria-checked':String(capture.kind === k), disabled:busy,
        onclick:()=>{ capture.kind = k; drawKinds(); },
      }, k))),
      capture.kind === RECEIPT_KIND_MAIL
        ? h('p', {class:'tm-note capture-hint'}, '役所・銀行などの大事な通知だけ。口座番号などは送る前に隠せます')
        : '',
      open);
    drawKinds();
    tmBody.append(kindBox, capture.leadBox);
  }
  capture.summaryBox = h('div', {class:'tm-section capture-summary'});
  tmBody.append(capture.summaryBox);
  drawReceiptSummary();
}

// ---------- 郵便物：送る前に隠す画面 ----------
// 写真の上を指でドラッグして四角を描き、離すと黒く塗った四角として確定する。「送る」で送る解像度の画像に焼き込む
// 塗る前の画像と塗った位置は、送らず・保存せず、送ったり捨てたりしたらすぐ解放する
function openRedact(file, kind){
  loadPhoto(file)
    .then(({img, url})=>{
      if(!tmBackdrop.classList.contains('show')){ URL.revokeObjectURL(url); return; } // 読み込むあいだにシートが閉じられた
      releaseRedact();
      capture.redact = {url, img, rects:[], kind};
      tmShow(tmRedact);
    })
    .catch(err=>toastError(errMsg(err)));
}

// 塗る前の写真を捨てる
function releaseRedact(){
  const r = capture.redact;
  if(!r) return;
  capture.redact = null;
  r.img.removeAttribute('src');
  URL.revokeObjectURL(r.url);
  r.rects.length = 0;
}

function tmRedact(){
  const r = capture.redact;
  tmTitle.textContent = '送る前に隠す';
  if(!r){ tm.stack.pop(); tmRender(-1); return; }
  const img = r.img;
  img.className = 'redact-img';
  img.alt = '撮った郵便物';
  img.draggable = false;
  const layer = h('div', {class:'redact-layer'});
  const frame = h('div', {class:'redact-frame', hidden:true});
  const pad = h('div', {class:'redact-pad'}, img, layer, frame);
  const stage = h('div', {class:'redact-stage'}, pad);
  tmBody.append(stage);

  const count = h('span', {class:'redact-count'});
  const undoBtn = h('button', {type:'button', class:'cancel-btn'}, '1つ戻す');
  const clearBtn = h('button', {type:'button', class:'cancel-btn'}, '全部消す');
  const retakeBtn = h('button', {type:'button', class:'cancel-btn'}, '撮り直す');
  const sendBtn = h('button', {type:'button', class:'tm-btn capture-main'}, '送る');
  tmFoot.append(
    h('p', {class:'tm-note redact-note'}, '口座番号・マイナンバーなど、隠したい所を指でなぞって黒く塗ります。', count),
    h('div', {class:'tm-pair capture-pair'}, undoBtn, clearBtn, retakeBtn),
    sendBtn);

  const pct = v=>`${(v * 100).toFixed(4)}%`;
  const place = (el, q)=>Object.assign(el.style, {left:pct(q.x), top:pct(q.y), width:pct(q.w), height:pct(q.h)});
  const drawRects = ()=>{
    layer.replaceChildren(...r.rects.map(q=>{ const el = h('div', {class:'redact-rect'}); place(el, q); return el; }));
    count.textContent = `隠した場所 ${r.rects.length} か所`;
    undoBtn.disabled = clearBtn.disabled = !r.rects.length;
  };
  drawRects();

  // 写真を、隠す画面の幅・高さに収まるいちばん大きい大きさで出す（縦長でも全体が見える）
  const fit = ()=>{
    if(!pad.isConnected) return;
    const s = Math.min(stage.clientWidth / img.naturalWidth, stage.clientHeight / img.naturalHeight);
    pad.style.width = `${Math.floor(img.naturalWidth * s)}px`;
    pad.style.height = `${Math.floor(img.naturalHeight * s)}px`;
  };
  r.fit = fit;
  requestAnimationFrame(fit);

  // ドラッグで四角を描く（写真の上ではスクロール・拡大しない。CSS の touch-action:none）
  let drag = null;
  const pointAt = e=>{
    const b = pad.getBoundingClientRect();
    return {x:Math.min(1, Math.max(0, (e.clientX - b.left) / b.width)), y:Math.min(1, Math.max(0, (e.clientY - b.top) / b.height)), b};
  };
  const boxOf = (a, c)=>({x:Math.min(a.x, c.x), y:Math.min(a.y, c.y), w:Math.abs(c.x - a.x), h:Math.abs(c.y - a.y)});
  pad.addEventListener('pointerdown', e=>{
    if(drag || !e.isPrimary || (e.pointerType === 'mouse' && e.button !== 0)) return;
    e.preventDefault();
    drag = {id:e.pointerId, start:pointAt(e)};
    pad.setPointerCapture(e.pointerId);
  });
  pad.addEventListener('pointermove', e=>{
    if(!drag || e.pointerId !== drag.id) return;
    e.preventDefault();
    place(frame, boxOf(drag.start, pointAt(e)));
    frame.hidden = false;
  });
  const finish = (e, keep)=>{
    if(!drag || e.pointerId !== drag.id) return;
    const end = pointAt(e);
    const q = boxOf(drag.start, end);
    drag = null;
    frame.hidden = true;
    if(keep && q.w * end.b.width >= REDACT_MIN_PX && q.h * end.b.height >= REDACT_MIN_PX){
      r.rects.push(q);
      drawRects();
    }
  };
  pad.addEventListener('pointerup', e=>finish(e, true));
  pad.addEventListener('pointercancel', e=>finish(e, false));
  pad.addEventListener('contextmenu', e=>e.preventDefault());

  undoBtn.addEventListener('click', ()=>{ r.rects.pop(); drawRects(); });
  clearBtn.addEventListener('click', ()=>{ r.rects.length = 0; drawRects(); });
  retakeBtn.addEventListener('click', ()=>{
    const kind = r.kind;
    tm.stack.pop();
    tmRender(-1); // 撮影の画面に戻す（tmCapture でこの写真を捨てる）
    sendPhoto(kind); // タップの中でカメラを開く
  });
  sendBtn.addEventListener('click', ()=>{
    if(capture.sending) return;
    let image;
    try { image = Promise.resolve(photoToJpeg(img, r.rects)); }
    catch(err){ image = Promise.reject(err); }
    const kind = r.kind;
    releaseRedact();
    tm.stack.pop();
    uploadPhoto(kind, image, -1);
  });
}
window.addEventListener('resize', ()=>{ if(capture.redact && capture.redact.fit) capture.redact.fit(); });

// 最近撮った分と、まだ読まれていない件数を読み込む
// quiet：自動の読み込み直し。失敗しても今の一覧を残し、読み込む間に撮影・送信が始まっていたら結果を使わない
function loadReceiptSummary(quiet = false){
  const seq = ++receiptPoll.seq;
  return getFromGas('action=getReceipts')
    .then(data=>{
      if(seq !== receiptPoll.seq || (quiet && receiptPollPaused())) return;
      const before = capture.summary;
      capture.summary = data;
      drawReceiptSummary();
      if(receiptReadDone(before, data)){ loadStock(); loadStockImports(); loadCoupons(); }
    })
    .catch(err=>{
      if(!quiet && seq === receiptPoll.seq && capture.summaryBox && capture.summaryBox.isConnected){
        capture.summaryBox.replaceChildren(h('p', {class:'tm-note'}, `最近撮った分を読み込めませんでした（${errMsg(err)}）`));
      }
    })
    .finally(()=>{ if(seq === receiptPoll.seq) scheduleReceiptPoll(); });
}
// 前の一覧（before）から、読み取りが終わったか：「読取中」がなくなったか、読み込みの合間に未読から読み取り済みになった
function receiptReadDone(before, now){
  if(!before || now.reading) return false;
  const read = new Set(now.recent.filter(r=>r.status === 'read').map(r=>r.id));
  return before.reading > 0 || before.recent.some(r=>(r.status === '' || r.status === '再読') && read.has(r.id));
}
// ---------- 一覧の自動の読み込み直し ----------
// 撮影シートを開いていて、即時の読み取りが有効で、読取中か未読がある間だけ動かす
const receiptSheetOpen = ()=>tm.sheet === 'receipt' && tmBackdrop.classList.contains('show');
const receiptPollPaused = ()=>capture.sending || tm.busy || !!capture.redact; // 送信中・「送る前に隠す」画面
function extendReceiptPoll(){ receiptPoll.until = Date.now() + RECEIPT_POLL_MAX_MS; }
function stopReceiptPoll(){ clearTimeout(receiptPoll.timer); }
function scheduleReceiptPoll(){
  stopReceiptPoll();
  const s = capture.summary;
  if(!s || !s.instant || !(s.reading || s.unread) || !receiptSheetOpen()) return;
  receiptPoll.timer = setTimeout(()=>{
    if(!receiptSheetOpen() || Date.now() > receiptPoll.until) return;
    if(receiptPollPaused()) scheduleReceiptPoll(); // 終わるまで次の回に回す
    else loadReceiptSummary(true);
  }, RECEIPT_POLL_MS);
}

// ---------- 状態と、いつ読むかの文 ----------
// 即時の読み取りが有効なら数分後に読む。無効（GAS に起動の設定がない・止めている）なら夜 2:51 にだけ読む
const receiptInstant = ()=>!!(capture.summary && capture.summary.instant);
const RECEIPT_READING = '読取中'; // Claude が読んでいる途中の status
const RECEIPT_STATUS = {'':'今夜読みます', read:'読み取り済み', error:'読み取れませんでした', skipped:'読みません', 再読:'今夜 在庫の判断を読み直します', [RECEIPT_READING]:'いま読み取っています'};
const RECEIPT_STATUS_INSTANT = {'':'まもなく読みます', 再読:'まもなく在庫の判断を読み直します'};
const receiptStatusText = status=>(receiptInstant() && RECEIPT_STATUS_INSTANT[status]) || RECEIPT_STATUS[status] || status;
const receiptWhenRead = ()=>receiptInstant() ? '数分後に Claude が読み取ります。読めなかった分は夜 2:51 に読みます。' : '今夜 2:51 に読み取ります。';
function receiptLeadText(){
  return receiptInstant()
    ? '写真は Google ドライブに保存し、数分後に Claude が読み取って、在庫・クーポンに反映します（郵便物は期限・金額・要点を読み取ります）。読めなかった分は夜 2:51 に読みます。'
    : '写真は Google ドライブに保存し、毎晩 2:51 に Claude が読み取って、在庫・クーポンに反映します（郵便物は期限・金額・要点を読み取ります）。反映した内容は翌朝からアプリで確認できます。';
}
// 一覧の上の、読取中と未読の件数
function receiptCountText(s){
  const reading = s.reading ? `いま ${s.reading}件を読み取っています。` : '';
  if(!s.unread) return reading || 'まだ読まれていない写真はありません。';
  return `${reading}まだ読まれていないのは ${s.unread}件です（${s.instant ? 'まもなく読みます。読めなかった分は夜 2:51 に読みます' : '今夜 2:51 に読みます'}）。`;
}
const RECEIPT_RECENT_LABEL = '14日'; // 撮影画面に出す期間（GAS の RECEIPT_RECENT_DAYS）
// 「yyyy/MM/dd HH:mm」→「10/18 19:39」
function receiptWhen(v){
  const m = String(v || '').match(/^\d{4}[-\/](\d{1,2})[-\/](\d{1,2})\s+(\d{1,2}:\d{2})/);
  return m ? `${Number(m[1])}/${Number(m[2])} ${m[3]}` : '';
}
// 一覧の1行の説明：「ベルク ¥3,882・在庫 自動2・確認1・対象外5・クーポン1」
// 郵便物の読み取り済みは「差出人 件名」（通知が複数なら「・」でつなぐ）
function receiptDigest(r){
  const status = String(r.status || '');
  if(status !== 'read' && status !== '再読') return receiptStatusText(status);
  if(r.kind === RECEIPT_KIND_MAIL){
    return (r.mails || []).map(m=>[m.sender, m.title].filter(Boolean).join(' ')).filter(Boolean).join('・') || receiptStatusText(status);
  }
  const head = [r.store, r.total ? `¥${Number(r.total).toLocaleString()}` : ''].filter(Boolean).join(' ');
  const stock = r.items ? `在庫 ${[r.auto ? `自動${r.auto}` : '', r.confirm ? `確認${r.confirm}` : '', r.skip ? `対象外${r.skip}` : ''].filter(Boolean).join('・')}` : '';
  return [head, stock, r.coupons ? `クーポン${r.coupons}` : '', status === '再読' ? (receiptInstant() ? 'まもなく読み直します' : '読み直し待ち') : ''].filter(Boolean).join('・');
}
function drawReceiptSummary(){
  if(capture.leadBox) capture.leadBox.textContent = receiptLeadText();
  const box = capture.summaryBox;
  if(!box || !box.isConnected) return;
  const s = capture.summary;
  if(!s){ box.replaceChildren(h('p', {class:'tm-note'}, '最近撮った分を読み込み中…')); return; }
  box.replaceChildren(
    sectionHead('最近撮った分', `${RECEIPT_RECENT_LABEL}・${s.recent.length}件`),
    h('p', {class:'tm-note tm-lead'}, receiptCountText(s)
      + 'タップすると、在庫・クーポンにどう反映したか（郵便物は読み取った内容）を見られます。'),
    ...s.recent.map(r=>{
      const status = String(r.status || '');
      const skip = status === '' ? h('button', {type:'button', class:'row-action', disabled:capture.sending,
        onclick:e=>{ e.stopPropagation(); skipReceiptPhoto(r, e.currentTarget); }}, '取り消す') : '';
      return h('div', {class:'link-row receipt-row', role:'button', tabIndex:0, onclick:()=>{ if(!tm.busy) tmShow(tmReceiptDetail, r); }},
        h('span', {class:'main'},
          h('span', {class:'t1'}, `${r.kind || 'レシート'}・${r.count || 0}枚`),
          h('span', {class:'t2'}, [receiptWhen(r.uploadedAt), receiptDigest(r)].filter(Boolean).join('・'))),
        skip || icon('right', 16));
    }));
}

// ---------- 撮影した1件の詳細：何がどこに反映されたか ----------
const RECEIPT_DECISION_CLS = {自動追加:'auto', 確認:'confirm', 対象外:'skip'};
// 在庫取込の status → いまの状態
const STOCK_IMPORT_STATUS = {自動追加:'在庫に足しました', '':'確認待ち（きょうの「確認待ち」）', added:'在庫に追加しました', dismissed:'「追加しない」にしました', undone:'取り消しました'};
const COUPON_STATUS_LABEL = {'':'未使用（通知します）', 候補:'候補（きょうの「確認待ち」で確認）', used:'使った', dismissed:'不要', expired:'期限切れ'};

// 在庫取込の行の個数と容量：「（2個・600g）」。どちらもなければ空
function stockImportAmount(si){
  const parts = [si.qty ? `${si.qty}個` : '', normText(si.size)].filter(Boolean);
  return parts.length ? `（${parts.join('・')}）` : '';
}

function tmReceiptDetail(r){
  tmTitle.textContent = {クーポン:'クーポンの写真', [RECEIPT_KIND_MAIL]:'郵便物の読み取り'}[r.kind] || 'レシートの反映';
  tmBody.append(h('p', {class:'empty-msg'}, '読み込み中…'));
  const view = tm.stack[tm.stack.length - 1];
  getFromGas(`action=getReceiptDetail&id=${encodeURIComponent(r.id)}`)
    .then(d=>{
      if(tm.stack[tm.stack.length - 1] !== view) return; // ほかの画面に移っていたら描かない
      if(d.status === 'error') throw new Error(d.message);
      tmBody.replaceChildren();
      drawReceiptDetail(d);
    })
    .catch(err=>{
      if(tm.stack[tm.stack.length - 1] !== view) return;
      tmBody.replaceChildren(loadErrorView(err, ()=>tmRender()));
    });
}

function drawReceiptDetail(d){
  const r = d.receipt;
  if(r.kind === RECEIPT_KIND_MAIL){ drawMailDetail(d); return; }
  const status = String(r.status || '');
  const section = (title, ...children)=>h('div', {class:'tm-section'}, h('h3', {}, title), children.flat());
  tmBody.append(h('div', {class:'import-info'},
    h('div', {class:'top'}, h('span', {}, r.store || r.kind || 'レシート'), r.total ? h('b', {}, `¥${Number(r.total).toLocaleString()}`) : ''),
    h('div', {class:'sub'}, [r.purchasedAt ? `購入 ${receiptWhen(r.purchasedAt) || r.purchasedAt}` : '', r.payment, `撮影 ${receiptWhen(r.uploadedAt)}`].filter(Boolean).join(' ・ ')),
    h('div', {class:'sub'}, `状態：${receiptStatusText(status)}`),
    photoLinks(r.files)));
  if(r.note) tmBody.append(h('p', {class:'tm-note tm-lead'}, `Claude のメモ：${r.note}`));
  if(['', RECEIPT_READING, 'skipped', 'error'].includes(status)){
    if(status === '') tmBody.append(h('p', {class:'tm-note'}, `${receiptWhenRead()}読み取ったあと、ここに在庫・クーポンへの反映が出ます。`));
    if(status === RECEIPT_READING) tmBody.append(h('p', {class:'tm-note'}, 'いま Claude が読み取っています。終わると、ここに在庫・クーポンへの反映が出ます。'));
    return;
  }

  if(r.kind === 'レシート'){
    // 在庫
    const items = d.items || [];
    const stockBody = [];
    if(items.length){
      stockBody.push(h('p', {class:'tm-note tm-lead'}, 'レシートの全品目と、在庫についての判断です。在庫に登録済みでタグ「ストック」がある品目は自動で足し、登録済みでもストックタグのない品目や、新しく管理したほうがよさそうな品目は「確認」になります。'));
      items.forEach(it=>{
        const cls = RECEIPT_DECISION_CLS[it.decision] || 'skip';
        const si = it.stockImport;
        stockBody.push(h('div', {class:'receipt-line'},
          h('div', {class:'main'},
            h('span', {}, `${it.itemName || '品名不明'}${Number(it.qty) > 1 ? ` ×${it.qty}` : ''}`),
            h('span', {class:'decision ' + cls}, it.decision || '—')),
          it.matchedStock ? h('div', {class:'sub'}, `在庫の「${it.matchedStock}」と同じ物`) : '',
          it.reason ? h('div', {class:'sub'}, it.reason) : '',
          si ? h('div', {class:'sub state'}, `→ ${STOCK_IMPORT_STATUS[String(si.status || '')] || si.status}${stockImportAmount(si)}`) : ''));
      });
    } else {
      stockBody.push(h('p', {class:'tm-note'}, '品目ごとの記録がありません（品目の記録を始める前に読んだレシートです）。下の「在庫の判断を読み直す」を押すと、' + (receiptInstant() ? '数分後に記録されます。' : '今夜記録されます。')));
    }
    (d.otherStockImports || []).forEach(si=>stockBody.push(h('div', {class:'receipt-line'},
      h('div', {class:'main'}, h('span', {}, `${si.itemName}${Number(si.qty) > 1 ? ` ×${si.qty}` : ''}`),
        h('span', {class:'decision ' + (si.kind === '自動' ? 'auto' : 'confirm')}, si.kind === '自動' ? '自動追加' : '確認')),
      h('div', {class:'sub state'}, `→ ${STOCK_IMPORT_STATUS[String(si.status || '')] || si.status}${normText(si.size) ? `（${normText(si.size)}）` : ''}`))));
    tmBody.append(section(`在庫（${items.length}品目）`, stockBody));
  }

  // クーポン
  const coupons = d.coupons || [];
  if(coupons.length || r.kind === 'クーポン'){
    tmBody.append(section('クーポン', coupons.length
      ? coupons.map(c=>h('div', {class:'receipt-line'},
          h('div', {class:'main'}, h('span', {}, [c.store, c.title].filter(Boolean).join(' ')),
            h('span', {class:'decision ' + (c.status === '候補' ? 'confirm' : 'auto')}, c.status === '候補' ? '候補' : 'クーポン')),
          h('div', {class:'sub'}, COUPON_STATUS_LABEL[String(c.status || '')] || c.status)))
      : h('p', {class:'tm-note'}, 'クーポンは作られていません')));
  }

  // 在庫の判断を読み直す
  if(r.kind !== 'レシート') return;
  if(status === '再読'){
    tmBody.append(h('p', {class:'tm-note'}, '在庫の判断の読み直しを頼んであります。'
      + (receiptInstant() ? '数分後に Claude が読み直します。読めなかった分は夜 2:51 に読みます。' : '今夜 2:51 に読み直します。')));
    return;
  }
  const btn = h('button', {type:'button', class:'cancel-btn'}, '在庫の判断を読み直す');
  btn.addEventListener('click', ()=>rereadReceipt(r, btn));
  tmBody.append(h('div', {class:'tm-section tm-danger'},
    h('h3', {}, '在庫の判断を読み直す'),
    h('p', {class:'tm-note'}, '在庫の商品にタグ「ストック」を後から付けたときなどに使います。'
      + (receiptInstant() ? '数分後に Claude がこのレシートの在庫の判断だけをやり直します（できなかったときは夜 2:51）。' : '今夜 2:51 に Claude がこのレシートの在庫の判断だけをやり直します。')
      + 'クーポンはそのままで、すでに在庫に足した品目は二重に足しません。'),
    btn));
}

// 郵便物の1件：読み取った通知（「郵便物」シートの行。1枚に複数の通知があれば複数）と写真へのリンク。在庫・クーポン・読み直しは出さない
function drawMailDetail(d){
  const r = d.receipt;
  const status = String(r.status || '');
  const mails = d.mails || [];
  const first = mails[0] || {};
  tmBody.append(h('div', {class:'import-info'},
    h('div', {class:'top'}, h('span', {}, first.sender || r.kind)),
    h('div', {class:'sub'}, `撮影 ${receiptWhen(r.uploadedAt)}`),
    h('div', {class:'sub'}, `状態：${receiptStatusText(status)}`),
    photoLinks(r.files, '郵便物の写真を開く')));
  if(r.note) tmBody.append(h('p', {class:'tm-note tm-lead'}, `Claude のメモ：${r.note}`));
  if(['', RECEIPT_READING, 'skipped', 'error'].includes(status)){
    if(status === '') tmBody.append(h('p', {class:'tm-note'}, `${receiptWhenRead()}読み取ったあと、ここに期限・金額・要点が出ます。`));
    if(status === RECEIPT_READING) tmBody.append(h('p', {class:'tm-note'}, 'いま Claude が読み取っています。終わると、ここに期限・金額・要点が出ます。'));
    return;
  }
  if(!mails.length){ tmBody.append(h('p', {class:'tm-note'}, '読み取った内容がありません')); return; }
  const ymd = v=>{ const m = String(v || '').match(/^(\d{4})-(\d{2})-(\d{2})$/); return m ? `${m[1]}/${Number(m[2])}/${Number(m[3])}` : String(v || ''); };
  const yen = v=>v === '' || v == null ? '' : (isFinite(Number(v)) ? `¥${Number(v).toLocaleString()}` : String(v));
  mails.forEach(m=>{
    const fields = [
      ['宛名', personName(m.recipient)], ['差出人', m.sender], ['件名', m.title], ['要点', m.summary],
      ['期限', ymd(m.dueDate)], ['金額', yen(m.amount)], ['やること', m.action],
    ];
    tmBody.append(h('div', {class:'tm-section'},
      h('h3', {}, m.title || '郵便物'),
      h('dl', {class:'receipt-line mail-fields'}, fields.flatMap(([k, v])=>[h('dt', {}, k), h('dd', {}, String(v ?? '') || '—')]))));
  });
}

// 在庫の判断の読み直しを頼む（レシートの status を「再読」にする）
function rereadReceipt(r, btn){
  if(tm.busy) return;
  btn.disabled = true;
  btn.textContent = '依頼中…';
  tm.busy = true;
  postToGas({type:'receipt', action:'reread', id:r.id})
    .then(res=>{
      if(res.status !== 'success') throw new Error(res.message || '依頼に失敗しました');
      toast(receiptInstant() ? 'まもなく、在庫の判断を読み直します' : '今夜、在庫の判断を読み直します');
      extendReceiptPoll();
      r.status = '再読';
      tm.busy = false;
      tmRender();
      loadReceiptSummary();
    })
    .catch(err=>{ tm.busy = false; toastError(errMsg(err)); btn.disabled = false; btn.textContent = '在庫の判断を読み直す'; });
}

// 撮り間違えた写真を読まないようにする（まだ読まれていない1件だけ）
function skipReceiptPhoto(r, btn){
  if(capture.sending || tm.busy) return;
  btn.disabled = true;
  btn.textContent = '処理中…';
  tm.busy = true;
  postToGas({type:'receipt', action:'skip', id:r.id})
    .then(res=>{
      if(res.status !== 'success') throw new Error(res.message || '取り消しに失敗しました');
      if(capture.current && capture.current.id === r.id){ capture.current = null; }
      toast('この写真は読まないようにしました');
    })
    .catch(err=>toastError(errMsg(err)))
    .finally(()=>{ tm.busy = false; tmRender(); loadReceiptSummary(); });
}

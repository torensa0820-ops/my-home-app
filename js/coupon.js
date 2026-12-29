// クーポン：レシートに付いていたクーポン・割引券（夜に Claude が「クーポン」シートに書いたもの）
// 使えるクーポンは、買い物タブの店ごとの欄と「全クーポン」（js/shop.js）に券の形で出し、「使った」「不要」を選ぶ
// status=候補：レシートとして撮った写真の中で Claude が見つけたクーポン・キャンペーン・告知など。
//   きょうの「確認待ち」（js/inbox.js）から開き、内容を直して「リマインドする」（通常のクーポンになり、翌朝通知される）か「不要」を選ぶ
// repeat（monthly:9,19,29 ／ weekly:0,6）があるクーポンはくり返しの日の前日・当日に通知される。券には期間の代わりにくり返しの日を出す

let couponList = []; // 未使用（status が空）と候補（status=候補）の両方
let couponErr = null; // 読み込み直しに失敗した理由（「全クーポン」に出す）
const COUPON_CANDIDATE = '候補';

// preloaded：起動時にまとめて取得したデータ（あれば通信しない）
function loadCoupons(preloaded){
  return (preloaded ? Promise.resolve(preloaded) : getFromGas('action=getCoupons'))
    .then(rows=>{
      couponList = rows || [];
      couponErr = null;
      renderCoupons();
    })
    .catch(err=>{ couponErr = err; renderCoupons(); toastError('クーポン：' + errMsg(err)); });
}

// ---------- くり返し（repeat）----------
// monthly:9,19,29（毎月その日。-1 は末日）／ weekly:0,6（毎週その曜日。0=日〜6=土）
// 読み方（parseRepeat）・くり返しの日か（repeatMatches）・「毎月9・19・29日」（repeatLabel）は gas/shared.js（GAS と共通）
// 今日以降で、使える期間の中の次のくり返しの日（yyyy-mm-dd）。1年先までになければ空
function nextRepeatDate(c, r){
  const from = toDateInputValue(c.validFrom), until = toDateInputValue(c.validUntil);
  const d = new Date(); d.setHours(0,0,0,0);
  for(let i = 0; i <= 366; i++, d.setDate(d.getDate() + 1)){
    const ymd = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
    if(until && ymd > until) return '';
    if((!from || from <= ymd) && repeatMatches(r, ymd)) return ymd;
  }
  return '';
}
// 「毎月9・19・29日（次は10/19）」。次が今日・明日ならそう書く
function repeatText(c, r){
  const next = nextRepeatDate(c, r);
  const d = next ? daysFromToday(next) : null;
  return `${repeatLabel(r)}（${d === null ? '次はありません' : d === 0 ? '今日' : d === 1 ? '明日' : `次は${mdLabel(next)}`}）`;
}

// 使える期間「10/20〜10/26」（validFrom が空なら「〜10/26まで」）
function couponPeriod(c){
  const from = toDateInputValue(c.validFrom), until = toDateInputValue(c.validUntil);
  if(from && until) return `${mdLabel(from)}〜${mdLabel(until)}`;
  if(until) return `〜${mdLabel(until)}まで`;
  if(from) return `${mdLabel(from)}から`;
  return '期限なし';
}
// 今の状態：まだ使えない（「10/20から」）、期限が近い（今日まで・明日まで・あと3日）など
// cls：later（まだ使えない）・soon（3日以内）・urgent（今日まで）
// くり返しのクーポンは、次の日が今日（soon）・明日なら「今日」「明日」
function couponState(c){
  const from = toDateInputValue(c.validFrom), until = toDateInputValue(c.validUntil);
  if(from && daysFromToday(from) > 0) return {label:`${mdLabel(from)}から`, cls:'later'};
  const r = parseRepeat(c.repeat);
  if(r){
    const next = nextRepeatDate(c, r);
    const d = next ? daysFromToday(next) : null;
    return d === 0 ? {label:'今日', cls:'soon'} : d === 1 ? {label:'明日', cls:''} : {label:'', cls:''};
  }
  if(!until) return {label:'', cls:''};
  const d = daysFromToday(until);
  if(d <= 0) return {label:'今日まで', cls:'urgent'};
  if(d === 1) return {label:'明日まで', cls:'soon'};
  return {label:`あと${d}日`, cls:d <= 3 ? 'soon' : ''};
}
// 期限の近い順（期限なしは最後）。期限が過ぎたものは出さない（翌朝の通知で expired になる）
// candidate なら候補、そうでなければ未使用のクーポン
function sortedCoupons(candidate = false){
  const key = c=>toDateInputValue(c.validUntil) || '9999-99-99';
  return couponList
    .filter(c=>(String(c.status || '') === COUPON_CANDIDATE) === candidate)
    .filter(c=>!toDateInputValue(c.validUntil) || daysFromToday(toDateInputValue(c.validUntil)) >= 0)
    .sort((a, b)=>key(a).localeCompare(key(b)));
}

// クーポンが変わったとき：買い物・全クーポン・確認待ちと、きょうを描き直す
function renderCoupons(){
  renderShop();
  navRender(shopStack, drawCouponPage);
  inboxChanged();
}

// 券の左に大きく出す文字：「100円引き」→「100円」と「引き」。数字がないか、前後に長い文があれば null（右に全文を出す）
function couponBig(title){
  const m = String(title || '').match(/^(.*?)(\d[\d,.]*\s*(?:円|%|％|倍|割|ポイント|pt|点|個|枚|本))(.*)$/i);
  if(!m) return null;
  const rest = m[1] && m[3] ? null : normText(m[1] || m[3]);
  return rest === null || rest.length > 6 || m[2].length > 7 ? null : {big:m[2], small:rest};
}
// 券の形のカード。store：店名も出す（店が2つ以上あるリスト）。full：「全クーポン」の券（くわしい内容・写真・「不要」も出す）
function couponTicket(c, {store = false, full = false} = {}){
  const st = couponState(c);
  const r = parseRepeat(c.repeat);
  const big = couponBig(c.title);
  // くり返しのクーポンは何度も使うので「使った」を出さず、「通知しない」（dismissed）だけにする
  const main = h('button', {type:'button', class:r ? 'row-action' : 'ink-btn'}, r ? '通知しない' : '使った');
  const dismiss = full && !r ? h('button', {type:'button', class:'row-action'}, '不要') : '';
  const buttons = [main, dismiss].filter(Boolean);
  main.addEventListener('click', ()=>couponDone(c, r ? 'dismiss' : 'used', buttons));
  if(dismiss) dismiss.addEventListener('click', ()=>couponDone(c, 'dismiss', buttons));
  const photos = full ? photoLinks(c.fileId ? [c.fileId] : [], '写真を開く') : '';
  const when = r ? (st.label ? repeatLabel(r) : repeatText(c, r)) : couponPeriod(c);
  return h('div', {class:'ticket-box'},
    h('div', {class:'ticket ' + st.cls},
      h('div', {class:'ticket-big'}, big ? [h('b', {}, big.big), big.small ? h('span', {}, big.small) : ''] : icon('ticket', 30)),
      h('div', {class:'ticket-main'},
        store ? h('span', {class:'t2'}, c.store) : '',
        big ? '' : h('span', {class:'t1'}, c.title || 'クーポン'),
        c.detail ? h('span', {class:big ? 't1' : 't2'}, c.detail) : '',
        h('span', {class:'when'}, st.label ? h('b', {}, st.cls === 'later' ? st.label + '使える' : st.label) : '', st.label && when ? '・' : '', when)),
      h('div', {class:'ticket-btns'}, main, dismiss)),
    photos);
}

// くり返しの入力：「なし・毎月・毎週」を選び、毎月は日付（「9,19,29」。末日は -1）、毎週は曜日のチップで選ぶ
// value() は repeat 列の書き方（monthly:9,19,29 など）。入力が読めなければ null
function createRepeatEditor(initial){
  const r = parseRepeat(initial);
  const type = {value:r ? r.type : ''};
  const seg = h('div', {class:'seg'}, [['', 'なし'], ['monthly', '毎月'], ['weekly', '毎週']].map(([v, label])=>h('button', {type:'button', class:v === type.value ? 'on' : '', onclick:e=>{
    type.value = v;
    seg.querySelectorAll('button').forEach(b=>b.classList.toggle('on', b === e.currentTarget));
    show();
  }}, label)));
  const days = h('input', {type:'text', inputMode:'numeric', placeholder:'日付を「,」区切りで（例：9,19,29。末日は -1）',
    value:r && r.type === 'monthly' ? r.values.join(',') : ''});
  const picked = new Set(r && r.type === 'weekly' ? r.values : []);
  const weeks = h('div', {class:'chips repeat-weeks'}, CHORE_WEEKDAYS.map((w, i)=>{
    const chip = h('button', {type:'button', class:'chip' + (picked.has(i) ? ' on' : '')}, w);
    chip.addEventListener('click', ()=>{ if(picked.has(i)) picked.delete(i); else picked.add(i); chip.classList.toggle('on', picked.has(i)); });
    return chip;
  }));
  const show = ()=>{ days.hidden = type.value !== 'monthly'; weeks.hidden = type.value !== 'weekly'; };
  show();
  return {
    el:field('くり返し（任意）', seg, h('div', {class:'repeat-input'}, days, weeks)),
    value(){
      if(!type.value) return '';
      const list = type.value === 'monthly' ? normText(days.value).replace(/[、，\s]+/g, ',') : [...picked].join(',');
      const parsed = parseRepeat(`${type.value}:${list}`);
      return parsed ? `${parsed.type}:${parsed.values.join(',')}` : null;
    }
  };
}

// 候補の1件：店・内容（直せる）・詳細・期間（直せる）・くり返し（直せる）・写真。「不要」「リマインドする」
function tmCouponCandidate(c){
  tmTitle.textContent = 'クーポンの確認';
  const title = h('input', {type:'text', value:c.title || '', placeholder:'例：次回100円引き'});
  const from = h('input', {type:'date', value:toDateInputValue(c.validFrom)});
  const until = h('input', {type:'date', value:toDateInputValue(c.validUntil)});
  const repeat = createRepeatEditor(c.repeat);
  const remind = h('button', {type:'button', class:'tm-btn'}, 'リマインドする');
  const dismiss = h('button', {type:'button', class:'cancel-btn fit'}, '不要');
  remind.addEventListener('click', ()=>{
    const values = {title:normText(title.value), validFrom:from.value, validUntil:until.value, repeat:repeat.value()};
    if(!values.title){ toastError('内容を入力してください'); return; }
    if(values.validFrom && values.validUntil && values.validFrom > values.validUntil){ toastError('開始日が期限より後になっています'); return; }
    if(values.repeat === null){ toastError('くり返しの日付・曜日を正しく入れてください'); return; }
    couponDone(c, 'remind', [remind, dismiss], values);
  });
  dismiss.addEventListener('click', ()=>couponDone(c, 'dismiss', [remind, dismiss]));
  tmBody.append(
    sectionHead(c.store || '店名不明', photoLinks(c.fileId ? [c.fileId] : [], '写真を開く')),
    c.detail ? h('p', {class:'tm-note tm-lead'}, c.detail) : '',
    field('内容', title),
    h('div', {class:'pair'}, field('使える日（任意）', from), field('期限（任意）', until)),
    repeat.el,
    h('p', {class:'tm-note'}, '「リマインドする」と、買い物の画面に出て、翌朝から通知します。'));
  tmFoot.append(h('div', {class:'tm-pair'}, dismiss, remind));
}

// 「使った」（used）・「不要」（dismiss）・候補の「リマインドする」（remind。values に直した内容）
const COUPON_DONE_MSG = {used:'使ったクーポンにしました', dismiss:'不要にしました', remind:'クーポンにしました（翌朝通知します）'};
let couponBusy = false; // 通信中は、ほかのクーポンの操作を受け付けない
function couponDone(c, action, buttons, values = {}){
  if(couponBusy) return;
  buttons.forEach(b=>{ b.disabled = true; });
  couponBusy = true;
  postToGas({type:'coupon', action, id:c.id, ...values})
    .then(res=>{
      if(res.status !== 'success') throw new Error(res.message || '処理に失敗しました');
      // リマインドした候補は未使用のクーポンとして一覧に移す（notifiedOn は空のまま）
      couponList = action === 'remind'
        ? couponList.map(x=>x.id === c.id ? {...x, ...values, status:'', notifiedOn:''} : x)
        : couponList.filter(x=>x.id !== c.id);
      if(tmIsOpen(tmCouponCandidate)) inboxBack();
      renderCoupons();
      couponBusy = false;
      toast(action === 'dismiss' && parseRepeat(c.repeat) ? 'もう通知しないようにしました' : COUPON_DONE_MSG[action]);
    })
    .catch(err=>{ couponBusy = false; toastError(errMsg(err)); buttons.forEach(b=>{ b.disabled = false; }); });
}

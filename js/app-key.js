// 合言葉の入力欄：この端末に最初の1回だけ入れる。合っているかを GAS に確かめてから保存する
// 「…」（設定と管理）の「合言葉」から開く。GAS に合言葉で断られたときは、ひとりでに開く
// 編集中の画面を閉じずに済むよう、編集用のシート（tm）とは別の、上に重なるシートにする
// 合言葉の保存と送信は js/common.js（appKey・sendToGas）

const APP_KEY_TEXT = {
  missing:'合言葉を入れてください',
  wrong:'合言葉が違います。入れ直してください',
  unset:'GAS に合言葉が設定されていません',
};
const keyBackdrop = document.getElementById('key-backdrop');
const keyForm = document.getElementById('key-form');
const keyInput = document.getElementById('key-input');
const keySubmit = document.getElementById('key-submit');
const keyStatus = document.getElementById('key-status');
const keyError = document.getElementById('key-error');
let appKeyProblem = '';      // GAS に断られた理由（missing / wrong / unset）。断られていなければ空
let appKeyNeedsLoad = false; // 起動時のデータを合言葉で断られた（合言葉が合ったら、開き直してデータを読む）

function appKeyStatusText(){ return !appKey ? '未設定' : appKeyProblem ? '入れ直しが必要です' : '設定済み'; }
function drawAppKey(){
  const ok = !!appKey && !appKeyProblem;
  keyStatus.textContent = appKeyStatusText();
  keyStatus.classList.toggle('ok', ok);
  document.body.classList.toggle('key-alert', !ok); // 「…」のボタンに赤い点を付ける
}
function openAppKey(message = ''){
  keyError.textContent = message;
  drawAppKey();
  keyBackdrop.classList.add('show');
}
function closeAppKey(){
  keyBackdrop.classList.remove('show');
  keyInput.value = '';
  keyInput.blur();
}
// GAS に合言葉で断られたとき（js/common.js から呼ぶ）。続けて断られても、入力中の文字は消さない
function appKeyRejected(problem){
  appKeyProblem = problem;
  openAppKey(APP_KEY_TEXT[problem] || '');
}

keyForm.addEventListener('submit', async e=>{
  e.preventDefault();
  const key = keyInput.value.trim();
  if(!key || keySubmit.disabled) return;
  keySubmit.disabled = true;
  keySubmit.textContent = '確かめています…';
  keyError.textContent = '';
  try {
    const res = await sendToGas({type:'checkKey'}, POST_TIMEOUT_MS, key);
    if(res.status !== 'success') throw new Error(res.message);
    if(!res.keySet) throw new Error(APP_KEY_TEXT.unset);
    try { localStorage.setItem(APP_KEY_STORAGE, key); }
    catch(_){ throw new Error('この端末に保存できませんでした'); }
    appKey = key;
    appKeyProblem = '';
    drawAppKey();
    closeAppKey();
    if(appKeyNeedsLoad){ location.reload(); return; }
    if(tmIsOpen(menuView)) tmRender();
    toast('合言葉を設定しました');
  } catch(err) {
    keyError.textContent = errMsg(err);
  } finally {
    keySubmit.disabled = false;
    keySubmit.textContent = '設定する';
  }
});
document.getElementById('key-show').addEventListener('change', e=>{ keyInput.type = e.target.checked ? 'text' : 'password'; });
document.getElementById('key-close').addEventListener('click', closeAppKey);
keyBackdrop.addEventListener('click', e=>{ if(e.target === keyBackdrop) closeAppKey(); });
drawAppKey();

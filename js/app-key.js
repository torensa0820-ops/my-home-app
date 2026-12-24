// 合言葉の入力欄：この端末に最初の1回だけ入れる。合っているかを GAS に確かめてから保存する
// ヘッダーの鍵のボタンで開く。GAS に合言葉で断られたときは、ひとりでに開く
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
const keyBtn = document.getElementById('key-btn');
let appKeyProblem = '';      // GAS に断られた理由（missing / wrong / unset）。断られていなければ空
let appKeyNeedsLoad = false; // 起動時のデータを合言葉で断られた（合言葉が合ったら、開き直してデータを読む）

function drawAppKey(){
  const ok = !!appKey && !appKeyProblem;
  keyStatus.textContent = ok ? '設定済み' : appKeyProblem && appKey ? '入れ直しが必要です' : '未設定';
  keyStatus.classList.toggle('ok', ok);
  keyBtn.classList.toggle('alert', !ok);
  keyBtn.setAttribute('aria-label', `合言葉（${keyStatus.textContent}）`);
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
keyBtn.addEventListener('click', ()=>openAppKey());
drawAppKey();

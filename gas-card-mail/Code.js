// =========================================================
// カード利用通知メールの取り込み（読み取り用 Gmail のアカウントで動かす GAS。くらしログの GAS とは別のプロジェクト）
//
// 三井住友カードの「ご利用のお知らせ」メール（iCloud メールから転送されたもの）を読み、
// 「我が家の総合管理」スプレッドシートの「カード利用」シートに1件1行で追記する。
// Discord への通知と予算の計算は、くらしログの GAS（gas/card-budget.js の cardBudgetTick）が行う。
// ここではメールを読んでシートに書くだけにして、Webhook などの設定はくらしログの GAS 側に置く。
//
// メール本文は外部の人が書いたデータとして扱う。決まった形の行（利用日・利用先・利用取引・利用金額）だけを
// 正規表現で取り出し、それ以外の文はシートにもログにも使わない。
//
// スクリプト プロパティ
//   SPREADSHEET_ID … 書き込み先のスプレッドシートの ID（必須。このアカウントに編集者として共有済み）
//
// 使い方
//   1. くらしログの GAS で setupCardBudget を実行し、「カード利用」シートを作っておく
//   2. debugCardMailPreview で、2026/10 の利用通知の読み取り結果をログで確かめる（シートには書かない）
//   3. setupCardMailTrigger を一度実行する（importCardUsageMails を5分ごとに動かすトリガーを作る。何度実行しても重複しない）
// =========================================================

const CARD_SHEET_USAGE = "カード利用";
const CARD_MAIL_FROM = "statement@vpass.ne.jp";
// 件名は「ご利用のお知らせ【三井住友カード】」。転送で「Fwd:」が付いても当たるよう語句で探す
const CARD_MAIL_QUERY = `from:${CARD_MAIL_FROM} subject:"ご利用のお知らせ" subject:"三井住友カード"`;
// 定期実行で探す期間。初めて動かしたときに古い利用を取り込まないよう短くする（重複は messageId で防ぐ）
const CARD_MAIL_NEWER_THAN = "newer_than:7d";
const CARD_STORE_MAX = 60; // 利用先の名前の長さの上限（これより長い部分は切る）

// ---- 【トリガーで5分ごとに実行】新しい利用通知メールを読み、「カード利用」に追記する ----
function importCardUsageMails() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return; // 前回の実行がまだ続いていれば今回は何もしない
  try {
    const threads = GmailApp.search(`${CARD_MAIL_QUERY} ${CARD_MAIL_NEWER_THAN}`, 0, 50);
    if (!threads.length) return;
    const sheet = getCardUsageSheet_();
    const headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].map(String);
    const known = knownMessageIds_(sheet, headers);
    const now = Utilities.formatDate(new Date(), "Asia/Tokyo", "yyyy/MM/dd HH:mm:ss");
    let added = 0;
    threads.forEach(thread => thread.getMessages().forEach(msg => {
      const id = msg.getId();
      if (known.has(id)) return; // 取り込み済み
      if (!isFromCardCompany_(msg)) return; // スレッドにほかの差出人のメールが混ざっていても読まない
      cardMailToRows(id, msg.getPlainBody(), msg.getDate(), now).forEach(row => {
        sheet.appendRow(headers.map(h => row[h] === undefined ? "" : row[h]));
        added++;
      });
      known.add(id);
    }));
    if (added) Logger.log(`カード利用を${added}行追記しました。`);
  } finally {
    lock.releaseLock();
  }
}

// メール1通を「カード利用」の行にする（見出し → 値のオブジェクトの配列）
// 1通に複数の利用があれば messageId の末尾に #1, #2 … を付ける。
// 読み取れなかったメールは amount=0・note「読み取れなかったメール」の行を1行入れる
// （同じメールを毎回読み直さないため。くらしログの通知で「読み取れなかった」と知らせる）
function cardMailToRows(messageId, body, receivedDate, createdAt) {
  const usages = parseCardMail(body);
  const base = { source: "メール", createdAt: createdAt, notifiedAt: "" };
  if (!usages.length) {
    const usedAt = Utilities.formatDate(receivedDate, "Asia/Tokyo", "yyyy/MM/dd HH:mm");
    return [Object.assign({}, base, {
      id: Utilities.getUuid(), usedAt: usedAt, month: usedAt.slice(0, 7).replace("/", "-"),
      store: "", amount: 0, messageId: messageId, note: "読み取れなかったメール（Gmail で本文を確認）",
    })];
  }
  return usages.map((u, i) => Object.assign({}, base, {
    id: Utilities.getUuid(), usedAt: u.usedAt, month: u.usedAt.slice(0, 7).replace("/", "-"),
    store: u.store, amount: u.amount, messageId: usages.length > 1 ? `${messageId}#${i + 1}` : messageId,
    note: u.kind && u.kind !== "買物" ? u.kind : "",
  }));
}

// ---- メール本文の読み取り（以前の gas-mail の parseCardMail を元にしたもの） ----
// 本文から次の形の行だけを取り出す。それ以外の文は使わない
//   項目ごとの行：「◇利用日：yyyy/MM/dd HH:mm」「◇利用先：店名」「◇利用取引：買物」「◇利用金額：1,550円」
//   1行に並ぶ形：「ご利用日時：yyyy/MM/dd HH:mm 店名（買物） 545円」
//   金額が「3,153.00 JPY」の形（JPY 以外の通貨は円の金額が分からないので読まない）
// 利用取引が取消・返品・返金のものはマイナスの金額にする
// 戻り値：[{usedAt:"yyyy/MM/dd HH:mm", store, kind, amount}]
function parseCardMail(body) {
  const text = String(body || "").normalize("NFKC").replace(/\r/g, "");
  const pad = s => String(s).padStart(2, "0");
  const result = [];
  const add = (m, store, kind, amountText) => {
    const yen = Math.round(Number(amountText.replace(/,/g, ""))); // 「3,153.00」のような小数つきも整数の円にする
    const name = cleanCardStore_(store);
    if (!name || !(yen > 0)) return;
    const refund = /取消|取り消し|返品|返金|キャンセル/.test(kind);
    result.push({
      usedAt: `${m[1]}/${pad(m[2])}/${pad(m[3])} ${pad(m[4])}:${m[5]}`,
      store: name, kind: cleanCardStore_(kind), amount: refund ? -yen : yen,
    });
  };
  let m;
  // 項目ごとの行（「利用日時」ではなく「利用日」の直後に「:」が来るものだけ）
  const lines = /利用日\s*:\s*(\d{4})\/(\d{1,2})\/(\d{1,2})\s+(\d{1,2}):(\d{2})[^\n]*\n\s*◇?\s*利用先\s*:([^\n]*)\n\s*◇?\s*利用取引\s*:([^\n]*)\n\s*◇?\s*利用金額\s*:\s*([\d,]+(?:\.\d+)?)\s*(?:円|JPY)/g;
  while ((m = lines.exec(text))) add(m, m[6], m[7], m[8]);
  if (result.length) return result;
  const inline = /ご利用日時\s*:\s*(\d{4})\/(\d{1,2})\/(\d{1,2})\s+(\d{1,2}):(\d{2})([\s\S]{0,200}?)([\d,]+(?:\.\d+)?)\s*(?:円|JPY)/g;
  while ((m = inline.exec(text))) {
    // 日時と金額の間の文字が「店名（取引の種類）」
    const between = m[6].replace(/\s+/g, " ").trim();
    const kindMatch = between.match(/^(.*?)\s*\(([^()]*)\)$/);
    add(m, kindMatch ? kindMatch[1] : between, kindMatch ? kindMatch[2] : "", m[7]);
  }
  return result;
}

// 利用先・取引の種類として使う文字だけにそろえる（制御文字を除き、空白をつめ、長すぎる分を切る）
function cleanCardStore_(s) {
  return String(s || "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, CARD_STORE_MAX);
}

// 差出人がカード会社のメールか（表示名つきの「三井住友カード <statement@vpass.ne.jp>」も当たる）
function isFromCardCompany_(msg) {
  const m = String(msg.getFrom() || "").match(/<([^>]+)>/);
  return (m ? m[1] : String(msg.getFrom() || "")).trim().toLowerCase() === CARD_MAIL_FROM;
}

// 取り込み済みのメールの ID（messageId 列の値から末尾の #n を外したもの）
function knownMessageIds_(sheet, headers) {
  const col = headers.indexOf("messageId");
  if (col === -1) throw new Error("「カード利用」シートに messageId の列がありません。");
  const last = sheet.getLastRow();
  if (last < 2) return new Set();
  return new Set(sheet.getRange(2, col + 1, last - 1, 1).getValues()
    .map(r => String(r[0]).replace(/#\d+$/, "")).filter(Boolean));
}

function getCardUsageSheet_() {
  const id = PropertiesService.getScriptProperties().getProperty("SPREADSHEET_ID");
  if (!id) throw new Error("スクリプトプロパティ SPREADSHEET_ID が設定されていません。");
  const sheet = SpreadsheetApp.openById(id).getSheetByName(CARD_SHEET_USAGE);
  if (!sheet) throw new Error("「カード利用」シートがありません。くらしログの GAS で setupCardBudget を実行してください。");
  return sheet;
}

// ---- 【一度だけ実行】importCardUsageMails を5分ごとに動かすトリガーを作る（何度実行しても1つだけ） ----
// 以前の家計簿の取り込み（importCardMails）のトリガーが残っていれば消す
function setupCardMailTrigger() {
  ScriptApp.getProjectTriggers()
    .filter(t => ["importCardUsageMails", "importCardMails"].indexOf(t.getHandlerFunction()) !== -1)
    .forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger("importCardUsageMails").timeBased().everyMinutes(5).create();
  Logger.log("importCardUsageMails を5分ごとに実行するトリガーを作りました。");
}

// ---- 【確認用】過去の利用通知（既定は 2026/10）の読み取り結果をログに出す（シートには書かない） ----
// 期間を変えるときは引数に Gmail の検索条件を渡す（例：debugCardMailPreview("after:2026/12/01")）
function debugCardMailPreview(range) {
  const threads = GmailApp.search(`${CARD_MAIL_QUERY} ${range || "after:2026/10/01 before:2026/11/01"}`, 0, 50);
  if (!threads.length) { Logger.log("利用通知メールが見つかりません。転送の設定を確認してください。"); return; }
  let count = 0, failed = 0;
  threads.forEach(t => t.getMessages().forEach(msg => {
    if (!isFromCardCompany_(msg)) return;
    const rows = cardMailToRows(msg.getId(), msg.getPlainBody(), msg.getDate(), "(preview)");
    rows.forEach(r => {
      count++;
      if (r.note.indexOf("読み取れなかった") === 0) failed++;
      Logger.log(`${r.usedAt}｜${r.store || "（読み取れず）"}｜${r.amount}円｜month=${r.month}｜messageId=${r.messageId}${r.note ? "｜" + r.note : ""}`);
    });
  }));
  Logger.log(`${count}行（うち読み取れなかったメール ${failed}通）`);
}

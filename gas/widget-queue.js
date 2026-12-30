// =========================================================
// ウィジェットの依頼：iPhone のウィジェットから届いた「完了の依頼」を処理する
// ・「ウィジェット操作」シート：1行＝1つの依頼。ウィジェットは合言葉を持てないので doPost を呼ばず、このシートの末尾に A〜E 列を書く
// ・5分ごとの checkReminders（reminder-notify.js）から、スクリプトのロックの中で processWidgetQueue を呼ぶ
// ・ウィジェットの追記はこのロックの外で起きる。末尾に足されるだけなので読んだ行の番号はずれないが、書く直前に同じ行かを確かめる
// ・シートがあることを合図に、ウィジェットに完了のボタンが出る。だから作るのは setupWidgetQueue だけ（ほかの処理からは作らない）
// =========================================================
const SHEET_WIDGET_QUEUE = "ウィジェット操作";
const WIDGET_QUEUE_HEADERS = ["id", "requestedAt", "reminderId", "action", "status", "processedAt"]; // ウィジェットが列の位置で書くので、順番を変えない
const WIDGET_QUEUE_DATE_COLUMNS = ["requestedAt", "processedAt"]; // UTC の ISO 文字列で持つ列
const WIDGET_QUEUE_INPUT_COLUMNS = 5; // ウィジェットが書く列の数（A〜E）
const WIDGET_QUEUE_WAIT_MS = 150 * 1000; // 依頼からこの時間がたつまで処理しない（ウィジェットで取りやめられるのは120秒まで）
const WIDGET_QUEUE_KEEP_MS = 7 * 86400000; // 処理した行を残す時間
const WIDGET_QUEUE_DONE = "完了";
const WIDGET_QUEUE_CANCELED = "取消";
const WIDGET_QUEUE_SKIPPED = "対象外";

// 届いた依頼を処理し、古い行を消す（ロックは呼び出し側で取る）。シートがなければ何もしない
// 1件が失敗しても、ほかは行う（最後にまとめてエラーにする）。失敗した依頼は status が空のまま残り、次の5分ごとの処理でもう一度判断する
// 完了の書き込みのあとで status を書けなかったときも、次は「すでに完了」と判断するので、二重に完了しない
function processWidgetQueue(ss, now) {
  const sheet = ss.getSheetByName(SHEET_WIDGET_QUEUE);
  if (!sheet) return;
  const plan = widgetQueuePlan(ss, sheet, now);
  const errors = [];
  const attempt = (label, fn) => {
    try { fn(); } catch (e) { errors.push(e); Logger.log(`ウィジェットの依頼：${label}に失敗：${e}`); }
  };
  plan.groups.filter(g => g.status).forEach(g => attempt(`${g.last._row}行目の処理`, () => {
    if (g.status === WIDGET_QUEUE_DONE) {
      reminderMarkDone(plan.reminders.sheet, plan.reminders.headers, g.item, now);
      SpreadsheetApp.flush(); // 完了の書き込みが済んでから、依頼を「完了」にする
    }
    // 上の行から書く。途中で失敗しても、いちばん後の行が空のまま残るので、次も同じ判断になる（取りやめた依頼を完了にしない）
    g.rows.forEach(o => widgetQueueMark(sheet, o, o === g.last ? g.status : WIDGET_QUEUE_CANCELED, now));
  }));
  if (plan.expired) attempt("古い行の削除", () => {
    // 行番号がずれないよう、消す直前に読み直す
    reminderDeleteRows(sheet, widgetQueueRows(sheet).filter(o => widgetQueueExpired(o, now)).map(o => o._row));
  });
  if (errors.length) throw errors[0];
}

// どの依頼をどう扱うかを決める（書き込みはしない）
// groups：reminderId ごとに [{ rows（上の行から）, last（いちばん後の行）, status（last に書く値。"" なら今回は触らない）, reason, item（やることの行） }]
// reminders：「リマインダー」シートを読んだもの（調べる必要がなければ null）、expired：消す行の数
function widgetQueuePlan(ss, sheet, now) {
  const rows = widgetQueueRows(sheet);
  const byReminder = new Map();
  rows.filter(o => widgetQueueText(o.status) === "").forEach(o => {
    const id = widgetQueueText(o.reminderId);
    if (!byReminder.has(id)) byReminder.set(id, []);
    byReminder.get(id).push(o);
  });
  let reminders = null, lists = null; // done の依頼があるときだけ読む
  const judge = last => {
    const requested = widgetQueueTime(last.requestedAt);
    const action = widgetQueueText(last.action);
    const skip = (reason, item) => ({ status: WIDGET_QUEUE_SKIPPED, reason: reason, item: item });
    if (isNaN(requested)) return skip("requestedAt が読めない");
    if (now.getTime() - requested < WIDGET_QUEUE_WAIT_MS) return { status: "", reason: "取りやめを待っている" };
    if (action === "cancel") return { status: WIDGET_QUEUE_CANCELED, reason: "取りやめ" };
    if (action !== "done") return skip("action が読めない");

    if (!reminders) {
      const reminderSheet = ss.getSheetByName(SHEET_REMINDER);
      reminders = Object.assign({ sheet: reminderSheet }, receiptRead(reminderSheet));
      lists = reminderLists(ss);
    }
    const item = reminders.rows.find(o => String(o.id) === widgetQueueText(last.reminderId));
    if (!item) return skip("やることの行が見つからない");
    if (String(item.status ?? "") !== "") return skip("すでに完了・削除されている", item);
    if (choreParseRule(item.rule) && receiptTime(item.lastDone) > requested) return skip("依頼のあとに完了している", item);
    // ウィジェットに出るのは今日までの分だけなので、次の予定が依頼した日より先なら、依頼の前に（アプリなどで）完了している
    if (choreParseRule(item.rule) && widgetQueueDay(receiptTime(item.nextDue)) > widgetQueueDay(requested)) return skip("次の予定が先なので、すでに完了している", item);
    const list = lists.find(l => String(l.id) === String(item.listId));
    if (list && list.askStock) return skip("在庫に足すかを聞くリスト", item);
    return { status: WIDGET_QUEUE_DONE, reason: "完了にする", item: item };
  };
  const groups = [...byReminder.values()].map(group => {
    const last = group[group.length - 1];
    return Object.assign({ rows: group, last: last }, judge(last));
  });
  return { groups: groups, reminders: reminders, expired: rows.filter(o => widgetQueueExpired(o, now)).length };
}

// シートの行（何も書かれていない行は除く）。列の位置で書かれるので、見出しの順番が違えばエラーにする
// id が空の行も、処理されずに残り続けないように読む（receiptRead は除いてしまう）
function widgetQueueRows(sheet) {
  const values = sheet.getDataRange().getValues();
  if (!widgetQueueHeadersOk(values[0])) throw new Error(`「${SHEET_WIDGET_QUEUE}」シートの見出しが違います（左から ${WIDGET_QUEUE_HEADERS.join(", ")}）。`);
  return values.slice(1).map((r, i) => {
    const o = { _row: i + 2, _key: widgetQueueKey(r) };
    WIDGET_QUEUE_HEADERS.forEach((h, j) => { o[h] = r[j]; });
    return o;
  }).filter(o => WIDGET_QUEUE_HEADERS.some(h => widgetQueueText(o[h]) !== ""));
}

function widgetQueueHeadersOk(row) {
  return WIDGET_QUEUE_HEADERS.every((h, i) => String(row[i] ?? "") === h);
}

// 同じ行かを確かめるための値（ウィジェットが書く A〜E 列）
function widgetQueueKey(values) {
  return JSON.stringify(values.slice(0, WIDGET_QUEUE_INPUT_COLUMNS).map(String));
}

// status と processedAt を書く。行がずれていれば探し直し、なくなっていれば（手で消した・書き換えた）何も書かない
function widgetQueueMark(sheet, o, status, now) {
  let row = o._row;
  if (widgetQueueKey(sheet.getRange(row, 1, 1, WIDGET_QUEUE_INPUT_COLUMNS).getValues()[0]) !== o._key) {
    const moved = widgetQueueRows(sheet).find(x => x._key === o._key);
    if (!moved) {
      Logger.log(`ウィジェットの依頼：${row}行目だった依頼が見つからないので、${status} を書きませんでした。`);
      return;
    }
    row = moved._row;
  }
  receiptWrite(sheet, WIDGET_QUEUE_HEADERS, row, { status: status, processedAt: now.toISOString() });
}

// 処理してから WIDGET_QUEUE_KEEP_MS たった行か（まだ処理していない行・processedAt が読めない行は消さない）
function widgetQueueExpired(o, now) {
  if (widgetQueueText(o.status) === "") return false;
  const at = o.processedAt instanceof Date ? o.processedAt.getTime() : widgetQueueTime(o.processedAt);
  return now.getTime() - at >= WIDGET_QUEUE_KEEP_MS;
}

function widgetQueueText(v) {
  return String(v ?? "").trim();
}

// UTC の ISO 文字列（2026-12-28T11:34:56.000Z）をミリ秒にする。ほかの形は、時差を取り違えないよう NaN にする
function widgetQueueTime(v) {
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(widgetQueueText(v)) ? Date.parse(widgetQueueText(v)) : NaN;
}

// ミリ秒を日本時間の日付（yyyy-MM-dd）にする。読めなければ ""
function widgetQueueDay(ms) {
  return isNaN(ms) ? "" : Utilities.formatDate(new Date(ms), "Asia/Tokyo", "yyyy-MM-dd");
}

// ---- セットアップ ----

// 【一度だけ実行】「ウィジェット操作」シートを作る（もう一度実行しても、データは消えず、行も増えない）
// 実行すると、ウィジェットに完了のボタンが出る。依頼の処理が GAS に反映されてから実行する
function setupWidgetQueue() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const old = ss.getSheetByName(SHEET_WIDGET_QUEUE);
  if (old && old.getLastRow() > 0 && !widgetQueueHeadersOk(old.getDataRange().getValues()[0])) {
    throw new Error(`「${SHEET_WIDGET_QUEUE}」シートがもうありますが、見出しが違います。左から ${WIDGET_QUEUE_HEADERS.join(", ")} に直してください。`);
  }
  const sheet = receiptSheet(ss, SHEET_WIDGET_QUEUE, WIDGET_QUEUE_HEADERS);
  WIDGET_QUEUE_DATE_COLUMNS.forEach(c => {
    sheet.getRange(2, WIDGET_QUEUE_HEADERS.indexOf(c) + 1, sheet.getMaxRows() - 1, 1).setNumberFormat("@");
  });
  Logger.log(old ? `「${SHEET_WIDGET_QUEUE}」シートはもうあります（データはそのままです）。` : `「${SHEET_WIDGET_QUEUE}」シートを作りました。`);
}

// 【デバッグ用】今の依頼をどう扱うかをログに出す（送信も書き込みもしない）
function debugWidgetQueuePreview() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(SHEET_WIDGET_QUEUE);
  if (!sheet) {
    Logger.log(`「${SHEET_WIDGET_QUEUE}」シートがありません。setupWidgetQueue を実行してください。`);
    return;
  }
  const now = new Date();
  const plan = widgetQueuePlan(ss, sheet, now);
  if (!plan.groups.length) Logger.log("まだ処理していない依頼はありません。");
  plan.groups.forEach(g => {
    const age = Math.round((now.getTime() - widgetQueueTime(g.last.requestedAt)) / 1000);
    const earlier = g.rows.slice(0, -1).map(o => o._row);
    Logger.log(`・${g.last._row}行目 ${widgetQueueText(g.last.action) || "（action が空）"}${isNaN(age) ? "" : `（${age}秒前）`}`
      + `${g.item ? `「${normText(g.item.title)}」` : ""} → ${g.status || "今回は触らない"}（${g.reason}）`
      + (earlier.length ? `。前の${earlier.join("・")}行目 → ${g.status ? WIDGET_QUEUE_CANCELED : "今回は触らない"}` : ""));
  });
  Logger.log(`処理してから7日たったので消す行：${plan.expired}件`);
}

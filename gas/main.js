// =========================================================
// Webアプリの入口：画面（GitHub Pages）からのリクエストを振り分ける
//   doPost … データの取得（type が get。action で種類を指定）と書き込み（type と action で種類を指定）
//   doGet  … 合言葉を送らない古い画面からの取得（合言葉を必須にしたら断る）
// 合言葉の確認は auth.js
// 各処理は stock.js / receipt.js / tags.js / reminder.js / calendar.js にある
// =========================================================

// 合言葉を送らない古い画面のための入口。今の画面は取得も doPost に送る（合言葉を URL に残さないため）
// 合言葉が必須のときは、ここからはデータを返さない（古い画面には、この文がエラーとして出る）
function doGet(e) {
  const p = e.parameter;
  if (appKeySettings().required) return textOutput(APP_KEY_MESSAGES.missing);
  const read = readAction(p.action);
  if (!read) return textOutput("GAS is running.");
  if (!READ_ERROR_AS_JSON.includes(p.action)) return jsonOutput(read(p));
  try { return jsonOutput(read(p)); }
  catch (err) { return jsonOutput({ status: "error", message: err.toString() }); }
}

// 取得の種類（action）と処理
const READ_ACTIONS = {
  // 起動時に必要なデータをまとめて返す（リクエストの数を減らし、GAS が同時に動く数を抑える）
  getAll: () => ({
    stock: getStockRows(),
    reminders: getReminders(),
    stockImports: getStockImports(),
    coupons: getCoupons(),
    calendarLabels: getCalendarLabels(),
  }),
  getCalendar: p => getCalendar(p), // 予定（共有カレンダー）：from〜to の予定と祝日
  getStock: () => getStockRows(),
  getReminders: () => getReminders(),
  getReceipts: () => getReceiptSummary(),
  getReceiptDetail: p => getReceiptDetail(p),
  getStockImports: () => getStockImports(),
  getCoupons: () => getCoupons(),
};
// 失敗の理由をそのまま画面に出す取得。ほかの取得の失敗は、画面が再試行する
const READ_ERROR_AS_JSON = ["getCalendar", "getReceiptDetail"];

function readAction(action) {
  return Object.keys(READ_ACTIONS).includes(action) ? READ_ACTIONS[action] : null;
}

// doPost で受けた取得（type が get）。retry が true の失敗は、画面が再試行する
function readFromPost(data) {
  const read = readAction(data.action);
  if (!read) return { status: "error", message: "action が不正です: " + data.action };
  try { return read(data); }
  catch (err) { return { status: "error", message: err.toString(), retry: !READ_ERROR_AS_JSON.includes(data.action) }; }
}

// 画面からのリクエストを受け取るメイン処理。最初に合言葉（data.key）を確かめる
function doPost(e) {
  try {
    const data = JSON.parse(e.postData.contents);
    const settings = appKeySettings();
    const problem = appKeyProblem(data.key, settings);
    if (problem) return jsonOutput(appKeyError(problem));
    delete data.key; // この先の処理に合言葉を渡さない
    if (data.type === "get") return jsonOutput(readFromPost(data));
    // 合言葉の入力欄からの確認。ここまで来れば合っている（keySet が false なら、GAS に合言葉がまだない）
    if (data.type === "checkKey") return jsonOutput({ status: "success", keySet: !!settings.key });
    const ss = SpreadsheetApp.getActiveSpreadsheet();

    if (data.type === "stock") {
      stockAction(ss, data);
    } else if (data.type === "receipt" && data.action === "upload") {
      return jsonOutput(Object.assign({ status: "success" }, uploadReceipt(ss, data)));
    } else if (data.type === "receipt" && data.action === "skip") {
      skipReceipt(ss, data);
    } else if (data.type === "receipt" && data.action === "reread") {
      rereadReceipt(ss, data);
    } else if (data.type === "stockImport") {
      return jsonOutput({ status: "success", message: stockImportAction(ss, data) });
    } else if (data.type === "coupon") {
      couponAction(ss, data);
    } else if (data.type === "reminder") {
      return jsonOutput({ status: "success", item: reminderAction(ss, data) });
    } else if (data.type === "reminderList") {
      return jsonOutput({ status: "success", list: reminderListAction(ss, data) });
    } else if (data.type === "reminderCategory") {
      return jsonOutput({ status: "success", category: reminderCategoryAction(ss, data) });
    } else if (data.type === "calendar") {
      return jsonOutput({ status: "success", event: calendarAction(ss, data) });
    } else if (data.type === "calendarLabel") {
      return jsonOutput({ status: "success", label: calendarLabelAction(ss, data) });
    } else if (data.type === "tag") {
      return jsonOutput({ status: "success", count: manageTags(ss, data) });
    } else {
      return jsonOutput({ status: "error", message: "type が不正です: " + data.type });
    }
    return jsonOutput({ status: "success" });
  } catch (err) {
    return jsonOutput({ status: "error", message: err.toString() });
  }
}

function textOutput(text) {
  return ContentService.createTextOutput(text).setMimeType(ContentService.MimeType.TEXT);
}

function jsonOutput(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

// ---- 共通の小さな関数 ----

// シートの各行を「見出し → 値」のオブジェクトにする（日付は ISO 文字列）。keyColumn が空の行は除く
function sheetToObjects(sheetName, keyColumn) {
  const values = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(sheetName).getDataRange().getValues();
  const headers = values[0];
  return values.slice(1)
    .filter(r => r[headers.indexOf(keyColumn)] !== "")
    .map(r => {
      const obj = {};
      headers.forEach((h, i) => obj[h] = r[i] instanceof Date ? r[i].toISOString() : r[i]);
      return obj;
    });
}

// 同じ値を、いくつかのセルにまとめて書く（cells：[[行, 列], ...]。行・列は1から）
// 1セルずつ setValue すると1回ごとに時間がかかるので、RangeList で1回の書き込みにする
function setSameValue(sheet, cells, value) {
  if (cells.length) sheet.getRangeList(cells.map(([row, col]) => a1Notation(row, col))).setValue(value);
}

// 行・列の番号（1から）を "B12" のような書き方にする
function a1Notation(row, col) {
  let letters = "";
  for (let n = col; n > 0; n = Math.floor((n - 1) / 26)) letters = String.fromCharCode(65 + (n - 1) % 26) + letters;
  return letters + row;
}

// 文字列の正規化（normText）とタグの分解（splitTags）は shared.js（画面と共通）

// タグ文字列を正規化し、「,」（半角・空白なし）でつなぎ直す
function normTags(s) {
  return splitTags(s).join(",");
}

// =========================================================
// 献立：1週間の夕飯（予定タブの「献立の確認」と、週の一覧の「夕飯：〜」）
// ・「献立」シート：1行＝夕飯1回分。候補はアプリの外で動く Claude のタスクが足す（status が空＝確認待ち）
// ・「献立の決まり」シート：1行＝1つの決まり。Claude が推測のときに読む（status が 候補＝確認待ち）
// ここでは表示・確認・日の割り当て・手入力だけを行う（推測はしない。在庫の個数と Googleカレンダーには触らない）
// 画面で消しても行は残し、status を「削除」にする（行を消さないので、Claude が行を足している間も行番号がずれない）
// =========================================================
const SHEET_MEAL = "献立";
const SHEET_MEAL_RULE = "献立の決まり";
const MEAL_HEADERS = ["id", "date", "title", "status", "ingredients", "missing", "receiptIds", "useBy", "confidence", "reason", "source", "note", "createdAt", "updatedAt"];
const MEAL_DATE_COLUMNS = ["date", "useBy"]; // yyyy-MM-dd の文字列で持つ列
const MEAL_RULE_HEADERS = ["id", "kind", "content", "status", "source", "createdAt", "updatedAt"];
const MEAL_PENDING = "";       // 確認待ち
const MEAL_PLANNED = "予定";   // date が空なら、日が決まっていない
const MEAL_WRONG = "違う";
const MEAL_DELETED = "削除";
const MEAL_RULE_CANDIDATE = "候補";
const MEAL_RULE_OFF = "無効";
const MEAL_KEEP_DAYS = 35; // 画面に渡す予定の古さ（date が今日のこの日数前以降）
const MEAL_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i; // 画面が作る行の id
const MEAL_CONFLICT = "ほかの端末で変更されています。最新の内容を確かめてください。";

// ---- 読み取り ----

// 画面に渡すデータ：meals（確認待ち・日が未定の予定・MEAL_KEEP_DAYS 日前以降の予定）、rules（候補の決まり）
// ready：「献立」シートがあるか（なければ、画面は献立を足すボタンを出さない）
function getMeals() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(SHEET_MEAL);
  const from = couponAddDays(Utilities.formatDate(new Date(), "Asia/Tokyo", "yyyy-MM-dd"), -MEAL_KEEP_DAYS);
  return {
    ready: !!sheet,
    meals: receiptRead(sheet).rows.map(mealOut)
      .filter(m => m.status === MEAL_PENDING || (m.status === MEAL_PLANNED && (!m.date || m.date >= from))),
    rules: receiptRead(ss.getSheetByName(SHEET_MEAL_RULE)).rows.map(mealRuleOut).filter(r => r.status === MEAL_RULE_CANDIDATE),
  };
}

// 起動時の読み込み（getAll）用。献立を読めなくても、ほかの画面は開けるようにする（理由は error に入れて画面に出す）
function getMealsSafe() {
  try {
    return getMeals();
  } catch (e) {
    return { ready: false, meals: [], rules: [], error: String(e) };
  }
}

// 画面に渡す形（すべて文字列。日付は yyyy-MM-dd、ingredients・missing は「,」区切りにそろえる）
function mealOut(o) {
  return {
    id: String(o.id), date: normDate(o.date), title: normText(o.title), status: normText(o.status),
    ingredients: normTags(o.ingredients), missing: normTags(o.missing), useBy: normDate(o.useBy),
    confidence: normText(o.confidence), reason: normText(o.reason), source: normText(o.source), note: normText(o.note),
  };
}
function mealRuleOut(o) {
  return { id: String(o.id), kind: normText(o.kind), content: normText(o.content), status: normText(o.status) };
}

// ---- 献立の操作 ----
// data.action
//   edit    … 送られてきた項目（date・title・status・ingredients・missing・useBy・note）だけを書き換える（id で指定）
//             確認・日の割り当て・「違う」・削除・取り消しは、どれもこれで行う
//             was：画面が見ていた値。書き換える項目と status がシートの今の値と違えば、ほかの端末の変更を消さないよう断る
//   add     … 手入力で足す（id は画面が作る。同じ id の行があれば足さずにそれを返すので、送り直しても二重にならない）
//   copy    … from の献立と同じ名前・材料で、日が未定の行を足す（「もう1回分を残す」。id は add と同じ）
//   missing … 足りない具材 name を、listId の買い物リストに入れて missing から外す（「家にある」は edit で外す）
// 戻り値：{ meal: 書き込んだ後の行 }。missing は、item（足した品目。足さなければ null）と existed（すでに入っていたか）も返す
function mealAction(ss, data) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const sheet = ss.getSheetByName(SHEET_MEAL);
    if (!sheet) throw new Error("「献立」シートがありません。GAS の setupMeals を実行してください。");
    const t = receiptRead(sheet);
    const now = new Date();
    if (data.action === "add" || data.action === "copy") return { meal: mealAdd(sheet, t, data, now) };

    const found = t.rows.find(o => String(o.id) === String(data.id));
    if (!found) throw new Error("献立が見つかりませんでした。");
    if (data.action === "missing") return mealResolveMissing(ss, sheet, t, found, data, now);
    if (data.action !== "edit") throw new Error("action が不正です: " + data.action);

    const cur = mealOut(found);
    const values = mealInput(data);
    const keys = Object.keys(values);
    if (!keys.some(k => values[k] !== cur[k])) return { meal: cur }; // もう同じ内容になっている（2人が同じ物を選んだ・送り直した）
    const was = data.was || {};
    if (keys.concat("status").some(k => String(was[k] ?? "") !== cur[k])) throw new Error(MEAL_CONFLICT);
    reminderWrite(sheet, t.headers, found, Object.assign(values, { updatedAt: now }));
    return { meal: mealOut(found) };
  } finally {
    lock.releaseLock();
  }
}

// 画面から届いた項目をそろえる（届いていない項目は入れない）
function mealInput(data) {
  const out = {};
  if (data.title !== undefined) {
    out.title = normText(data.title);
    if (!out.title) throw new Error("献立の名前を入れてください。");
  }
  if (data.status !== undefined) {
    out.status = normText(data.status);
    if ([MEAL_PENDING, MEAL_PLANNED, MEAL_WRONG, MEAL_DELETED].indexOf(out.status) === -1) throw new Error("status が不正です: " + out.status);
  }
  if (data.date !== undefined) out.date = couponDateInput(data.date, "夕飯");
  if (data.useBy !== undefined) out.useBy = couponDateInput(data.useBy, "材料の期限");
  if (data.ingredients !== undefined) out.ingredients = normTags(data.ingredients);
  if (data.missing !== undefined) out.missing = normTags(data.missing);
  if (data.note !== undefined) out.note = normText(data.note);
  return out;
}

// 1行足す（ロックは呼び出し側で取る）。Claude のタスクも同じシートに足すので、行番号を決めずに appendRow で末尾に足す
function mealAdd(sheet, t, data, now) {
  if (!MEAL_ID.test(String(data.id))) throw new Error("id が不正です。");
  const same = t.rows.find(o => String(o.id) === String(data.id));
  if (same) return mealOut(same);
  const row = { id: String(data.id), status: MEAL_PLANNED, source: "手入力", createdAt: now, updatedAt: now };
  if (data.action === "copy") {
    const from = t.rows.find(o => String(o.id) === String(data.from));
    if (!from) throw new Error("献立が見つかりませんでした。");
    const src = mealOut(from);
    Object.assign(row, { title: src.title, ingredients: src.ingredients, useBy: src.useBy, receiptIds: normTags(from.receiptIds) });
  } else {
    Object.assign(row, mealInput({ title: data.title ?? "", date: data.date }));
  }
  receiptAppend(sheet, row);
  return mealOut(row);
}

// 足りない具材を1つ買い物リストに入れる（ロックは呼び出し側で取る）
// 買い物リストに足してから missing を外す（途中で失敗しても、送り直せば「すでに入っています」になり、二重にも、消えたままにもならない）
function mealResolveMissing(ss, sheet, t, found, data, now) {
  const meal = mealOut(found);
  const name = normText(data.name);
  const names = splitTags(meal.missing);
  if (names.indexOf(name) === -1) throw new Error(`「${name}」はもう選ばれています。`);
  const out = mealAddToList(ss, meal, name, data.listId, now);
  reminderWrite(sheet, t.headers, found, { missing: names.filter(n => n !== name).join(","), updatedAt: now });
  return Object.assign(out, { meal: mealOut(found) });
}

// 買い物リストに1件足す。同じリストに同じ名前のまだの品目があれば足さない
// memo：1行目「献立：（献立名） 12/30」、店が2つ以上あるリストなら2行目「店：〜/〜」
function mealAddToList(ss, meal, name, listId, now) {
  const list = reminderActiveLists(ss).find(l => String(l.id) === String(listId) && String(l.kind) === "買い物");
  if (!list) throw new Error("買い物リストが見つかりません。読み込み直してください。");
  const sheet = ss.getSheetByName(SHEET_REMINDER);
  if (!sheet) throw new Error("「リマインダー」シートがありません。GAS の setupReminders を実行してください。");
  const existed = receiptRead(sheet).rows.some(o =>
    String(o.listId) === String(list.id) && normText(o.title) === name && reminderIsOpen(o, now));
  if (existed) return { item: null, existed: true };
  const day = meal.date ? ` ${Number(meal.date.slice(5, 7))}/${Number(meal.date.slice(8, 10))}` : "";
  const stores = storeNames(list.store);
  const memo = `献立：${meal.title}${day}` + (stores.length > 1 ? `\n店：${stores.join("/")}` : "");
  return { item: reminderAddRow(ss, sheet, { listId: list.id, title: name }, now, memo), existed: false };
}

// ---- 決まりの操作 ----
// data：{ id, status, was }。候補を、有効（status を空にする）か無効にする。取り消しは候補に戻す
function mealRuleAction(ss, data) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    if (data.action !== "edit") throw new Error("action が不正です: " + data.action);
    const sheet = ss.getSheetByName(SHEET_MEAL_RULE);
    const t = receiptRead(sheet);
    const found = t.rows.find(o => String(o.id) === String(data.id));
    if (!found) throw new Error("献立の決まりが見つかりませんでした。");
    const status = normText(data.status);
    if (["", MEAL_RULE_CANDIDATE, MEAL_RULE_OFF].indexOf(status) === -1) throw new Error("status が不正です: " + status);
    const cur = normText(found.status);
    if (cur === status) return mealRuleOut(found);
    if (cur !== normText(data.was)) throw new Error(MEAL_CONFLICT);
    reminderWrite(sheet, t.headers, found, { status: status, updatedAt: new Date() });
    return mealRuleOut(found);
  } finally {
    lock.releaseLock();
  }
}

// ---- セットアップ ----

// 【一度だけ実行】「献立」「献立の決まり」シートを作る（もう一度実行しても、データは消えず、行も増えない）
function setupMeals() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const before = [SHEET_MEAL, SHEET_MEAL_RULE].filter(name => ss.getSheetByName(name));
  receiptSheet(ss, SHEET_MEAL, MEAL_HEADERS, MEAL_DATE_COLUMNS);
  receiptSheet(ss, SHEET_MEAL_RULE, MEAL_RULE_HEADERS);
  Logger.log(before.length ? `もうあるシート：${before.join("・")}（データはそのままです）` : "「献立」「献立の決まり」シートを作りました。");
  debugMealPreview();
}

// 【デバッグ用】今の献立の状態をログに出す（シートは書き換えない）
function debugMealPreview() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(SHEET_MEAL);
  if (!sheet) {
    Logger.log("「献立」シートがありません。setupMeals を実行してください。");
    return;
  }
  const t = receiptRead(sheet);
  const lacking = MEAL_HEADERS.filter(h => t.headers.indexOf(h) === -1);
  if (lacking.length) Logger.log(`足りない列：${lacking.join("・")}（setupMeals で足せます）`);
  const noId = Math.max(0, sheet.getLastRow() - 1) - t.rows.length;
  if (noId) Logger.log(`id が空の行が${noId}件あります（画面には出ません）。`);
  const dated = t.rows.filter(o => MEAL_DATE_COLUMNS.some(c => o[c] !== undefined && o[c] !== "" && o[c] !== normDate(o[c])));
  if (dated.length) Logger.log(`date か useBy が yyyy-MM-dd の文字列でない行：${dated.map(o => o._row).join("・")}行目`);

  const all = t.rows.map(mealOut);
  const count = status => all.filter(m => m.status === status).length;
  Logger.log(`献立：全${all.length}件（確認待ち${count(MEAL_PENDING)}・予定${count(MEAL_PLANNED)}・違う${count(MEAL_WRONG)}・削除${count(MEAL_DELETED)}）`);
  const shown = getMeals();
  const line = m => `・${m.date || "日が未定"} ${m.title}` + [
    m.useBy ? `期限 ${m.useBy}${m.date > m.useBy ? "（過ぎる日です）" : ""}` : "", m.ingredients ? `材料 ${m.ingredients}` : "",
    m.missing ? `足りないかも ${m.missing}` : "", m.confidence ? `確度 ${m.confidence}` : "",
  ].filter(Boolean).map(s => `／${s}`).join("");
  const section = (head, rows) => Logger.log(`【${head}】${rows.length}件\n${rows.join("\n")}`);
  section("画面に出す確認待ち", shown.meals.filter(m => m.status === MEAL_PENDING).map(line));
  section("画面に出す予定", shown.meals.filter(m => m.status === MEAL_PLANNED).sort((a, b) => a.date.localeCompare(b.date)).map(line));
  section("候補の決まり", shown.rules.map(r => `・${r.kind ? r.kind + "：" : ""}${r.content}`));
}

// =========================================================
// カードの予算の通知（三井住友カード（NL）の使いすぎを防ぐ）
//
// 流れ
//   1. 読み取り用 Gmail で動く別の GAS（gas-card-mail/）が、カードの「ご利用のお知らせ」メールを読んで
//      「カード利用」シートに1件1行で追記する（notifiedAt は空）
//   2. cardBudgetTick（5分ごと）が、
//      a. その日になった「カード固定払い」を「カード利用」に source=固定払い で足す（通知はしない）
//      b. notifiedAt が空の行（メール・手入力）を見つけ、利用した月ごとに Discord に embed を1枚送り、notifiedAt を書く
// 予算は「利用日の月（1日〜末日）」で数える（支払いは月末締め・翌月26日払い）
// 送り先はスクリプトプロパティ DISCORD_WEBHOOK_URL_CARD。なければ DISCORD_WEBHOOK_URL
// =========================================================
const CARD_SHEET_USAGE = "カード利用";
const CARD_SHEET_BUDGET = "カード予算";
const CARD_SHEET_FIXED = "カード固定払い";
const CARD_USAGE_HEADERS = ["id", "usedAt", "month", "store", "amount", "source", "messageId", "note", "createdAt", "notifiedAt"];
const CARD_BUDGET_HEADERS = ["month", "budget", "note", "updatedAt"];
const CARD_FIXED_HEADERS = ["name", "amount", "day", "interval", "startMonth", "active", "note"];
const CARD_CHANNEL = "CARD"; // DISCORD_WEBHOOK_URL_CARD
const CARD_FIXED_FROM_KEY = "CARD_FIXED_FROM"; // この日（yyyy-MM-dd）より前の固定払いは、足さず見込みにも入れない
const CARD_SOURCE_FIXED = "固定払い";
const CARD_LIST_MAX = 15; // 1通の embed に並べる利用の数（多いときは「ほか n件」）
const CARD_COLOR_GREEN = 0x57a773;
const CARD_COLOR_YELLOW = 0xe2bc7a;
const CARD_COLOR_RED = 0xd9534f;
const CARD_COLOR_GRAY = 0x8a8f98;

// 最初に入れておく予算と固定払い（setupCardBudget で、同じ month・name の行がなければ足す）
const CARD_DEFAULT_BUDGETS = [{ month: "2026-12", budget: 140000, note: "" }];
const CARD_DEFAULT_FIXED = [
  { name: "ガス（エネライフ）", amount: 8000, day: 25, interval: "毎月", startMonth: "2026-12" },
  { name: "Claude Pro（Apple）", amount: 3000, day: 27, interval: "毎月", startMonth: "2026-12" },
  { name: "iCloud+（Apple）", amount: 540, day: 29, interval: "毎月", startMonth: "2026-12" },
  { name: "YouTube Premium", amount: 2280, day: 1, interval: "毎月", startMonth: "2026-12" },
  { name: "電気（ミツウロコ）", amount: 6000, day: 5, interval: "毎月", startMonth: "2026-12" },
  { name: "水道（千葉県営水道）", amount: 2300, day: 15, interval: "2ヶ月ごと", startMonth: "2027-01" },
  { name: "Amazonプライム年払い", amount: 5900, day: 12, interval: "1回だけ", startMonth: "2026-12" },
];

// ---- 【トリガーで5分ごとに実行】固定払いの追加と、新しい利用の通知 ----
function cardBudgetTick() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) {
    Logger.log("ほかの処理が実行中のため、今回は何もしませんでした。");
    return;
  }
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    if (!ss.getSheetByName(CARD_SHEET_USAGE)) {
      Logger.log("「カード利用」シートがありません。setupCardBudget を実行してください。");
      return;
    }
    const now = new Date();
    addDueCardFixedPayments(ss, now);
    notifyNewCardUsages(ss, now);
  } finally {
    lock.releaseLock();
  }
}

// ---- 固定払い ----

// その日になった（今日を含む）固定払いを「カード利用」に足す。同じ month・同じ name（store）の行があれば足さない
// 固定払いの行は予算の「残り」を変えない（見込みから実際の利用に移るだけ）ので通知しない（notifiedAt を入れておく）
function addDueCardFixedPayments(ss, now) {
  const today = cardYmd(now);
  const month = today.slice(0, 7);
  const sheet = ss.getSheetByName(CARD_SHEET_USAGE);
  const usages = readCardUsages(ss);
  const stamp = Utilities.formatDate(now, "Asia/Tokyo", "yyyy/MM/dd HH:mm:ss");
  let added = 0;
  cardFixedOccurrences(ss, month).forEach(o => {
    if (o.date > today) return; // まだその日が来ていない（見込み）
    if (usages.some(u => u.month === month && normText(u.store) === o.name)) return;
    receiptAppend(sheet, {
      id: Utilities.getUuid(), usedAt: o.date.replace(/-/g, "/") + " 00:00", month: month, store: o.name,
      amount: o.amount, source: CARD_SOURCE_FIXED, messageId: "", note: "カード固定払いから自動で追加",
      createdAt: stamp, notifiedAt: stamp,
    });
    usages.push({ month: month, store: o.name });
    added++;
  });
  if (added) Logger.log(`固定払いを${added}行「カード利用」に足しました。`);
}

// その月の固定払いの回（[{name, amount, date:"yyyy-MM-dd"}]）。active でないもの・CARD_FIXED_FROM より前の日は除く
//   day：毎月の日（-1 は末日。その月にない日（31日など）は末日）
//   interval：毎月（startMonth 以降。startMonth が空なら毎月）／2ヶ月ごと（startMonth から2か月おき）／1回だけ（startMonth の月だけ）
function cardFixedOccurrences(ss, month) {
  const sheet = ss.getSheetByName(CARD_SHEET_FIXED);
  if (!sheet) return [];
  const from = String(PropertiesService.getScriptProperties().getProperty(CARD_FIXED_FROM_KEY) || "");
  const [y, m] = month.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const result = [];
  cardReadRows(sheet).forEach(o => {
    const name = normText(o.name);
    const amount = cardAmount(o.amount);
    if (!name || !amount || !cardActive(o.active)) return;
    const start = cardMonth(o.startMonth);
    const interval = normText(o.interval) || "毎月";
    if (interval === "1回だけ") {
      if (start !== month) return;
    } else if (interval === "2ヶ月ごと" || interval === "2か月ごと") {
      if (!start || month < start || cardMonthDiff(start, month) % 2 !== 0) return;
    } else if (interval === "毎月") {
      if (start && month < start) return;
    } else {
      Logger.log(`カード固定払い「${name}」の interval「${interval}」が読めないので飛ばしました。`);
      return;
    }
    const dayNum = Number(o.day);
    const day = dayNum === -1 || dayNum > last ? last : dayNum;
    if (!(day >= 1)) return;
    const date = `${month}-${String(day).padStart(2, "0")}`;
    if (from && date < from) return;
    result.push({ name: name, amount: amount, date: date });
  });
  return result;
}

// ---- 通知 ----

// notifiedAt が空の行を、利用した月ごとに1通の embed で送る。送れた月の行だけ notifiedAt を書く
// 送れなかったときはエラーにして、次の5分ごとの処理でもう一度送る
function notifyNewCardUsages(ss, now) {
  const sheet = ss.getSheetByName(CARD_SHEET_USAGE);
  const headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].map(String);
  const usages = cardReadRows(sheet).map(cardUsageFromRow);
  // 利用日時も month も読めない行は、どの月にも数えられないので送らない（ログに出す）
  usages.filter(u => !u.notified && !u.month).forEach(u => Logger.log(`「カード利用」${u._row}行目は month・usedAt が読めないため通知しません。`));
  const pending = usages.filter(u => !u.notified && u.month);
  if (!pending.length) return;
  const months = [...new Set(pending.map(u => u.month))].sort();
  const stamp = Utilities.formatDate(now, "Asia/Tokyo", "yyyy/MM/dd HH:mm:ss");
  months.forEach((month, i) => {
    const items = pending.filter(u => u.month === month);
    const payload = buildCardNotifyPayload(items, cardBudgetSummary(ss, month, now, usages));
    if (i) Utilities.sleep(1000);
    sendDiscordPayload(payload, CARD_CHANNEL);
    receiptWriteColumn(sheet, headers, items.map(u => u._row), "notifiedAt", stamp);
  });
}

// その月の集計
//   total：利用合計（取消・返金のマイナスも足す）／budget：予算（未設定なら null）
//   fixedLeft：これから出ていく固定払いの見込み（明日以降の分。今月のときだけ）
//   free：自由に使える残り（予算 − 合計 − 見込み）／daysLeft：残り日数（今日を含む。過ぎた月は 0）
//   perDay：1日あたりの目安（free ÷ daysLeft。残りがないときは 0）
function cardBudgetSummary(ss, month, now, usages) {
  const today = cardYmd(now);
  const thisMonth = today.slice(0, 7);
  const total = usages.filter(u => u.month === month).reduce((s, u) => s + u.amount, 0);
  const budget = cardBudgetFor(ss, month);
  // 見込みは、まだその日が来ていない回のうち、同じ月・同じ名前の行がまだ「カード利用」にないもの
  const fixed = month >= thisMonth
    ? cardFixedOccurrences(ss, month).filter(o => o.date > today && !usages.some(u => u.month === month && u.store === o.name))
    : [];
  const fixedLeft = fixed.reduce((s, o) => s + o.amount, 0);
  const [y, m] = month.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const daysLeft = month === thisMonth ? last - Number(today.slice(8, 10)) + 1 : month > thisMonth ? last : 0;
  const free = budget === null ? null : budget - total - fixedLeft;
  const perDay = free !== null && daysLeft > 0 && free > 0 ? Math.floor(free / daysLeft) : 0;
  return { month: month, total: total, budget: budget, fixed: fixed, fixedLeft: fixedLeft, free: free, daysLeft: daysLeft, perDay: perDay, isPast: month < thisMonth };
}

// 「カード予算」のその月の予算（数値でなければ未設定として null）
function cardBudgetFor(ss, month) {
  const sheet = ss.getSheetByName(CARD_SHEET_BUDGET);
  if (!sheet) return null;
  const row = cardReadRows(sheet).filter(o => cardMonth(o.month) === month).pop();
  const v = row ? Number(String(row.budget).replace(/[,円¥\s]/g, "")) : NaN;
  return row && String(row.budget).trim() !== "" && isFinite(v) ? Math.round(v) : null;
}

// embed 1枚の通知を作る
// items：今回知らせる利用（同じ月）。summary：cardBudgetSummary の結果
function buildCardNotifyPayload(items, s) {
  const yen = n => `${n < 0 ? "−" : ""}${Math.abs(Math.round(n)).toLocaleString("ja-JP")}円`;
  const [, mm] = s.month.split("-").map(Number);
  const over = s.free !== null && s.free < 0;
  const unread = u => u.amount === 0 && !u.store;
  const line = u => unread(u)
    ? `・${u.usedAt.slice(5)} 読み取れなかったメール（Gmail で確認）`
    : `・${u.usedAt.slice(5)} ${cardEscape(u.store)} ${yen(u.amount)}${u.source === "メール" ? "" : `（${cardEscape(u.source)}）`}`;
  let title;
  if (items.length === 1) {
    const u = items[0];
    title = unread(u) ? "カード利用（読み取れなかったメール）" : `${cardEscape(u.store)}　${yen(u.amount)}`;
  } else {
    title = `カード利用 ${items.length}件　${yen(items.reduce((t, u) => t + u.amount, 0))}`;
  }
  if (over) title = `【予算オーバー】${title}`;

  const desc = [];
  if (items.length > 1 || unread(items[0])) {
    items.slice(0, CARD_LIST_MAX).forEach(u => desc.push(line(u)));
    if (items.length > CARD_LIST_MAX) desc.push(`ほか ${items.length - CARD_LIST_MAX}件`);
  } else {
    desc.push(`${items[0].usedAt}${items[0].source === "メール" ? "" : `（${cardEscape(items[0].source)}）`}`);
  }
  if (s.isPast) desc.push(`※ ${mm}月の利用（${mm}月の予算で数えます）`);
  if (s.budget === null) desc.push(`※ ${mm}月の予算が未設定です（「カード予算」シートに入れてください）`);

  const fields = [{ name: `${mm}月の利用合計${s.budget === null ? "" : " ／ 予算"}`, value: s.budget === null ? yen(s.total) : `${yen(s.total)} ／ ${yen(s.budget)}`, inline: false }];
  if (s.budget !== null) {
    if (!s.isPast) {
      const names = s.fixed.map(o => `${cardEscape(o.name)} ${Number(o.date.slice(8))}日`).join("、");
      fields.push({ name: "これから出ていく固定払い", value: s.fixed.length ? `${yen(s.fixedLeft)}（${names}）`.slice(0, 1000) : "なし", inline: false });
    }
    fields.push({ name: "自由に使える残り", value: `**${yen(s.free)}**`, inline: true });
    if (s.daysLeft > 0) fields.push({ name: `1日あたりの目安（残り${s.daysLeft}日）`, value: `**${yen(s.perDay)}**`, inline: true });
  }

  let color = CARD_COLOR_GRAY;
  if (s.budget !== null && s.budget > 0) {
    const ratio = s.free / s.budget;
    color = ratio >= 0.3 ? CARD_COLOR_GREEN : ratio >= 0.1 ? CARD_COLOR_YELLOW : CARD_COLOR_RED;
  } else if (over) {
    color = CARD_COLOR_RED;
  }
  return {
    embeds: [{ title: title.slice(0, 256), description: desc.join("\n").slice(0, 4000), color: color, fields: fields }],
    allowed_mentions: { parse: [] }, // 店名などに @everyone が入っていても鳴らさない
  };
}

// ---- シートの読み取り ----

// 「カード利用」の行を集計に使う形にする
function cardUsageFromRow(o) {
  const usedAt = o.usedAt instanceof Date ? Utilities.formatDate(o.usedAt, "Asia/Tokyo", "yyyy/MM/dd HH:mm") : normText(o.usedAt);
  const month = cardMonth(o.month) || cardMonth(usedAt.slice(0, 7));
  return {
    _row: o._row, usedAt: usedAt, month: month, store: normText(o.store), amount: cardAmount(o.amount),
    source: normText(o.source), notified: String(o.notifiedAt ?? "").trim() !== "",
  };
}

function readCardUsages(ss) {
  return cardReadRows(ss.getSheetByName(CARD_SHEET_USAGE)).map(cardUsageFromRow);
}

// 見出し → 値のオブジェクトの配列（すべて空の行は除く。手入力で id が空の行も読む）
function cardReadRows(sheet) {
  if (!sheet || sheet.getLastRow() < 2) return [];
  const values = sheet.getDataRange().getValues();
  const headers = values[0].map(String);
  return values.slice(1)
    .filter(r => r.some(v => String(v).trim() !== ""))
    .map((r, i) => {
      const o = { _row: i + 2 };
      headers.forEach((h, j) => { if (h) o[h] = r[j]; });
      return o;
    });
}

// 月を "yyyy-MM" にそろえる（日付の値、「2026/12」「2026-1」なども読む）。読めなければ ""
function cardMonth(v) {
  if (v instanceof Date) return Utilities.formatDate(v, "Asia/Tokyo", "yyyy-MM");
  const m = normText(v).match(/^(\d{4})[-\/年](\d{1,2})/);
  return m ? `${m[1]}-${m[2].padStart(2, "0")}` : "";
}

// 金額を整数の円にする（「1,234」「1234円」も読む。読めなければ 0）
function cardAmount(v) {
  const n = Number(String(v ?? "").replace(/[,円¥\s]/g, ""));
  return isFinite(n) ? Math.round(n) : 0;
}

// active 列：FALSE・0・いいえ・× だけ止める（空やチェックありは有効）
function cardActive(v) {
  if (v === false) return false;
  return !/^(false|0|no|いいえ|×|x)$/i.test(normText(v));
}

function cardMonthDiff(a, b) {
  const [ay, am] = a.split("-").map(Number);
  const [by, bm] = b.split("-").map(Number);
  return (by - ay) * 12 + (bm - am);
}

function cardYmd(d) {
  return Utilities.formatDate(d, "Asia/Tokyo", "yyyy-MM-dd");
}

// Discord の書式（太字・斜体など）として読まれないよう、記号の前に \ を付ける
function cardEscape(s) {
  return String(s ?? "").replace(/([\\*_`~|])/g, "\\$1");
}

// ---- 【一度だけ実行】シート・最初の値・トリガーの用意（何度実行しても重複しない） ----
// 1. 「カード利用」「カード予算」「カード固定払い」シートを作る（月・日時の列は文字列の書式にする）
// 2. CARD_DEFAULT_BUDGETS・CARD_DEFAULT_FIXED のうち、同じ month・name の行がないものを足す
// 3. スクリプトプロパティ CARD_FIXED_FROM が空なら今日にする（これより前の固定払いは、手入力の調整に入っている前提で足さない）
// 4. cardBudgetTick を5分ごとに実行するトリガーを作る
function setupCardBudget() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  receiptSheet(ss, CARD_SHEET_USAGE, CARD_USAGE_HEADERS, ["id", "usedAt", "month", "messageId", "createdAt", "notifiedAt"]);
  const budgetSheet = receiptSheet(ss, CARD_SHEET_BUDGET, CARD_BUDGET_HEADERS, ["month"]);
  const fixedSheet = receiptSheet(ss, CARD_SHEET_FIXED, CARD_FIXED_HEADERS, ["startMonth"]);
  const now = new Date();
  const stamp = Utilities.formatDate(now, "Asia/Tokyo", "yyyy/MM/dd HH:mm:ss");

  const budgets = cardReadRows(budgetSheet);
  let addedBudget = 0;
  CARD_DEFAULT_BUDGETS.forEach(b => {
    if (budgets.some(o => cardMonth(o.month) === b.month)) return;
    receiptAppend(budgetSheet, Object.assign({ updatedAt: stamp }, b));
    addedBudget++;
  });
  const fixed = cardReadRows(fixedSheet);
  let addedFixed = 0;
  CARD_DEFAULT_FIXED.forEach(f => {
    if (fixed.some(o => normText(o.name) === normText(f.name))) return;
    receiptAppend(fixedSheet, Object.assign({ active: true, note: "" }, f));
    addedFixed++;
  });
  if (addedFixed) {
    // active 列をチェックボックスにする（TRUE の行はチェックの入った状態になる）
    const headers = fixedSheet.getRange(1, 1, 1, fixedSheet.getLastColumn()).getValues()[0].map(String);
    fixedSheet.getRange(2, headers.indexOf("active") + 1, fixedSheet.getLastRow() - 1, 1).insertCheckboxes();
  }

  const props = PropertiesService.getScriptProperties();
  if (!props.getProperty(CARD_FIXED_FROM_KEY)) props.setProperty(CARD_FIXED_FROM_KEY, cardYmd(now));

  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === "cardBudgetTick")
    .forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger("cardBudgetTick").timeBased().everyMinutes(5).create();
  Logger.log(`予算を${addedBudget}行、固定払いを${addedFixed}行足しました。CARD_FIXED_FROM=${props.getProperty(CARD_FIXED_FROM_KEY)}。cardBudgetTick を5分ごとに実行するトリガーを作成しました。`);
}

// ---- 【デバッグ用】通知の中身をログに出す（送信もシートへの書き込みもしない） ----
// 通知していない行があればその内容で、なければ今月の最後の行（なければ見本の利用）で作る
// 固定払いで今日までに足す予定の行も、ログに出すだけ
function debugCardBudgetPreview() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const now = new Date();
  const month = cardYmd(now).slice(0, 7);
  const usages = ss.getSheetByName(CARD_SHEET_USAGE) ? readCardUsages(ss) : [];
  const today = cardYmd(now);
  cardFixedOccurrences(ss, month).forEach(o => {
    const done = usages.some(u => u.month === month && u.store === o.name);
    Logger.log(`固定払い ${o.date} ${o.name} ${o.amount}円：${o.date > today ? "見込み" : done ? "足し済み" : "次の実行で足す"}`);
  });
  let pending = usages.filter(u => !u.notified && u.month);
  if (!pending.length) {
    const last = usages.filter(u => u.month === month).pop();
    pending = [last || { usedAt: Utilities.formatDate(now, "Asia/Tokyo", "yyyy/MM/dd HH:mm"), month: month, store: "（見本）コンビニ", amount: 500, source: "メール" }];
  }
  const months = [...new Set(pending.map(u => u.month))].sort();
  months.forEach(m => {
    const s = cardBudgetSummary(ss, m, now, usages);
    Logger.log(JSON.stringify(buildCardNotifyPayload(pending.filter(u => u.month === m), s), null, 2));
  });
}

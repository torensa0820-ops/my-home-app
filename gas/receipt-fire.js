// =========================================================
// 写真の即時読み取り：撮った数分後に、写真を読む Claude のタスク（アプリの外）を起動する
//
// 流れ
//   1. uploadReceipt・rereadReceipt が成功すると、requestReceiptFire が「きっかけ」の時刻を残す（ここでは起動しない）
//   2. 5分ごとの receiptFireTick が未読の行を選んで status を「読取中」にし、起動用 URL に POST する
//   3. 写真を読んでシートに書き、status を read にするのはタスクの仕事。GAS は「読取中」がなくなるのを待つだけ
//   4. 30分たっても「読取中」のままなら元の status に戻し、夜 2:51 の読み取りに任せる
//
// 設定（スクリプトプロパティ。値はコード・README・ログに書かない）
//   RECEIPT_FIRE_URL・RECEIPT_FIRE_TOKEN … 起動用 URL とトークン。どちらかが空なら何もしない（夜の読み取りだけ）
//   RECEIPT_FIRE_ENABLED … "off" なら新しく起動しない（起動中の1回分の後始末だけ行う）
// 動きの記録（スクリプトプロパティ。GAS が書く）
//   RECEIPT_FIRE_REQUESTED_AT … 最後のきっかけの時刻（ミリ秒）
//   RECEIPT_FIRE_STATE … 起動中の1回分 {batch, firedAt, items:[{id, prev（元の status）}]}
//   RECEIPT_FIRE_COUNT … 今日の起動の回数 {date, count}
//   RECEIPT_FIRE_RETRY_AT … この時刻（ミリ秒）まで起動しない
//   RECEIPT_FIRE_TRIED … 30分で終わらず戻した行 {id: 戻した日}。もう一度は起動しない
//   RECEIPT_FIRE_NOTIFIED_ON … 起動できなかったことを Discord に知らせた日
// =========================================================
const RECEIPT_FIRE_DAILY_MAX = 10;                 // 1日に起動する回数の上限（日本時間の日付で数える。失敗した回も数える）
const RECEIPT_FIRE_BATCH = 5;                      // 1回に読む件数の上限
const RECEIPT_FIRE_WAIT_MS = 2 * 60 * 1000;        // 最後のきっかけからこれだけ待つ（「続きを撮る」の途中で読まないため）
const RECEIPT_FIRE_TIMEOUT_MS = 30 * 60 * 1000;    // 起動からこれだけたっても「読取中」なら元に戻す
const RECEIPT_FIRE_NEW_MS = 3 * 86400000;          // 未読の行は、撮ってからこの間のものだけ読む（再読は日付を問わない）
const RECEIPT_FIRE_QUIET = [2 * 60 + 40, 3 * 60 + 30]; // 起動しない時間帯（日本時間の 0:00 からの分）。夜の読み取りと重ねない
const RECEIPT_FIRE_TRIED_DAYS = 3;                 // TRIED を残す日数
const RECEIPT_FIRE_TRIED_MAX = 120;                // TRIED に残す件数（スクリプトプロパティの1件 9KB を超えないように）

// ---- 判断だけをする関数（シート・プロパティ・通信に触らない。now はミリ秒）----

// 日本時間の {date: "yyyy-MM-dd", minutes: 0:00 からの分}
function receiptFireJst(now) {
  const d = new Date(now + 9 * 3600000);
  return { date: d.toISOString().slice(0, 10), minutes: d.getUTCHours() * 60 + d.getUTCMinutes() };
}

// プロパティの文字列（{名前: 値}）を、判断に使う形にする
function receiptFireParse(all) {
  const json = key => { try { return JSON.parse(all[key] || "null"); } catch (e) { return null; } };
  const state = json("RECEIPT_FIRE_STATE");
  return {
    configured: !!(String(all.RECEIPT_FIRE_URL || "").trim() && String(all.RECEIPT_FIRE_TOKEN || "").trim()),
    enabled: String(all.RECEIPT_FIRE_ENABLED || "").trim().toLowerCase() !== "off",
    requestedAt: all.RECEIPT_FIRE_REQUESTED_AT || "",
    hasState: !!all.RECEIPT_FIRE_STATE,
    state: state && Array.isArray(state.items) ? state : { batch: "", firedAt: 0, items: [] },
    count: json("RECEIPT_FIRE_COUNT") || {},
    retryAt: Number(all.RECEIPT_FIRE_RETRY_AT) || 0,
    tried: json("RECEIPT_FIRE_TRIED") || {},
    notifiedOn: all.RECEIPT_FIRE_NOTIFIED_ON || "",
  };
}

// 新しく起動しない理由（起動してよければ空）。p は receiptFireParse の返り値
function receiptFireBlock(p, now) {
  const jst = receiptFireJst(now);
  if (!p.configured) return "起動用 URL かトークンが入っていない";
  if (!p.enabled) return "RECEIPT_FIRE_ENABLED が off";
  if (!p.requestedAt) return "新しいきっかけがない";
  if (now - Number(p.requestedAt) < RECEIPT_FIRE_WAIT_MS) return "最後の撮影から2分たっていない";
  if (jst.minutes >= RECEIPT_FIRE_QUIET[0] && jst.minutes <= RECEIPT_FIRE_QUIET[1]) return "夜の読み取りの時間帯";
  if (p.count.date === jst.date && Number(p.count.count) >= RECEIPT_FIRE_DAILY_MAX) return `今日はもう ${RECEIPT_FIRE_DAILY_MAX}回起動した`;
  if (now < p.retryAt) return "前の起動に失敗したので、時間をあけている";
  return "";
}

// 起動中の1回分の様子。left：まだ「読取中」の {row, id, prev}
// action：done（終わった）/ wait（待つ）/ expire（30分たったので戻す）
function receiptFireProgress(state, rows, now) {
  const prev = {};
  state.items.forEach(x => { prev[String(x.id)] = String(x.prev ?? ""); });
  const left = rows
    .filter(o => String(o.id) in prev && String(o.status ?? "") === RECEIPT_READING)
    .map(o => ({ row: o._row, id: String(o.id), prev: prev[String(o.id)] }));
  const action = !left.length ? "done" : now - Number(state.firedAt) >= RECEIPT_FIRE_TIMEOUT_MS ? "expire" : "wait";
  return { action: action, left: left };
}

// 読む行を古い順に選ぶ。items：今回読む {row, id, prev}（最大 RECEIPT_FIRE_BATCH 件）、total：対象の全件数
function receiptFirePick(rows, tried, now) {
  const time = o => receiptTime(o.uploadedAt) || 0;
  const all = rows.filter(o => {
    if (String(o.id) in tried) return false;
    const status = String(o.status ?? "");
    return status === RECEIPT_REREAD || (status === "" && now - time(o) <= RECEIPT_FIRE_NEW_MS);
  }).sort((a, b) => time(a) - time(b) || a._row - b._row);
  return {
    items: all.slice(0, RECEIPT_FIRE_BATCH).map(o => ({ row: o._row, id: String(o.id), prev: String(o.status ?? "") })),
    total: all.length,
  };
}

// TRIED に ids を足し、RECEIPT_FIRE_TRIED_DAYS 日より前のものを消す
function receiptFireTriedAdd(tried, ids, now) {
  const since = receiptFireJst(now - RECEIPT_FIRE_TRIED_DAYS * 86400000).date;
  const next = Object.assign({}, tried);
  ids.forEach(id => { next[id] = receiptFireJst(now).date; });
  const keep = Object.keys(next).filter(id => String(next[id]) >= since)
    .sort((a, b) => String(next[b]).localeCompare(String(next[a]))).slice(0, RECEIPT_FIRE_TRIED_MAX);
  const out = {};
  keep.forEach(id => { out[id] = next[id]; });
  return out;
}

// 起動用 URL に送る本文。店名・内容・写真の URL は入れない
function receiptFireBody(batch, items) {
  return JSON.stringify({
    text: JSON.stringify({ batch: batch, receipts: items.map(x => ({ id: x.id, mode: x.prev === RECEIPT_REREAD ? "再読" : "新規" })) }),
  });
}

// 返事の番号による処理。restore：起動していないので status を戻す、retryAt：次に起動してよい時刻、notify：Discord に知らせる
// 200 と、起動できたか分からないもの（500 など。通信エラーは code = 0）は何もしない。30分の戻す処理に任せ、送り直さない
function receiptFireResult(code, retryAfter, now) {
  if ([400, 401, 403, 404, 429, 503].indexOf(code) === -1) return { restore: false, retryAt: 0, notify: false };
  const sec = Number(retryAfter);
  const wait = code === 429 ? (sec > 0 ? sec * 1000 : 3600000) : code === 503 ? 600000 : 6 * 3600000;
  return { restore: true, retryAt: now + wait, notify: code !== 429 && code !== 503 };
}

// ログに出す文から、URL・トークンを伏せる。値そのもののほか、一部だけ・別の値でもそれらしい文字は伏せる
function receiptFireMask(text, secrets) {
  let s = String(text ?? "");
  secrets.map(x => String(x || "").trim()).filter(Boolean).forEach(x => { s = s.split(x).join("（伏せました）"); });
  return s
    .replace(/https?:[^\s"'<>]+/gi, "（URL）")
    .replace(/sk-ant-[^\s"'<>]*/gi, "（トークン）")
    .replace(/trig_[A-Za-z0-9_-]*/g, "（ID）")
    .replace(/\s+/g, " ");
}

// 返事のうち、ログに出す部分。JSON なら error.type と error.message（300字まで）だけ。
// JSON でなければ Content-Type と、bodyLength が 0 でなければ本文の先頭（伏せてから切る）
function receiptFireReplyText(body, contentType, secrets, bodyLength) {
  let json = null;
  try { json = JSON.parse(body); } catch (e) { /* JSON ではない */ }
  if (json && typeof json === "object") {
    const error = json.error;
    if (!error) return "error なし";
    const type = receiptFireMask(error.type, secrets).slice(0, 100) || "なし";
    return `error.type：${type}、error.message：${receiptFireMask(error.message, secrets).slice(0, 300) || "なし"}`;
  }
  const head = bodyLength ? `、本文の先頭：${receiptFireMask(body, secrets).slice(0, bodyLength) || "（空）"}` : "";
  return `JSON ではない返事。Content-Type：${receiptFireMask(contentType, secrets).slice(0, 100) || "なし"}${head}`;
}

// ---- きっかけ ----

// 写真を保存した・読み直しを頼んだことを残す（uploadReceipt・rereadReceipt のロックの中で呼ぶ）
// rereadId：読み直しを頼まれた id。一度うまくいかなかった行でも、もう一度起動してよいことにする
// 失敗しても、写真の保存・読み直しの依頼は成功のままにする（夜に読む）
function requestReceiptFire(rereadId) {
  try {
    const props = PropertiesService.getScriptProperties();
    const p = receiptFireParse(props.getProperties());
    if (!p.configured) return;
    if (rereadId && String(rereadId) in p.tried) {
      delete p.tried[String(rereadId)];
      props.setProperty("RECEIPT_FIRE_TRIED", JSON.stringify(p.tried));
    }
    props.setProperty("RECEIPT_FIRE_REQUESTED_AT", String(Date.now()));
  } catch (e) {
    Logger.log("即時の読み取りのきっかけを書けませんでした。夜の読み取りで読みます。");
  }
}

// 即時の読み取りが有効か（画面の文言の切り替えに使う）
function receiptFireInstant() {
  const p = receiptFireParse(PropertiesService.getScriptProperties().getProperties());
  return p.configured && p.enabled;
}

// ---- 起動 ----

// 【トリガーで5分ごとに実行】
function receiptFireTick() {
  const props = PropertiesService.getScriptProperties();
  const p = receiptFireParse(props.getProperties());
  if (!p.requestedAt && !p.hasState) return;
  if (!p.configured) return;
  if (!p.hasState && receiptFireBlock(p, Date.now())) return; // 起動しない回は、シートもロックも使わずに終わる

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) {
    Logger.log("ほかの処理が実行中のため、次の回に回します。");
    return;
  }
  let job = null;
  try {
    job = receiptFirePrepare(props);
  } finally {
    lock.releaseLock();
  }
  if (job) receiptFireSend(props, job); // 通信はロックを放してから行う
}

// ロックの中で行う分：前の1回分の後始末と、次に読む行の用意。起動するなら {batch, items, url, token} を返す
function receiptFirePrepare(props) {
  const now = Date.now();
  const p = receiptFireParse(props.getProperties()); // ロックを待つ間に変わっていることがあるので読み直す
  if (!p.hasState && receiptFireBlock(p, now)) return null;
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_RECEIPT);
  const t = receiptRead(sheet);

  if (p.hasState) {
    const progress = receiptFireProgress(p.state, t.rows, now);
    if (progress.action === "wait") return null; // 同時に動かすのは1回分だけ
    if (progress.action === "expire") {
      receiptFireRestore(sheet, t, progress.left);
      p.tried = receiptFireTriedAdd(p.tried, progress.left.map(x => x.id), now);
      props.setProperty("RECEIPT_FIRE_TRIED", JSON.stringify(p.tried));
      Logger.log(`30分たっても終わらなかった ${progress.left.length}件を元に戻しました。夜の読み取りで読みます。`);
    }
    props.deleteProperty("RECEIPT_FIRE_STATE");
    if (receiptFireBlock(p, now)) return null;
  }

  const pick = receiptFirePick(t.rows, p.tried, now);
  if (!pick.items.length) {
    // 判断のあいだに新しいきっかけが届いていたら消さない
    if (props.getProperty("RECEIPT_FIRE_REQUESTED_AT") === p.requestedAt) props.deleteProperty("RECEIPT_FIRE_REQUESTED_AT");
    return null;
  }

  const batch = Utilities.getUuid();
  const today = receiptFireJst(now).date;
  try {
    receiptWriteColumn(sheet, t.headers, pick.items.map(x => x.row), "status", RECEIPT_READING);
    SpreadsheetApp.flush(); // ロックを放す前・タスクが読む前に、書き込みを確定させる
    props.setProperties({
      RECEIPT_FIRE_STATE: JSON.stringify({ batch: batch, firedAt: now, items: pick.items.map(x => ({ id: x.id, prev: x.prev })) }),
      RECEIPT_FIRE_COUNT: JSON.stringify({ date: today, count: (p.count.date === today ? Number(p.count.count) || 0 : 0) + 1 }),
    });
  } catch (e) {
    // STATE のない「読取中」が残ると誰も読まなくなるので、元に戻してからエラーにする
    receiptFireRestore(sheet, t, pick.items);
    props.deleteProperty("RECEIPT_FIRE_STATE");
    throw e;
  }
  const all = props.getProperties();
  return { batch: batch, items: pick.items, url: String(all.RECEIPT_FIRE_URL).trim(), token: String(all.RECEIPT_FIRE_TOKEN).trim() };
}

// 行の status を元（prev）に戻す（ロックの中で呼ぶ）。items：[{row, prev}]
function receiptFireRestore(sheet, t, items) {
  [...new Set(items.map(x => x.prev))].forEach(prev => {
    receiptWriteColumn(sheet, t.headers, items.filter(x => x.prev === prev).map(x => x.row), "status", prev);
  });
  SpreadsheetApp.flush();
}

// 起動用 URL に POST する（番号が 200 でなくてもエラーにしない）
function receiptFirePost(url, token, payload) {
  return UrlFetchApp.fetch(url, {
    method: "post",
    contentType: "application/json",
    headers: {
      Authorization: "Bearer " + token,
      "anthropic-version": "2023-06-01",
      "anthropic-beta": "experimental-cc-routine-2026-04-01",
    },
    payload: payload,
    muteHttpExceptions: true,
  });
}

// 返事の内容をログに出す文にする。読めなくても、呼び出し元の処理（status を戻すなど）は止めない
function receiptFireDescribe(res, secrets, bodyLength) {
  try {
    const headers = res.getHeaders();
    return receiptFireReplyText(res.getContentText(), headers["Content-Type"] || headers["content-type"], secrets, bodyLength);
  } catch (e) {
    return "返事の内容を読めませんでした";
  }
}

// 起動用 URL を呼び、返事に合わせて処理する（ロックの外で呼ぶ）
function receiptFireSend(props, job) {
  let code = 0;
  let retryAfter = "";
  let detail = "";
  try {
    const res = receiptFirePost(job.url, job.token, receiptFireBody(job.batch, job.items));
    code = res.getResponseCode();
    if (code !== 200) detail = "。" + receiptFireDescribe(res, [job.url, job.token], 0);
    const headers = res.getHeaders();
    retryAfter = headers["Retry-After"] || headers["retry-after"] || "";
  } catch (e) {
    // エラーの文には URL が入ることがあるので、ログに出さない
    Logger.log("起動用 URL との通信に失敗しました。起動できたか分からないので、送り直さずに30分待ちます。");
  }
  const now = Date.now();
  const result = receiptFireResult(code, retryAfter, now);
  if (code) Logger.log(`即時の読み取り ${job.items.length}件：HTTP ${code}${detail}`);
  if (!result.restore) return;

  props.setProperty("RECEIPT_FIRE_RETRY_AT", String(result.retryAt));
  receiptFireCancel(props, job.batch, now);
  if (result.notify) receiptFireNotify(props, code, now);
}

// 起動できなかった1回分を取り消す：まだ「読取中」の行だけ元に戻し、STATE を消す
function receiptFireCancel(props, batch, now) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) {
    Logger.log("ほかの処理が実行中のため、すぐには戻せませんでした。起動から30分後に戻します。");
    return;
  }
  try {
    const p = receiptFireParse(props.getProperties());
    if (p.state.batch !== batch) return;
    const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_RECEIPT);
    const t = receiptRead(sheet);
    receiptFireRestore(sheet, t, receiptFireProgress(p.state, t.rows, now).left);
    props.deleteProperty("RECEIPT_FIRE_STATE");
  } finally {
    lock.releaseLock();
  }
}

// 起動できなかったことを Discord に知らせる（1日1回まで。返事の本文やトークンは送らない）
function receiptFireNotify(props, code, now) {
  const today = receiptFireJst(now).date;
  if (props.getProperty("RECEIPT_FIRE_NOTIFIED_ON") === today) return;
  try {
    sendDiscordMessage(`写真の即時読み取りを起動できませんでした（HTTP ${code}）。夜の読み取りは動きます`);
    props.setProperty("RECEIPT_FIRE_NOTIFIED_ON", today);
  } catch (e) {
    Logger.log("起動できなかったことを Discord に知らせられませんでした。");
  }
}

// ---- セットアップと確認 ----

// 【一度だけ実行】receiptFireTick を5分ごとに実行するトリガーを作る（作り直しても重複しない。ほかのトリガーには触らない）
function setupReceiptFire() {
  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === "receiptFireTick")
    .forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger("receiptFireTick").timeBased().everyMinutes(5).create();
  Logger.log("receiptFireTick を5分ごとに実行するトリガーを作成しました。");
}

// 【デバッグ用】今の設定・対象・起動しない理由をログに出す（シート・プロパティの書き込みも送信もしない）
function debugReceiptFirePreview() {
  const all = PropertiesService.getScriptProperties().getProperties();
  const p = receiptFireParse(all);
  const now = Date.now();
  const mark = key => String(all[key] || "").trim() ? "あり" : "なし";
  const rows = receiptRead(SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_RECEIPT)).rows;
  const pick = receiptFirePick(rows, p.tried, now);
  const short = items => items.map(x => `${x.id.slice(0, 8)}${x.prev === RECEIPT_REREAD ? "（再読）" : ""}`).join("、") || "なし";
  Logger.log(`設定：RECEIPT_FIRE_URL ${mark("RECEIPT_FIRE_URL")}・RECEIPT_FIRE_TOKEN ${mark("RECEIPT_FIRE_TOKEN")}・新しい起動 ${p.enabled ? "する" : "しない（off）"}`);
  Logger.log(`対象：${pick.total}件。次に読む分：${short(pick.items)}`);
  if (p.hasState) {
    const progress = receiptFireProgress(p.state, rows, now);
    Logger.log(`起動中の1回分：${{ done: "終わっている（次の回で片づける）", wait: "読み取り中", expire: "30分たったので次の回で元に戻す" }[progress.action]}。残り：${short(progress.left)}`);
  }
  const reason = p.hasState ? "前の1回分が残っている" : receiptFireBlock(p, now) || (pick.total ? "" : "対象がない");
  Logger.log(reason ? `起動しない理由：${reason}` : "次の回で起動します。");
}

// 【確認用・手動で実行】起動用 URL に、対象が空の1回分を送り、返事をログに出す（URL・トークンの値は出さない）
// 起動できてもタスクは何も書かずに終わる。200 のときだけ RETRY_AT を消し、シートとほかのプロパティは変えない
function debugReceiptFireConnection() {
  const props = PropertiesService.getScriptProperties();
  const url = String(props.getProperty("RECEIPT_FIRE_URL") || "").trim();
  const token = String(props.getProperty("RECEIPT_FIRE_TOKEN") || "").trim();
  if (!url || !token) {
    Logger.log(`設定がないので送りませんでした。RECEIPT_FIRE_URL ${url ? "あり" : "なし"}・RECEIPT_FIRE_TOKEN ${token ? "あり" : "なし"}`);
    return;
  }
  const yes = ok => ok ? "はい" : "いいえ";
  // 前後の空白は送る前に取り除いているので、途中だけを見る
  Logger.log(`URL が決まった形（https://api.anthropic.com/v1/claude_code/routines/trig_ で始まり /fire で終わる）：${yes(url.startsWith("https://api.anthropic.com/v1/claude_code/routines/trig_") && url.endsWith("/fire"))}`);
  Logger.log(`トークンが sk-ant-oat01- で始まる：${yes(token.startsWith("sk-ant-oat01-"))}`);
  Logger.log(`途中に空白や改行がない：URL ${yes(!/\s/.test(url))}・トークン ${yes(!/\s/.test(token))}`);

  let res;
  try {
    res = receiptFirePost(url, token, receiptFireBody("test", []));
  } catch (e) {
    // エラーの文には URL が入ることがあるので、ログに出さない
    Logger.log("起動用 URL との通信に失敗しました（返事がありません）。URL の形を確かめてください。");
    return;
  }
  const code = res.getResponseCode();
  Logger.log(`HTTP ${code}。${receiptFireDescribe(res, [url, token], 200)}`);
  if (code !== 200) return;
  props.deleteProperty("RECEIPT_FIRE_RETRY_AT");
  Logger.log("起動できました。RECEIPT_FIRE_RETRY_AT を消しました。");
}

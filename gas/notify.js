// =========================================================
// 通知：Discord への送信と、賞味期限が近い食材の通知
// =========================================================

// Discord Webhook URLはスクリプトプロパティから読み込む
// channel を渡すと「DISCORD_WEBHOOK_URL_<channel>」（例：DISCORD_WEBHOOK_URL_EXPIRATION）を使い、
// それが未設定なら「DISCORD_WEBHOOK_URL」に送る（チャンネルを分けたい通知だけ設定すればよい）
function getDiscordWebhookUrl(channel) {
  const props = PropertiesService.getScriptProperties();
  const url = (channel && props.getProperty(`DISCORD_WEBHOOK_URL_${channel}`)) || props.getProperty("DISCORD_WEBHOOK_URL");
  if (!url) throw new Error("スクリプトプロパティ DISCORD_WEBHOOK_URL が設定されていません。");
  return url;
}

// 担当ごとの Discord ユーザー ID を入れるスクリプトプロパティ（ID はリポジトリに書かない）
const DISCORD_ASSIGNEE_USER_PROPS = { "本人": "DISCORD_USER_ID_SELF", "彼女": "DISCORD_USER_ID_PARTNER" };

// 担当に合わせた先頭のメンション。担当の ID が設定されていればその人だけ、
// 担当なし・ID が未設定なら @everyone。allowed は payload の allowed_mentions（それ以外の相手を鳴らさない）
function discordMentionFor(assignee) {
  const prop = DISCORD_ASSIGNEE_USER_PROPS[normText(assignee)];
  const id = prop ? String(PropertiesService.getScriptProperties().getProperty(prop) || "").trim() : "";
  if (/^\d+$/.test(id)) return { text: `<@${id}>`, allowed: { parse: [], users: [id] } };
  return { text: "@everyone", allowed: { parse: ["everyone"] } };
}

// 「在庫」タブのexpirationDateを毎日チェックし、期限が迫っている商品をDiscordへ通知
function checkExpirationAndNotifyDiscord() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(SHEET_STOCK);
  const values = sheet.getDataRange().getValues();
  const headers = values[0];
  const idxName = headers.indexOf("itemName");
  const idxExp = headers.indexOf("expirationDate");
  const idxStock = headers.indexOf("stock");

  // 【修正】確実に「日本時間の今日（午前0時0分）」を取得する
  const todayStr = Utilities.formatDate(new Date(), "Asia/Tokyo", "yyyy-MM-dd");
  const today = new Date(todayStr + "T00:00:00+09:00");

  const alerts = [];

  for (let i = 1; i < values.length; i++) {
    const name = values[i][idxName];
    const expRaw = values[i][idxExp];
    if (!name || expRaw === "") continue;
    // 使い切ったロット（個数0以下）は通知しない
    const stock = Number(values[i][idxStock]) || 0;
    if (stock <= 0) continue;

    const expDate = parseExpirationDate(expRaw);
    if (!expDate) continue;

    // 日付の純粋な差分（日数）を計算
    const diffTime = expDate.getTime() - today.getTime();
    const diffDays = Math.round(diffTime / (1000 * 60 * 60 * 24));

    // 本日（0日）〜3日以内が対象
    if (diffDays >= 0 && diffDays <= 3) {
      // 同じ商品・同じ期限で容量だけ違うロットは、1行にまとめて個数を足す
      const same = alerts.find(a => a.name === name && a.diffDays === diffDays);
      if (same) same.stock += stock;
      else alerts.push({ name: name, diffDays: diffDays, stock: stock });
    }
  }

  if (alerts.length === 0) {
    Logger.log("該当する賞味期限切れ間近の食材はありませんでした。");
    return; 
  }

  const lines = alerts.map(a => {
    const label = a.diffDays === 0 ? "本日期限" : `残り${a.diffDays}日`;
    return `・${a.name}（${label}・${a.stock}個）`;
  });

  const message = "@everyone 【賞味期限アラート】期限が迫っている食材があります！\n" + lines.join("\n");

  sendDiscordMessageOrRetryLater(message, "EXPIRATION");
}

// ---------------------------------------------------------
// レート制限（429）で送れなかった通知を、あとで送り直す
// Apps Script は送信元の IP を多くの利用者と共有しているため、Cloudflare に
// IP ごと止められる（error code: 1015）ことがある。数秒〜数十秒の再送では解けないので、
// 内容をスクリプトプロパティに残し、30分後の一回だけのトリガーで送り直す（最大6回＝約3時間）。
// 送り直しでも送れなかったときだけエラーを投げる（失敗メールが届く）。
// ---------------------------------------------------------
const DISCORD_PENDING_PROP = "DISCORD_PENDING_NOTIFY";
const DISCORD_RETRY_HANDLER = "retryPendingDiscordNotify";
const DISCORD_RETRY_INTERVAL_MIN = 30;
const DISCORD_RETRY_MAX = 6;

function sendDiscordMessageOrRetryLater(content, channel) {
  try {
    sendDiscordMessage(content, channel);
  } catch (e) {
    if (e.httpCode !== 429) throw e;
    queueDiscordRetry_({ content: content, channel: channel, tries: 0 });
    Logger.log(`レート制限のため送れませんでした。${DISCORD_RETRY_INTERVAL_MIN}分後に送り直します。`);
  }
}

// 一回だけのトリガーから呼ばれる。たまっている通知を送り直す
function retryPendingDiscordNotify() {
  deleteDiscordRetryTriggers_();
  const props = PropertiesService.getScriptProperties();
  const list = JSON.parse(props.getProperty(DISCORD_PENDING_PROP) || "[]");
  props.deleteProperty(DISCORD_PENDING_PROP);
  const failed = [];
  list.forEach(item => {
    try {
      sendDiscordMessage(item.content, item.channel);
    } catch (e) {
      item.tries = (item.tries || 0) + 1;
      if (e.httpCode === 429 && item.tries < DISCORD_RETRY_MAX) queueDiscordRetry_(item);
      else failed.push(e.message);
    }
  });
  if (failed.length) throw new Error(`送り直しても送れませんでした：${failed.join(" / ")}`);
}

function queueDiscordRetry_(item) {
  const props = PropertiesService.getScriptProperties();
  const list = JSON.parse(props.getProperty(DISCORD_PENDING_PROP) || "[]");
  // 同じチャンネルの古い通知は新しい内容で置きかえる（翌日の通知と二重にしない）
  const rest = list.filter(x => x.channel !== item.channel);
  rest.push(item);
  props.setProperty(DISCORD_PENDING_PROP, JSON.stringify(rest));
  deleteDiscordRetryTriggers_();
  ScriptApp.newTrigger(DISCORD_RETRY_HANDLER).timeBased().after(DISCORD_RETRY_INTERVAL_MIN * 60 * 1000).create();
}

function deleteDiscordRetryTriggers_() {
  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === DISCORD_RETRY_HANDLER)
    .forEach(t => ScriptApp.deleteTrigger(t));
}

// 【修正】スプレッドシートの表記に関わらず、確実に日本時間のDateオブジェクトに正規化する
function parseExpirationDate(raw) {
  if (raw instanceof Date) {
    const dateStr = Utilities.formatDate(raw, "Asia/Tokyo", "yyyy-MM-dd");
    return new Date(dateStr + "T00:00:00+09:00");
  }
  if (typeof raw === "string" && raw.trim() !== "") {
    let cleaned = raw.trim();
    // スプレッドシート側で「/」区切りになっている場合を考慮
    cleaned = cleaned.replace(/\//g, "-");
    const parts = cleaned.split("-");
    if (parts.length === 3) {
      const year = parts[0];
      const month = parts[1].padStart(2, '0');
      const day = parts[2].padStart(2, '0');
      return new Date(`${year}-${month}-${day}T00:00:00+09:00`);
    }
  }
  return null;
}

// Discord Webhookへメッセージを送信（channel で送り先を選ぶ。省略すると DISCORD_WEBHOOK_URL）
function sendDiscordMessage(content, channel) {
  sendDiscordPayload({ content: content }, channel);
}

// Discord Webhookへ送る（payload は { content, embeds } など Discord の形のまま）
// 429（レート制限）の場合は待ってから再送し、最終的に失敗したらエラーを投げる
function sendDiscordPayload(payload, channel) {
  const MAX_RETRIES = 3;
  const options = {
    method: "post",
    contentType: "application/json",
    payload: JSON.stringify(payload),
    muteHttpExceptions: true
  };
  const url = getDiscordWebhookUrl(channel);

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    const res = UrlFetchApp.fetch(url, options);
    const code = res.getResponseCode();

    if (code >= 200 && code < 300) {
      Logger.log("Discordへ通知を送信しました。");
      return;
    }

    if (code !== 429 || attempt === MAX_RETRIES) {
      Logger.log(`Discordの応答（HTTP ${code}）: ${res.getContentText()}`);
      const err = new Error(`Discordへの送信に失敗しました（HTTP ${code}）: ${res.getContentText().slice(0, 200)}`);
      err.httpCode = code;
      throw err;
    }

    // Retry-Afterヘッダ（秒）があれば従い、なければ 5秒→10秒→20秒 と待つ（最大60秒）
    const headers = res.getHeaders();
    const retryAfterSec = Number(headers["Retry-After"] || headers["retry-after"]);
    const waitMs = Math.min(retryAfterSec > 0 ? retryAfterSec * 1000 : 5000 * Math.pow(2, attempt), 60000);
    Logger.log(`Discordからレート制限（429）を受けました。${waitMs / 1000}秒後に再送します（${attempt + 1}/${MAX_RETRIES}）。`);
    Utilities.sleep(waitMs);
  }
}

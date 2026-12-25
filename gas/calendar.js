// =========================================================
// 予定：Googleカレンダーの共有カレンダーの予定を読み書きする（予定タブ）
// ・予定の本体は Googleカレンダー。スプレッドシートに予定のコピーは持たない
// ・ラベル（予定の色 colorId と名前の組）は「予定ラベル」シートに持つ
// ・Advanced Calendar service（Calendar API v3。appsscript.json で有効にする）を使う
//   CalendarApp では繰り返しのルール（RRULE）を読めず、「予定なし（transparent）」も付けられないため
// ・予定の説明欄の1行目に「入れた人：れん」（ラベルが「2人」なら「入れた人：れん（参加：2人）」）、2行目に「ラベル：…」、
//   1行空けてメモを書く（Claude のチャットから入れる予定と同じ書き方）。以前の「入れた人：あず／ラベル：誕生日（TimeTreeから移行）」の1行の形も読む
// =========================================================
const CAL_SHARED_ID_PROP = "CAL_SHARED_ID"; // 共有カレンダー「新アズールレーン」の ID を入れるスクリプトプロパティ（ID はコードに書かない）
const CAL_HOLIDAY_ID = "ja.japanese#holiday@group.v.calendar.google.com";   // 日本の祝日（読むだけ）
const CAL_TZ = "Asia/Tokyo";
const SHEET_CAL_LABEL = "予定ラベル";
const CAL_LABEL_HEADERS = ["id", "name", "colorId", "owner", "sortOrder", "active", "createdAt"];
const CAL_LABEL_OWNERS = ["本人", "彼女"];
const CAL_AUTHORS = ["れん", "あず"];
const CAL_TOGETHER_LABEL = "2人";                 // このラベルの予定は「入れた人：れん（参加：2人）」と書く
const CAL_FREE_LABELS = ["誕生日", "給料日"];       // このラベルの予定は時間をふさがない（予定なし＝transparent）
const CAL_MAX_DAYS = 200;                         // 1回の読み込みで取れる日数
const CAL_HOLIDAY_CACHE_SEC = 21600;              // 祝日をためておく時間（CacheService の上限の6時間）
// 繰り返しの種類（画面の表示 → RRULE の FREQ）
const CAL_RECURRENCES = { "毎日": "DAILY", "毎週": "WEEKLY", "毎月": "MONTHLY", "毎年": "YEARLY" };
const CAL_RECUR_NONE = "なし";
const CAL_RECUR_OTHER = "その他"; // 画面では変えられない繰り返し（2週ごとなど）。編集で繰り返しを変えなければそのまま残す
// setupCalendarLabels で作るラベル（同じ name のラベルがあれば作らない。並び順もこの順）
const CAL_DEFAULT_LABELS = [
  { name: "2人", colorId: "11", owner: "" },
  { name: "仕事（れん）", colorId: "10", owner: "本人" },
  { name: "仕事（あず）", colorId: "4", owner: "彼女" },
  { name: "誕生日", colorId: "6", owner: "" },
  { name: "給料日", colorId: "5", owner: "" },
  { name: "オフ会", colorId: "7", owner: "" },
  { name: "ゲーム", colorId: "9", owner: "" },
  { name: "家族", colorId: "2", owner: "" },
  { name: "期限", colorId: "8", owner: "" },
  { name: "クトゥルフ", colorId: "3", owner: "" },
  { name: "その他", colorId: "1", owner: "" },
];

// 共有カレンダーの ID（読み書きするのはこのカレンダーだけ）。何度も使うので、1回の実行の中では覚えておく
let calSharedIdCache = "";
function calSharedId() {
  if (!calSharedIdCache) calSharedIdCache = String(PropertiesService.getScriptProperties().getProperty(CAL_SHARED_ID_PROP) || "").trim();
  if (!calSharedIdCache) throw new Error("スクリプトプロパティ " + CAL_SHARED_ID_PROP + " に共有カレンダーの ID がありません。");
  return calSharedIdCache;
}

// ---- ラベル ----

// ラベルの行（sortOrder の順。active は真偽値にして、空なら表示する。シートがなければ空）
function getCalendarLabels() {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_CAL_LABEL);
  return receiptRead(sheet).rows
    .map(o => Object.assign(reminderOut(o), {
      name: String(o.name ?? ""),
      colorId: String(o.colorId ?? ""),
      owner: String(o.owner ?? ""),
      sortOrder: Number(o.sortOrder) || 0,
      active: String(o.active ?? "") === "" ? true : reminderBool(o.active),
    }))
    .sort((a, b) => a.sortOrder - b.sortOrder);
}

// 予定のラベル：説明欄の「ラベル：名前」が合えばそれ、なければ colorId が同じ表示中のラベル（並び順で先のもの）。どちらもなければ null
function calLabelFor(labels, labelName, colorId) {
  const name = normText(labelName);
  if (name) {
    const byName = labels.find(l => normText(l.name) === name);
    if (byName) return byName;
  }
  if (!colorId) return null;
  return labels.find(l => l.active && String(l.colorId) === String(colorId)) || null;
}

// data.action
//   add     … name・colorId（"1"〜"11"）・owner（本人 / 彼女 / 空）。sortOrder は最後
//   edit    … name・colorId・owner・active を上書きする（id で指定）
//   reorder … ids（ラベルの id を並べたい順に）で sortOrder を振り直す
// 戻り値：書き込んだ後のラベル（reorder は null）
function calendarLabelAction(ss, data) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const sheet = ss.getSheetByName(SHEET_CAL_LABEL);
    if (!sheet) throw new Error("「予定ラベル」シートがありません。GAS の setupCalendarLabels を実行してください。");
    const t = receiptRead(sheet);
    if (data.action === "reorder") {
      reminderReorder(sheet, t, data.ids);
      return null;
    }
    if (data.action !== "add" && data.action !== "edit") throw new Error("action が不正です: " + data.action);
    const name = normText(data.name);
    if (!name) throw new Error("ラベルの名前を入れてください。");
    if (t.rows.some(o => String(o.id) !== String(data.id) && normText(o.name) === name)) throw new Error(`「${name}」というラベルはもうあります。`);
    const colorId = String(data.colorId ?? "");
    if (!/^([1-9]|1[01])$/.test(colorId)) throw new Error("色が不正です: " + colorId);
    const owner = normText(data.owner);
    if (owner && CAL_LABEL_OWNERS.indexOf(owner) === -1) throw new Error("ラベルの人が不正です: " + owner);
    const values = { name: name, colorId: colorId, owner: owner };
    if (data.action === "add") {
      const sortOrder = t.rows.reduce((max, o) => Math.max(max, Number(o.sortOrder) || 0), 0) + 1;
      const row = Object.assign({ id: Utilities.getUuid(), sortOrder: sortOrder, active: true, createdAt: new Date() }, values);
      receiptAppend(sheet, row);
      return Object.assign(reminderOut(row), { active: true });
    }
    const found = t.rows.find(o => String(o.id) === String(data.id));
    if (!found) throw new Error("ラベルが見つかりません。読み込み直してください。");
    values.active = data.active !== false;
    receiptWrite(sheet, t.headers, found._row, values);
    return Object.assign(reminderOut(Object.assign(found, values)), { active: values.active });
  } finally {
    lock.releaseLock();
  }
}

// ---- 読み込み ----

// from〜to（yyyy-MM-dd。to の日を含む）の共有カレンダーの予定と祝日
// 戻り値：{ events: [予定（calEventOut の形）], holidays: [{date, name}] }
// 繰り返しの予定は1回ずつに展開して返す（singleEvents）。繰り返しの種類は親の予定の RRULE から決める
function getCalendar(p) {
  const from = calParseYmd(p.from), to = calParseYmd(p.to);
  if (!from || !to) throw new Error("期間が不正です: " + p.from + "〜" + p.to);
  if (to < from || (to - from) / 86400000 > CAL_MAX_DAYS) throw new Error("期間が長すぎます。");
  const labels = getCalendarLabels();
  const items = calListAll(calSharedId(), {
    timeMin: calRfc(from), timeMax: calRfc(calAddDays(to, 1)), singleEvents: true, orderBy: "startTime", maxResults: 2500,
  });
  const masters = {}; // 繰り返しの親の予定（id → 予定）
  items.forEach(ev => {
    if (ev.recurringEventId && !(ev.recurringEventId in masters)) {
      try { masters[ev.recurringEventId] = Calendar.Events.get(calSharedId(), ev.recurringEventId); }
      catch (e) { masters[ev.recurringEventId] = null; }
    }
  });
  return {
    events: items.filter(ev => ev.status !== "cancelled").map(ev => calEventOut(ev, labels, masters[ev.recurringEventId])),
    holidays: calHolidays(from, to),
  };
}

// ページを順に読んで全部の予定を返す
function calListAll(calendarId, params) {
  const out = [];
  let token = null;
  do {
    const res = Calendar.Events.list(calendarId, Object.assign({}, params, token ? { pageToken: token } : {}));
    (res.items || []).forEach(ev => out.push(ev));
    token = res.nextPageToken;
  } while (token);
  return out;
}

// 祝日（年ごとに CacheService にためる）。[{date: "yyyy-MM-dd", name, holiday}]
// 祝日のカレンダーには七五三・クリスマス・銀行休業日などの記念日（説明欄が「祭日…」）も入っている。
// 説明欄が「祝日」で始まるものだけ holiday を true にする（画面で赤くするのはこれだけ。記念日は名前だけを薄く出す）
function calHolidays(from, to) {
  const out = [];
  const cache = CacheService.getScriptCache();
  for (let y = from.getFullYear(); y <= to.getFullYear(); y++) {
    const key = "calHolidays3_" + y;
    let list = null;
    const hit = cache.get(key);
    if (hit) {
      try { list = JSON.parse(hit); } catch (e) { list = null; }
    }
    if (!list) {
      try {
        list = calListAll(CAL_HOLIDAY_ID, {
          timeMin: calRfc(new Date(y, 0, 1)), timeMax: calRfc(new Date(y + 1, 0, 1)), singleEvents: true, maxResults: 250,
        }).map(ev => ({ date: ev.start.date || String(ev.start.dateTime).slice(0, 10), name: ev.summary || "", holiday: /^\s*祝日/.test(ev.description || "") }));
        cache.put(key, JSON.stringify(list), CAL_HOLIDAY_CACHE_SEC);
      } catch (e) {
        Logger.log("祝日を読めませんでした：" + e);
        list = [];
      }
    }
    const a = calYmd(from), b = calYmd(to);
    list.forEach(h => { if (h.date >= a && h.date <= b) out.push(h); });
  }
  return out;
}

// 画面に渡す形にする
//   start・end：終日なら yyyy-MM-dd（end は最終日）、時間のある予定は yyyy-MM-ddTHH:mm（日本時間）
//   labelName：説明欄の「ラベル：」の名前（画面ではこれと colorId からラベルを決め直す。ラベルを直してもすぐ合うように）
function calEventOut(ev, labels, master) {
  const allDay = !!(ev.start && ev.start.date);
  const meta = calParseDescription(ev.description, labels);
  const label = calLabelFor(labels, meta.labelName, ev.colorId);
  return {
    id: ev.id,
    seriesId: ev.recurringEventId || (ev.recurrence && ev.recurrence.length ? ev.id : ""),
    title: ev.summary || "",
    allDay: allDay,
    start: allDay ? ev.start.date : calFormatDateTime(ev.start.dateTime),
    end: allDay ? calYmd(calAddDays(calParseYmd(ev.end.date), -1)) : calFormatDateTime(ev.end.dateTime),
    colorId: ev.colorId || "",
    labelId: label ? label.id : "",
    labelName: meta.labelName,
    author: meta.author,
    location: ev.location || "",
    memo: meta.memo,
    recurrence: calRecurrenceName((master || ev).recurrence),
  };
}

// 説明欄を「入れた人」「ラベル」「メモ」に分ける
// 先頭の行のうち「入れた人：」「ラベル：」で始まるもの（「／」で区切って1行に並べた形も）をメタ情報として読み、その後の空行を飛ばした残りをメモにする
// note：ラベルの後ろのかっこ書き（「（TimeTreeから移行）」など）。アプリで直したときも残す
//   切り分けるのは最後のかっこだけ。ラベル名そのものにかっこがある（「仕事（れん）」）ので、ラベルの一覧（labels）の名前と
//   完全に一致するときは切り分けない（「仕事（あず）（TimeTreeから移行・アーカイブ）」→ 名前「仕事（あず）」、note「（TimeTreeから移行・アーカイブ）」）
function calParseDescription(desc, labels) {
  const names = (labels || []).map(l => normText(l.name));
  const text = calPlainText(desc);
  const lines = text.split("\n");
  const out = { author: "", together: false, labelName: "", note: "", memo: "" };
  let i = 0;
  for (; i < lines.length; i++) {
    const segs = lines[i].split(/[／]/).map(s => s.trim()).filter(Boolean);
    if (!segs.length || !segs.every(s => /^(入れた人|ラベル)\s*[：:]/.test(s))) break;
    segs.forEach(s => {
      const v = s.replace(/^(入れた人|ラベル)\s*[：:]\s*/, "");
      if (/^入れた人/.test(s)) {
        out.together = /参加\s*[：:]\s*2人/.test(v);
        out.author = v.replace(/[（(].*$/, "").trim();
      } else {
        const whole = v.trim();
        const m = names.indexOf(normText(whole)) !== -1 ? null : whole.match(/^(.*?)\s*([（(][^（）()]*[）)])\s*$/);
        out.labelName = m && m[1].trim() ? m[1].trim() : whole;
        out.note = m && m[1].trim() ? m[2] : "";
      }
    });
  }
  while (i < lines.length && lines[i].trim() === "") i++;
  out.memo = lines.slice(i).join("\n").replace(/\s+$/, "");
  return out;
}

// 説明欄の HTML（Googleカレンダーのアプリで書くと <br> などが入る）を、改行区切りの文字にする
function calPlainText(desc) {
  return String(desc || "")
    .replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|li)>/gi, "\n").replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&")
    .replace(/\r\n?/g, "\n");
}

// 説明欄を作る（calParseDescription と逆）
function calBuildDescription(author, label, memo, note) {
  const lines = [];
  if (author) lines.push(`入れた人：${author}` + (label && label.name === CAL_TOGETHER_LABEL ? "（参加：2人）" : ""));
  if (label) lines.push(`ラベル：${label.name}${note || ""}`);
  if (memo) {
    if (lines.length) lines.push("");
    lines.push(memo);
  }
  return lines.join("\n");
}

// RRULE の配列 → なし / 毎日 / 毎週 / 毎月 / 毎年 / その他
// FREQ だけ（UNTIL・COUNT・WKST と、開始日と同じ意味の BYDAY・BYMONTHDAY・BYMONTH が1つだけ付くのは許す）のものを、その種類にする
function calRecurrenceName(recurrence) {
  const rule = (recurrence || []).find(r => /^RRULE:/i.test(r));
  if (!rule) return CAL_RECUR_NONE;
  const parts = {};
  rule.replace(/^RRULE:/i, "").split(";").forEach(kv => {
    const [k, v] = kv.split("=");
    if (k) parts[k.toUpperCase()] = v || "";
  });
  const name = Object.keys(CAL_RECURRENCES).find(n => CAL_RECURRENCES[n] === parts.FREQ);
  if (!name) return CAL_RECUR_OTHER;
  if (parts.INTERVAL && parts.INTERVAL !== "1") return CAL_RECUR_OTHER;
  const extra = Object.keys(parts).filter(k => ["FREQ", "INTERVAL", "UNTIL", "COUNT", "WKST"].indexOf(k) === -1);
  const single = k => parts[k] && parts[k].indexOf(",") === -1 && !/^-?\d+[A-Z]{2}$/.test(parts[k]) || false;
  const ok = extra.every(k => (k === "BYDAY" && parts.FREQ === "WEEKLY" && single(k))
    || (k === "BYMONTHDAY" && (parts.FREQ === "MONTHLY" || parts.FREQ === "YEARLY") && single(k))
    || (k === "BYMONTH" && parts.FREQ === "YEARLY" && single(k)));
  return ok ? name : CAL_RECUR_OTHER;
}

// ---- 書き込み ----
// data.action
//   add    … title・labelId・allDay・start・end・recurrence（なし/毎日/毎週/毎月/毎年）・author（れん / あず / 空）・location・memo
//            start・end は終日なら yyyy-MM-dd（end は最終日）、時間のある予定は yyyy-MM-ddTHH:mm
//   edit   … add と同じ項目を上書きする（id で指定）。繰り返しの予定は scope：this（この予定だけ）/ all（すべての予定）
//            all では、親の予定の開始を、この回の開始を動かしたのと同じだけずらす。recurrence が「その他」なら繰り返しは変えない
//   delete … id の予定を消す。繰り返しの予定は scope：this（この予定だけ）/ following（以降すべて：親の RRULE に UNTIL を付ける。最初の回なら全部消す）
// 戻り値：書き込んだ後の予定（calEventOut の形。delete は null）
// 予定ごとの通知は付けず（カレンダーの標準）、参加者も付けない。招待メールは送らない（sendUpdates=none）
function calendarAction(ss, data) {
  const labels = getCalendarLabels();
  const opts = { sendUpdates: "none" };

  if (data.action === "delete") {
    const ev = Calendar.Events.get(calSharedId(), String(data.id));
    if (ev.recurringEventId && data.scope === "following") {
      const master = Calendar.Events.get(calSharedId(), ev.recurringEventId);
      const orig = ev.originalStartTime || ev.start;
      // この回より前に残る回がなければ（最初の回か、前の回をすべて消してあれば）、繰り返し全体を消す（中身のない繰り返しを残さない）
      const before = calEventStartKey(master.start) === calEventStartKey(orig) ? [] :
        (Calendar.Events.instances(calSharedId(), master.id, { timeMax: orig.dateTime || calRfc(calParseYmd(orig.date)), maxResults: 1 }).items || [])
          .filter(x => x.status !== "cancelled");
      if (!before.length) Calendar.Events.remove(calSharedId(), master.id, opts);
      else Calendar.Events.patch({ recurrence: calWithUntil(master.recurrence, orig) }, calSharedId(), master.id, opts);
    } else {
      Calendar.Events.remove(calSharedId(), ev.id, opts);
    }
    return null;
  }
  if (data.action !== "add" && data.action !== "edit") throw new Error("action が不正です: " + data.action);

  const input = calInput(data, labels);
  if (data.action === "add") {
    const res = Object.assign(calResource(input, ""), { reminders: { useDefault: true } });
    if (input.recurrence !== CAL_RECUR_NONE) res.recurrence = ["RRULE:FREQ=" + CAL_RECURRENCES[input.recurrence]];
    const created = Calendar.Events.insert(res, calSharedId(), opts);
    return calEventOut(created, labels, null);
  }

  const ev = Calendar.Events.get(calSharedId(), String(data.id));
  const note = calParseDescription(ev.description, labels).note; // 「（TimeTreeから移行）」などは残す
  const res = calResource(input, note);
  if (ev.recurringEventId && data.scope === "all") {
    const master = Calendar.Events.get(calSharedId(), ev.recurringEventId);
    Object.assign(res, calShiftMaster(master, ev, input));
    if (input.recurrence === CAL_RECUR_NONE) res.recurrence = [];
    else if (input.recurrence !== CAL_RECUR_OTHER && calRecurrenceName(master.recurrence) !== input.recurrence) {
      res.recurrence = calReplaceFreq(master.recurrence, CAL_RECURRENCES[input.recurrence]);
    }
    const saved = Calendar.Events.patch(res, calSharedId(), master.id, opts);
    return calEventOut(saved, labels, null);
  }
  if (!ev.recurringEventId) {
    // 繰り返しのない予定（または親の予定）：繰り返しを変えたときだけ recurrence を書く
    const cur = calRecurrenceName(ev.recurrence);
    if (input.recurrence === CAL_RECUR_NONE && cur !== CAL_RECUR_NONE) res.recurrence = [];
    else if (input.recurrence !== CAL_RECUR_NONE && input.recurrence !== CAL_RECUR_OTHER && input.recurrence !== cur) {
      res.recurrence = cur === CAL_RECUR_NONE ? ["RRULE:FREQ=" + CAL_RECURRENCES[input.recurrence]] : calReplaceFreq(ev.recurrence, CAL_RECURRENCES[input.recurrence]);
    }
  }
  const saved = Calendar.Events.patch(res, calSharedId(), ev.id, opts);
  return calEventOut(saved, labels, ev.recurringEventId ? Calendar.Events.get(calSharedId(), ev.recurringEventId) : null);
}

// 画面から届いた内容をそろえる
function calInput(data, labels) {
  const title = String(data.title ?? "").trim();
  if (!title) throw new Error("タイトルを入れてください。");
  const label = data.labelId ? labels.find(l => String(l.id) === String(data.labelId)) : null;
  if (data.labelId && !label) throw new Error("ラベルが見つかりません。読み込み直してください。");
  const author = String(data.author ?? "").trim();
  if (author && CAL_AUTHORS.indexOf(author) === -1) throw new Error("入れた人が不正です: " + author);
  const allDay = data.allDay === true;
  const re = allDay ? /^\d{4}-\d{2}-\d{2}$/ : /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
  const start = String(data.start ?? ""), end = String(data.end ?? "");
  if (!re.test(start) || !re.test(end)) throw new Error("日時が不正です: " + start + "〜" + end);
  if (end < start) throw new Error("終わりが始まりより前になっています。");
  const recurrence = String(data.recurrence || CAL_RECUR_NONE);
  if (recurrence !== CAL_RECUR_NONE && recurrence !== CAL_RECUR_OTHER && !CAL_RECURRENCES[recurrence]) throw new Error("繰り返しが不正です: " + recurrence);
  return {
    title: title, label: label, author: author, allDay: allDay, start: start, end: end, recurrence: recurrence,
    location: String(data.location ?? "").trim(), memo: String(data.memo ?? "").replace(/\r\n?/g, "\n").trim(),
  };
}

// 予定に書く項目（recurrence と reminders は呼び出し側で足す）
// 時間をふさがない（transparent）：ラベルが CAL_FREE_LABELS のもの、終日で2日以上のもの
function calResource(input, note) {
  const days = input.allDay ? Math.round((calParseYmd(input.end) - calParseYmd(input.start)) / 86400000) + 1 : 0;
  const free = (input.label && CAL_FREE_LABELS.indexOf(input.label.name) !== -1) || days >= 2;
  return {
    summary: input.title,
    location: input.location,
    description: calBuildDescription(input.author, input.label, input.memo, note),
    colorId: input.label ? String(input.label.colorId) : null,
    transparency: free ? "transparent" : "opaque",
    start: input.allDay ? { date: input.start, dateTime: null, timeZone: null } : { dateTime: input.start + ":00", date: null, timeZone: CAL_TZ },
    end: input.allDay ? { date: calYmd(calAddDays(calParseYmd(input.end), 1)), dateTime: null, timeZone: null } : { dateTime: input.end + ":00", date: null, timeZone: CAL_TZ },
  };
}

// 「すべての予定」を直すときの親の予定の開始・終了：この回の開始を動かしたのと同じだけ、親の開始をずらす（長さは新しい長さ）
function calShiftMaster(master, instance, input) {
  const orig = instance.originalStartTime || instance.start;
  if (input.allDay) {
    const delta = Math.round((calParseYmd(input.start) - calParseYmd(calYmdOf(orig))) / 86400000);
    const s = calAddDays(calParseYmd(calYmdOf(master.start)), delta);
    const len = Math.round((calParseYmd(input.end) - calParseYmd(input.start)) / 86400000);
    return { start: { date: calYmd(s), dateTime: null, timeZone: null }, end: { date: calYmd(calAddDays(s, len + 1)), dateTime: null, timeZone: null } };
  }
  const newStart = calParseLocal(input.start), newEnd = calParseLocal(input.end);
  const origStart = orig.dateTime ? new Date(orig.dateTime) : calParseYmd(orig.date);
  const masterStart = master.start.dateTime ? new Date(master.start.dateTime) : calParseYmd(master.start.date);
  const s = new Date(masterStart.getTime() + (newStart - origStart));
  const e = new Date(s.getTime() + (newEnd - newStart));
  return {
    start: { dateTime: calFormatDateTime(s) + ":00", date: null, timeZone: CAL_TZ },
    end: { dateTime: calFormatDateTime(e) + ":00", date: null, timeZone: CAL_TZ },
  };
}

// RRULE の FREQ を変え、ほかの指定（BYDAY など）は外す（UNTIL・COUNT は残す）。EXDATE などの行はそのまま
function calReplaceFreq(recurrence, freq) {
  const list = (recurrence || []).slice();
  const i = list.findIndex(r => /^RRULE:/i.test(r));
  const keep = i === -1 ? [] : list[i].replace(/^RRULE:/i, "").split(";").filter(kv => /^(UNTIL|COUNT)=/i.test(kv));
  const rule = "RRULE:" + ["FREQ=" + freq].concat(keep).join(";");
  if (i === -1) list.push(rule); else list[i] = rule;
  return list;
}

// 「以降すべて」を消すときの recurrence：この回の前までで終わるよう UNTIL を付ける（COUNT は外す）
function calWithUntil(recurrence, start) {
  let until;
  if (start.date) {
    until = calYmd(calAddDays(calParseYmd(start.date), -1)).replace(/-/g, "");
  } else {
    until = Utilities.formatDate(new Date(new Date(start.dateTime).getTime() - 1000), "UTC", "yyyyMMdd'T'HHmmss'Z'");
  }
  return (recurrence || []).map(r => {
    if (!/^RRULE:/i.test(r)) return r;
    const parts = r.replace(/^RRULE:/i, "").split(";").filter(kv => kv && !/^(UNTIL|COUNT)=/i.test(kv));
    return "RRULE:" + parts.concat(["UNTIL=" + until]).join(";");
  });
}

// ---- 日付の小さな関数（日本時間） ----
function calParseYmd(s) {
  const m = String(s ?? "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
}
function calParseLocal(s) {
  const m = String(s).match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/);
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
}
function calAddDays(d, n) {
  const x = new Date(d.getTime());
  x.setDate(x.getDate() + n);
  return x;
}
function calYmd(d) { return Utilities.formatDate(d, CAL_TZ, "yyyy-MM-dd"); }
function calRfc(d) { return Utilities.formatDate(d, CAL_TZ, "yyyy-MM-dd'T'HH:mm:ssXXX"); }
function calFormatDateTime(v) { return Utilities.formatDate(v instanceof Date ? v : new Date(v), CAL_TZ, "yyyy-MM-dd'T'HH:mm"); }
// 予定の start（{date} か {dateTime}）の日付
function calYmdOf(t) { return t.date || calFormatDateTime(t.dateTime).slice(0, 10); }
// 予定の start を比べるための文字列
function calEventStartKey(t) { return t.date ? t.date : String(new Date(t.dateTime).getTime()); }

// ---- セットアップ ----

// 【一度だけ実行】予定タブの用意（何度実行しても重複しない）。先にスクリプトプロパティ CAL_SHARED_ID を入れておく
// 1. 「予定ラベル」シートを作り、足りない列を足す
// 2. 最初のラベル（CAL_DEFAULT_LABELS）のうち、同じ name のラベルがないものを作る
// 3. 共有カレンダーと祝日のカレンダーを1回読む（初回はカレンダーの権限の許可を求められる）
function setupCalendarLabels() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = receiptSheet(ss, SHEET_CAL_LABEL, CAL_LABEL_HEADERS);
  const rows = receiptRead(sheet).rows;
  let order = rows.reduce((max, o) => Math.max(max, Number(o.sortOrder) || 0), 0);
  let added = 0;
  CAL_DEFAULT_LABELS.forEach(def => {
    if (rows.some(o => normText(o.name) === normText(def.name))) return;
    receiptAppend(sheet, { id: Utilities.getUuid(), name: def.name, colorId: def.colorId, owner: def.owner, sortOrder: ++order, active: true, createdAt: new Date() });
    added++;
  });
  const shared = Calendar.Calendars.get(calSharedId());
  const now = new Date();
  const holidays = calHolidays(now, calAddDays(now, 60));
  Logger.log(`ラベルを${added}件作りました。共有カレンダー「${shared.summary}」を読めました。祝日（60日以内）：${holidays.map(h => h.date + " " + h.name).join("、") || "なし"}`);
}

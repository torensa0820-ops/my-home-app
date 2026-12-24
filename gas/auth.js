// =========================================================
// 合言葉：Web アプリへのリクエストに付いた合言葉を確かめる（doGet / doPost から、シートに触る前に呼ぶ）
// 合言葉はスクリプトプロパティにだけ置く。コード・README・ログには書かない
//   APP_KEY          … 合言葉（20文字以上のランダムな文字列）
//   APP_KEY_REQUIRED … on で必須にする。空か off の間は、合言葉のないリクエストも通す（切り替えの間だけ使う）
// =========================================================

const APP_KEY_PROP = "APP_KEY";
const APP_KEY_REQUIRED_PROP = "APP_KEY_REQUIRED";
const APP_KEY_MIN_LENGTH = 20; // これより短いと debugAppKey で知らせる

function appKeySettings() {
  const props = PropertiesService.getScriptProperties();
  const mode = String(props.getProperty(APP_KEY_REQUIRED_PROP) || "").trim().toLowerCase();
  return {
    key: String(props.getProperty(APP_KEY_PROP) || "").trim(),
    required: mode !== "" && mode !== "off", // 書き間違い（yes など）は必須として扱う
  };
}

// 通してよければ ""。だめなら理由（missing：付いていない / wrong：違う / unset：必須なのに GAS に合言葉がない）
// 必須でない間も、付いてきた合言葉が違えば断る（必須にする前に、入れ間違いに気づけるように）
function appKeyProblem(given, settings) {
  const key = typeof given === "string" ? given.trim() : "";
  if (!settings.key) return settings.required ? "unset" : "";
  if (!key) return settings.required ? "missing" : "";
  return key === settings.key ? "" : "wrong";
}

// 断るときの文。missing は、合言葉を送らない古い画面にもそのまま出る
const APP_KEY_MESSAGES = {
  missing: "合言葉が必要です。右上の再読み込みボタンを押して、最新の画面で合言葉を入れてください",
  wrong: "合言葉が違います",
  unset: "GAS に合言葉が設定されていません",
};

function appKeyError(problem) {
  return { status: "error", auth: problem, message: APP_KEY_MESSAGES[problem] };
}

// 手動で実行：今の設定をログに出す（合言葉そのものは出さない）
function debugAppKey() {
  const s = appKeySettings();
  console.log("合言葉：" + (s.key ? "設定済み（" + s.key.length + "文字）" : "未設定"));
  if (s.key && s.key.length < APP_KEY_MIN_LENGTH) console.log("短すぎます。" + APP_KEY_MIN_LENGTH + "文字以上にしてください");
  console.log("必須：" + (s.required ? "はい（合言葉のないリクエストは断る）" : "いいえ（合言葉のないリクエストも通す）"));
  if (s.required && !s.key) console.log("合言葉が未設定なので、すべてのリクエストを断っています");
}

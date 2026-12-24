// =========================================================
// 合言葉：Web アプリへのリクエストに付いた合言葉を確かめる（doPost から、シートに触る前に呼ぶ）
// 合言葉はスクリプトプロパティにだけ置く。コード・README・ログには書かない
//   APP_KEY … 合言葉（20文字以上のランダムな文字列）。空なら、すべてのリクエストを断る
// =========================================================

const APP_KEY_PROP = "APP_KEY";
const APP_KEY_MIN_LENGTH = 20; // これより短いと debugAppKey で知らせる

function savedAppKey() {
  return String(PropertiesService.getScriptProperties().getProperty(APP_KEY_PROP) || "").trim();
}

// 通してよければ ""。だめなら理由（missing：付いていない / wrong：違う / unset：GAS に合言葉がない）
function appKeyProblem(given) {
  const saved = savedAppKey();
  if (!saved) return "unset";
  const key = typeof given === "string" ? given.trim() : "";
  if (!key) return "missing";
  return key === saved ? "" : "wrong";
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
  const key = savedAppKey();
  console.log("合言葉：" + (key ? "設定済み（" + key.length + "文字）" : "未設定（すべてのリクエストを断っています）"));
  if (key && key.length < APP_KEY_MIN_LENGTH) console.log("短すぎます。" + APP_KEY_MIN_LENGTH + "文字以上にしてください");
}

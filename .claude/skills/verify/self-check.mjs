// verify が本当に間違いを見つけるかを確かめる：node .claude/skills/verify/self-check.mjs
// アプリの一時コピーをわざと壊し、狙った確認が失敗することを見る（元のファイルには触れない）
// テストや画面の確認の仕組みを変えたときに動かす。ふだんの確認では不要
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { REPO_ROOT, SKILL_DIR } from './lib/app-root.mjs';

const chore = ['--test', '--test-reporter=spec', path.join(SKILL_DIR, 'tests/chore-rule.test.mjs')];
const shared = ['--test', '--test-reporter=spec', path.join(SKILL_DIR, 'tests/shared.test.mjs')];
const mealGas = ['--test', '--test-reporter=spec', path.join(SKILL_DIR, 'tests/meal.test.mjs')];
const widgetGas = ['--test', '--test-reporter=spec', path.join(SKILL_DIR, 'tests/widget-queue.test.mjs')];
const conflictGas = ['--test', '--test-reporter=spec', path.join(SKILL_DIR, 'tests/conflict.test.mjs')];
const only = name => [path.join(SKILL_DIR, 'screen.mjs'), `--only=${name}`];
const screen = [path.join(SKILL_DIR, 'screen.mjs'), '--only=4つのタブ'];
const mealScreen = [path.join(SKILL_DIR, 'screen.mjs'), '--only=献立の確認'];
// expect：出力の「✗／✖」の行に含まれるはずの文字（null なら、壊さずに成功すること）
const CASES = [
  { name: '壊さないコピーは成功する', args: chore, expect: null },
  { name: '月末の計算（31日のない月）', args: chore, file: 'gas/chore-rule.js', from: 'Math.min(day, last)', to: 'day', expect: '毎月31日：2月は末日' },
  { name: '月の最後の日の計算', args: chore, file: 'gas/chore-rule.js', from: 'd.getMonth() + 1, 0).getDate()', to: 'd.getMonth() + 1, 0).getDate() - 1', expect: '毎月末日：うるう年' },
  { name: '買う目安の判定', args: shared, file: 'gas/shared.js', from: 'g.total <= g.reorderAt', to: 'g.total < g.reorderAt', expect: '合計が目安と同じ' },
  { name: '一覧が空になる', args: screen, file: 'js/stock.js', from: 'const all = groupStock();', to: 'const all = [];', expect: '在庫（食品）：偽のデータが一覧に出ている' },
  { name: 'JavaScript のエラー', args: screen, file: 'js/app-key.js', from: '\ndrawAppKey();', to: '\ndrawAppKey();\nsetTimeout(()=>noSuchFunction());', expect: 'JavaScript のエラーがない' },
  { name: '差し替えから漏れた GAS への通信', args: screen, file: 'js/main.js', from: '\nrenderThumb();\n', to: "\nrenderThumb();\nfetch(GAS_URL + '?action=getAll').catch(()=>{});\n", expect: '差し替えから漏れた通信がない' },
  { name: '献立の日がシートに届かない', args: mealScreen, file: 'js/meal.js', from: 'mealSet(m, {...extra, date, status:MEAL_PLANNED},', to: 'mealSet(m, {...extra, status:MEAL_PLANNED},', expect: '日を選ぶ：date と status が送られる' },
  { name: '献立の取り消しが効かない', args: mealScreen, file: 'js/meal.js', from: '    Object.assign(x, prev);\n', to: '    return;\n', expect: '取り消す：確認待ちに戻り' },
  { name: '献立の、ほかの端末の変更を上書きする', args: mealGas, file: 'gas/meal.js', from: 'throw new Error(MEAL_CONFLICT);', to: ';', expect: '2人が続けて押したとき' },
  { name: 'ウィジェットの依頼を、待たずに処理する', args: widgetGas, file: 'gas/widget-queue.js', from: '< WIDGET_QUEUE_WAIT_MS', to: '< 0', expect: 'done が60秒前' },
  { name: 'ウィジェットの依頼を、二重に完了にする', args: widgetGas, file: 'gas/widget-queue.js', from: 'receiptTime(item.lastDone) > requested', to: 'false', expect: '対象外：行がない・完了や削除の済んだ行・依頼のあとに完了' },
  { name: 'ウィジェットの依頼の結果を、ずれた行に書く', args: widgetGas, file: 'gas/widget-queue.js', from: '!== o._key', to: '=== null', expect: '書く前に行がずれて' },
  { name: 'ウィジェットの依頼で、完了済みのくり返しをもう1回進める', args: widgetGas, file: 'gas/widget-queue.js', from: 'widgetQueueDay(receiptTime(item.nextDue)) > widgetQueueDay(requested)', to: 'false', expect: '依頼の前にアプリで完了' },
  { name: '在庫の編集で、触っていない個数を上書きする', args: conflictGas, file: 'gas/stock.js', from: 'if (!keepsStock(lot)) row', to: 'row', expect: '個数を変えていなければ' },
  { name: '在庫の編集で、変わった個数を断らない', args: conflictGas, file: 'gas/stock.js', from: 'if (stockMoved || ', to: 'if (', expect: '個数を変えたら断り' },
  { name: 'くり返しを、古い画面から2回完了にする', args: conflictGas, file: 'gas/reminder.js', from: '!reminderSameTime(data.lastDoneWas, found.lastDone)', to: 'false', expect: '同じ古い画面から続けて完了' },
  { name: '在庫の編集が、＋−より先に届く', args: only('在庫の編集のぶつかり'), file: 'js/stock.js', from: 'flushBumps().then(()=>postToGas({', to: 'Promise.resolve().then(()=>postToGas({', expect: '＋を押してすぐ' },
  { name: '編集シートの行が、読み直しで一覧から外れる', args: only('遅い読み込みと編集'), file: 'js/reminder.js', from: 'Object.assign(byId.get(String(x.id)) || {}, x)', to: 'x', expect: 'リストの編集：シートを開いている間に読み直しても' },
  { name: 'タブバーが、下の余白からのスワイプに反応する', args: only('スワイプ'), file: 'js/main.js', from: 'if(e.clientY >= tabButtons[0].getBoundingClientRect().bottom) return;', to: '', expect: '下の余白から始まったスワイプ' },
  { name: 'タブバーが、上へのスワイプに反応する', args: only('スワイプ'), file: 'js/main.js', from: 'up >= TAB_SWIPE_UP', to: 'false', expect: 'ボタンから上へのスワイプ' },
  { name: '取り消したハイライトが揺れる', args: only('スワイプ'), file: 'js/main.js', from: 'thumb.calm = calm;', to: 'thumb.calm = false;', expect: '行き過ぎずに' },
  { name: '古い読み込みの返事で上書きする', args: only('遅い読み込みと完了'), file: 'js/common.js', from: 'if(mine.ver === ver)', to: 'if(true)', expect: '画面が戻らない' },
];

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'kurashilog-selfcheck-'));
async function runCase(c, i) {
  const root = path.join(temp, String(i), 'app');
  for (const f of ['index.html', 'apple-touch-icon.png', 'js', 'css', 'gas']) fs.cpSync(path.join(REPO_ROOT, f), path.join(root, f), { recursive: true });
  if (c.file) {
    const file = path.join(root, c.file);
    const src = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
    if (!src.includes(c.from)) return { ...c, ok: false, why: `${c.file} に壊す場所が見つかりません（コードが変わったら self-check.mjs も直す）` };
    fs.writeFileSync(file, src.replace(c.from, () => c.to));
  }
  const env = { ...process.env, TZ: 'Asia/Tokyo', VERIFY_ROOT: root, VERIFY_OUTPUT: path.join(temp, String(i), 'output') };
  const { code, out } = await new Promise(done => {
    const p = spawn(process.execPath, c.args, { env });
    let out = '';
    p.stdout.setEncoding('utf8').on('data', d => { out += d; });
    p.stderr.setEncoding('utf8').on('data', d => { out += d; });
    p.on('close', code => done({ code, out }));
  });
  const caught = c.expect && out.split('\n').some(l => /^\s*[✗✖]/.test(l) && l.includes(c.expect));
  const ok = c.expect === null ? code === 0 : code !== 0 && !!caught;
  return { ...c, ok, why: ok ? '' : `終了コード ${code}\n${out}` };
}

let results;
const nameHas = process.argv.find(a => a.startsWith('--only='))?.slice(7); // --only=文字 なら、名前にその文字を含むものだけ
try { results = await Promise.all(CASES.filter(c => !nameHas || c.name.includes(nameHas)).map(runCase)); }
finally { fs.rmSync(temp, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 }); }
for (const r of results) console.log(`${r.ok ? '✓' : '✗'} ${r.name}${r.expect && r.ok ? ` → 「${r.expect}」が失敗した` : ''}${r.why ? '\n' + r.why : ''}`);
process.exitCode = results.every(r => r.ok) ? 0 : 1;

// 画面の確認：偽のデータで index.html を開き、4つのタブと、取得に失敗したときの表示を確かめる
// 本番の GAS には一切通信しない（GAS_URL への通信は偽の返事に差し替え、それ以外の通信は止めて失敗にする）
import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'node:fs';
import path from 'node:path';
import { APP_ROOT, OUTPUT_DIR } from './lib/app-root.mjs';
import { launch, sleep } from './lib/browser.mjs';
import { DUMMY_KEY, NOW, fakeRead } from './lib/fixtures.mjs';

const ORIGIN = 'https://kurashilog.test'; // 実在しない場所。ファイルは route() が手元から返す
const SIZE = { width: 390, height: 844 }; // iPhone の幅
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png' };
const GAS_URL = fs.readFileSync(path.join(APP_ROOT, 'js/common.js'), 'utf8').match(/const GAS_URL = "([^"]+)"/)?.[1];
if (!GAS_URL) throw new Error('js/common.js に GAS_URL が見つかりません（書き方が変わったら screen.mjs も直す）');

const results = []; // {scene, name, ok, detail}
const scene = new AsyncLocalStorage(); // いまどの場面を動かしているか（同時に進めるので、結果は場面ごとに並べ直す）
const notes = new Set();
function check(name, ok, detail = '') { results.push({ scene: scene.getStore(), name, ok, detail }); }

// 大文字・小文字の違いも「ない」とする（Windows では開けても GitHub Pages では開けないため）
function exactFile(rel) {
  let dir = APP_ROOT;
  const parts = rel.split('/');
  for (const p of parts) {
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory() || !fs.readdirSync(dir).includes(p)) return null;
    dir = path.join(dir, p);
  }
  return fs.statSync(dir).isFile() ? dir : null;
}

const FAILURES = {
  gas: { status: 'error', message: '確認用のエラーです', retry: true }, // GAS の中で起きたエラー（画面は再試行する）
  html: '<!DOCTYPE html><title>Error</title><p>確認用のエラーページ</p>', // GAS がエラーのページを返したとき
};

// 新しいページで画面を開く。mode：'ok' ＝偽のデータを返す ／ 'gas'・'html'・'network' ＝失敗させる（途中で変えられる）
async function openApp(browser, mode) {
  const app = { mode, reads: [], problems: [] };
  const json = v => ({ type: 'application/json; charset=utf-8', body: JSON.stringify(v) });
  const route = ({ url, method, body }) => {
    if (url.origin === ORIGIN) {
      const rel = decodeURIComponent(url.pathname).slice(1) || 'index.html';
      if (rel === 'favicon.ico') return { status: 204, type: 'image/png', body: '' };
      const file = exactFile(rel);
      if (file) return { type: TYPES[path.extname(file)] || 'application/octet-stream', body: fs.readFileSync(file) };
      app.problems.push(`ファイルがありません：${rel}`);
      return { status: 404, type: 'text/plain', body: 'not found' };
    }
    if (url.href !== GAS_URL || method !== 'POST') {
      app.problems.push(`差し替えていない通信を止めました：${method} ${url.origin}${url.pathname}`);
      return 'fail';
    }
    let p;
    try { p = JSON.parse(body); } catch { p = {}; }
    if (p.key !== DUMMY_KEY) app.problems.push('偽の合言葉が付いていない通信がありました');
    const data = p.type === 'get' ? fakeRead(p) : undefined;
    if (data === undefined) {
      app.problems.push(`予定していない GAS への通信を止めました：type=${p.type} action=${p.action}`);
      return 'fail';
    }
    app.reads.push(p.action);
    if (app.mode === 'ok') return json(data);
    if (app.mode === 'network') return 'fail';
    if (app.mode === 'html') return { type: 'text/html; charset=utf-8', body: FAILURES.html };
    return json(FAILURES.gas);
  };
  const initScript = `(() => {
    const Real = Date, shift = Real.parse(${JSON.stringify(NOW)}) - Real.now();
    window.Date = class Date extends Real {
      constructor(...a) { if (a.length) super(...a); else super(Real.now() + shift); }
      static now() { return Real.now() + shift; }
    };
    localStorage.setItem('kurashilog.appKey', ${JSON.stringify(DUMMY_KEY)});
  })();`;
  app.page = await browser.newPage({ ...SIZE, route, initScript });
  await app.page.goto(ORIGIN + '/');
  return app;
}

const panelText = tab => document.getElementById(tab + '-panel').innerText;
const hasTexts = (tab, texts) => { const p = document.getElementById(tab + '-panel'); return !!p && texts.every(t => p.innerText.includes(t)); };

// 出るまで待って、出ていないものを報告する
async function expectTexts(app, name, tab, texts, timeoutMs) {
  const ok = await app.page.waitFor(hasTexts, [tab, texts], timeoutMs);
  let detail = '';
  if (!ok) {
    const shown = await app.page.eval(panelText, tab).catch(() => '（パネルがありません）');
    detail = `出ていない：${texts.filter(t => !shown.includes(t)).join(' ／ ')}\n    画面の文字：${shown.replace(/\s+/g, ' ').slice(0, 200) || '（空）'}`;
  }
  check(name, ok, detail);
}

// active なパネルの中の、selector に合って text を含む要素の真ん中を押す
async function click(app, selector, text = '') {
  const pos = await app.page.eval((sel, t) => {
    const el = [...document.querySelectorAll(sel)].find(e => e.textContent.includes(t) && e.getClientRects().length);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }, selector, text);
  if (!pos) return false;
  await app.page.clickAt(pos);
  return true;
}
// 画面の動きが止まるまで待つ
async function settle(app) {
  await sleep(600);
  await app.page.waitFor(() => !document.querySelector('.tab-leaving') && document.getAnimations().every(a => a.playState !== 'running'), [], 3000);
}
// タブバーを押して切り替える（在庫は最初から開いている）
async function openTab(app, tab) {
  await click(app, `nav.tabbar button[data-tab="${tab}"]`);
  await app.page.waitFor(t => document.getElementById(t + '-panel').classList.contains('active'), [tab], 3000);
  await settle(app);
}

async function shoot(app, file) {
  await settle(app);
  await app.page.screenshot(path.join(OUTPUT_DIR, file));
}

// どの画面でも確かめること（重ねて開いた画面があれば、いちばん上だけを見る。下の画面は左にずれて隠れている）：パネルが画面にちょうど収まる・右にはみ出した要素がない・失敗やエラーの表示がない
async function checkLayout(app, name, tab) {
  const r = await app.page.eval(t => {
    const panel = document.getElementById(t + '-panel'), box = panel.getBoundingClientRect();
    const scrolls = el => { for (let p = el.parentElement; p && p !== panel; p = p.parentElement) if (['auto', 'scroll'].includes(getComputedStyle(p).overflowX) && p.matches('.cat-tabs, .filter-chips')) return true; return false; };
    const top = [...panel.querySelectorAll('.nav-page')].pop() || panel;
    const out = [top, ...top.querySelectorAll('*')].filter(el => {
      const b = el.getBoundingClientRect();
      return b.width && b.height && (b.right > innerWidth + 1 || b.left < -1) && !scrolls(el);
    }).map(el => `${el.tagName.toLowerCase()}.${String(el.getAttribute('class') || '')}「${el.textContent.trim().slice(0, 20)}」`);
    const toast = document.getElementById('toast');
    return {
      placed: panel.classList.contains('active') && Math.abs(box.left) < 1 && Math.abs(box.width - innerWidth) < 1 && box.height > 300,
      out: out.slice(0, 5),
      toast: toast.classList.contains('show') && toast.dataset.kind === 'error' ? toast.innerText : '',
    };
  }, tab);
  check(`${name}：画面に収まっている`, r.placed && !r.out.length, r.placed ? `はみ出し：${r.out.join('、')}` : 'パネルが画面の位置に出ていません');
  check(`${name}：エラーの知らせが出ていない`, !r.toast, r.toast);
}
const NG = ['読み込みに失敗しました', '読めませんでした', '読み込み中'];
async function checkTab(app, name, tab, texts, file) {
  await expectTexts(app, `${name}：偽のデータが一覧に出ている`, tab, texts);
  const shown = await app.page.eval(panelText, tab).catch(() => '');
  check(`${name}：読み込みの失敗や「読み込み中」が残っていない`, !NG.some(t => shown.includes(t)), NG.filter(t => shown.includes(t)).join('、'));
  await checkLayout(app, name, tab);
  await shoot(app, file);
}
function checkClean(app, name) {
  check(`${name}：JavaScript のエラーがない`, !app.page.errors.length, app.page.errors.join('\n    '));
  check(`${name}：差し替えから漏れた通信がない`, !app.problems.length, [...new Set(app.problems)].join('\n    '));
}

// ---------- 4つのタブ ----------
async function tabs(browser) {
  const app = await openApp(browser, 'ok');
  await app.page.waitFor(() => document.readyState === 'complete', [], 20000);

  await checkTab(app, '在庫', 'stock', ['見本クラッカー', '見本の水', '見本スポンジ', '見本ランプ', '期限 1/11', '2L', '買う物', '型番 MIHON-100', '確認待ち 1件'], '1-stock.png');
  await openTab(app, 'coupon');
  await checkTab(app, 'クーポン', 'coupon', ['クーポン（3枚）', '見本100円引き', '明日まで', '見本ポイントデー', '毎月9・19・29日（今日）', '見本しおりプレゼント', '1/20から', '候補が1件'], '2-coupon.png');

  await openTab(app, 'todo');
  await checkTab(app, 'やること', 'todo', ['見本の家事', '期限切れ1件・今日1件', '見本の用事', '次は1/15（金）'], '3-todo.png');
  await click(app, '#todo-panel .todo-card', '見本の家事');
  await settle(app);
  await checkTab(app, 'やること（リストの中）', 'todo', ['見本の床そうじ', '今日', '見本のフィルター交換', '3日遅れ（1/6（水））', '見本のごみ出し', '1/13（水） 8:00', 'とても長い名前を付けた見本のやること'], '3-todo-list.png');

  await openTab(app, 'cal');
  await checkTab(app, '予定', 'cal', ['2027年1月', '見本の旅行', '見本会', '見本記念日', '見本の書類を出す', '元日'], '4-cal.png');
  await click(app, '#cal-panel .cal-cell.today');
  await settle(app);
  await checkTab(app, '予定（週の一覧）', 'cal', ['名前が長くて週の一覧で折り返す見本の打ち合わせの予定', '13:00', '見本会', '見本の旅行（〜1/7）'], '4-cal-week.png');

  checkClean(app, '4つのタブ');
  const font = await app.page.eval(() => [...document.fonts].some(f => f.status === 'loaded'));
  if (!font) notes.add('! Google Fonts を読めなかったので、スクリーンショットは代わりのフォントです（文字の幅が実際と少し違います）');
  await app.page.close();
}

// ---------- 取得に失敗したとき ----------
const RETRY = 'もう一度読み込む';
async function failures(browser) {
  const app = await openApp(browser, 'gas');
  const cases = [
    ['在庫', 'stock', '読み込みに失敗しました', '見本クラッカー'],
    ['クーポン', 'coupon', '読み込みに失敗しました', '見本100円引き'],
    ['やること', 'todo', '読み込みに失敗しました', '見本の家事'],
    ['予定', 'cal', '予定を読めませんでした', '見本の旅行'],
  ];
  for (const [name, tab, message, item] of cases) {
    app.mode = 'gas';
    if (tab !== 'stock') await openTab(app, tab);
    // 画面は 1.5秒・3秒 待って再試行してから失敗を出すので、長めに待つ
    await expectTexts(app, `${name}：取得の失敗の理由とボタンが出る`, tab, [message, '確認用のエラーです', RETRY], 15000);
    if (tab === 'stock') await shoot(app, '5-error.png');
    app.mode = 'ok';
    const before = app.reads.length;
    const clicked = await click(app, `#${tab}-panel button`, RETRY);
    const shown = clicked && await app.page.waitFor(hasTexts, [tab, [item]], 10000);
    check(`${name}：「${RETRY}」で一覧が出る`, shown && app.reads.length > before, clicked ? `「${item}」が出ませんでした` : 'ボタンがありません');
  }
  checkClean(app, '取得の失敗');
  await app.page.close();
}
async function failureReason(browser, mode, name, reason) {
  const app = await openApp(browser, mode);
  await expectTexts(app, `${name}：理由とボタンが出る`, 'stock', ['読み込みに失敗しました', reason, RETRY], 15000);
  checkClean(app, name);
  await app.page.close();
}

fs.rmSync(OUTPUT_DIR, { recursive: true, force: true }); // 前回の画像を残さない（古い画像を見て判断しないように）
fs.mkdirSync(OUTPUT_DIR, { recursive: true });
// 場面ごとに別のページ（保存領域も別）で動かすので、同時に進めてよい。--tabs-only なら4つのタブだけ
const scenes = [
  ['4つのタブ', tabs],
  ['取得の失敗', failures],
  ['通信エラー', b => failureReason(b, 'network', '通信エラー', '通信エラー')],
  ['エラーのページ', b => failureReason(b, 'html', 'GAS がエラーのページを返したとき', '確認用のエラーページ')],
].slice(0, process.argv.includes('--tabs-only') ? 1 : undefined);
let browser;
try {
  browser = await launch();
  await Promise.all(scenes.map(([name, run]) => scene.run(name, () => run(browser).catch(e => check(`${name}：最後まで動かせた`, false, e.stack)))));
} catch (e) {
  check('Edge を動かせた', false, e.stack);
} finally {
  await browser?.close();
}
const order = r => scenes.findIndex(([name]) => name === r.scene);
for (const { name, ok, detail } of results.sort((a, b) => order(a) - order(b))) console.log(`${ok ? '✓' : '✗'} ${name}${ok || !detail ? '' : `\n    ${detail}`}`);
notes.forEach(n => console.log(n));
const failed = results.filter(r => !r.ok).length;
console.log(`\n画面の確認：${results.length}件中 ${failed ? `${failed}件失敗` : 'すべて成功'}\nスクリーンショット：${path.relative(process.cwd(), OUTPUT_DIR) || '.'}`);
process.exitCode = failed ? 1 : 0;

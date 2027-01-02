// 画面の確認：偽のデータで index.html を開き、4つのタブと、取得に失敗したときの表示を確かめる
// 本番の GAS には一切通信しない（GAS_URL への通信は偽の返事に差し替え、それ以外の通信は止めて失敗にする）
import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'node:fs';
import path from 'node:path';
import { APP_ROOT, OUTPUT_DIR } from './lib/app-root.mjs';
import { launch, sleep } from './lib/browser.mjs';
import { DUMMY_KEY, NOW, createBackend, lot, meal } from './lib/fixtures.mjs';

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
// backend：偽の GAS（lib/fixtures.mjs）。patch：起動時の返事（getAll）を変える関数
async function openApp(browser, mode, { backend = createBackend(), patch = d => d, size = SIZE } = {}) {
  const app = { mode, reads: [], writes: [], problems: [], backend, delay: {}, waiting: {} }; // delay：{action: ミリ秒} ＝その取得の返事を遅らせる（中身は、届いたときのもの）。waiting：遅らせている数
  const json = v => ({ type: 'application/json; charset=utf-8', body: JSON.stringify(v) });
  const route = async ({ url, method, body }) => {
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
    let data = p.type === 'get' ? backend.read(p) : app.mode === 'ok' ? backend.write(p) : null;
    if (p.action === 'getAll') data = patch(data);
    if (data === undefined) {
      app.problems.push(`予定していない GAS への通信を止めました：type=${p.type} action=${p.action}`);
      return 'fail';
    }
    if (p.type === 'get') app.reads.push(p.action); else app.writes.push(p);
    if (app.mode === 'ok') {
      const res = json(data), a = p.action, ms = app.delay[a];
      if (ms) { app.waiting[a] = (app.waiting[a] || 0) + 1; await sleep(ms); app.waiting[a]--; }
      return res;
    }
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
  app.page = await browser.newPage({ ...size, route, initScript });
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
// タブバーを押して切り替える（きょうは最初から開いている）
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
    const scrolls = el => { for (let p = el.parentElement; p && p !== panel; p = p.parentElement) if (['auto', 'scroll'].includes(getComputedStyle(p).overflowX) && p.matches('.x-scroll, .meal-days')) return true; return false; };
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

// 開いているシートも、画面に収まっているかを見て撮る
async function checkSheet(app, name, texts, file) {
  await expectShown(app, `${name}：シートが開く`, '#tm-backdrop.show .sheet', texts);
  await settle(app);
  const out = await app.page.eval(() => {
    const sheet = document.querySelector('#tm-backdrop .sheet');
    return [...sheet.querySelectorAll('*')].filter(e => { const b = e.getBoundingClientRect(); return b.width && b.height && (b.right > innerWidth + 1 || b.left < -1) && !e.closest('.x-scroll, .meal-days, .photo-input'); })
      .map(e => `${e.tagName.toLowerCase()}.${String(e.getAttribute('class') || '')}「${e.textContent.trim().slice(0, 20)}」`).slice(0, 5);
  });
  const hidden = await app.page.eval(() => { const b = document.getElementById('tm-body'); return document.querySelector('#tm-backdrop .sheet').offsetHeight < innerHeight * .7 && b.scrollHeight > b.clientHeight + 1; });
  check(`${name}：低いシートは、中身が全部見える高さになる`, !hidden);
  check(`${name}：シートが画面に収まっている`, !out.length, out.join('、'));
  if (file) await shoot(app, file);
}
async function expectShown(app, name, sel, texts, on = true) {
  const ok = await app.page.waitFor((s, ts, on) => { const e = document.querySelector(s); return !!e && ts.every(t => (e.innerText + [...e.querySelectorAll('input')].map(i => i.value).join('\n')).includes(t) === on); }, [sel, texts, on], 4000);
  check(name, ok, ok ? '' : (await app.page.eval(s => document.querySelector(s)?.innerText.replace(/\s+/g, ' ').slice(0, 300) ?? '（要素がありません）', sel)));
}
const TAB_SEL = { today: '#today-panel', shop: '#shop-panel', cal: '#cal-panel', stock: '#stock-panel' };

// ---------- 4つのタブ ----------
async function tabs(browser) {
  const app = await openApp(browser, 'ok');
  await app.page.waitFor(() => document.readyState === 'complete', [], 20000);

  await checkTab(app, 'きょう', 'today', ['1月9日 土曜', '今日の夕飯', '確認待ち 4件', '献立2・在庫1・クーポン1', '見本の床そうじ', '見本のフィルター交換', '3日遅れ', '期限なし 1件', '13:00', '見本会', '見本記念日', '見本100円引き', '明日まで', '見本ポイントデー', '見本クラッカー 3個', '期限 1/11'], '1-today.png');
  const folded = await app.page.eval(() => document.getElementById('today-panel').innerText);
  check('きょう：期限なしは、最初はたたんである', !folded.includes('とても長い名前を付けた見本のやること'));
  await tap(app, '#today-panel summary', '期限なし');
  await checkTab(app, 'きょう（期限なしを開く）', 'today', ['とても長い名前を付けた見本のやること'], '1-today-nodue.png');
  await tap(app, '#today-panel .text-btn', 'すべて見る');
  await settle(app);
  await checkTab(app, 'やること', 'today', ['見本の床そうじ', '今日', '見本のフィルター交換', '3日遅れ（1/6（水））', '見本のごみ出し', '1/13（水） 8:00', 'とても長い名前を付けた見本のやること', '見本の書類を出す', '期限なし', '今後の予定'], '1-todo.png');
  await tap(app, '#today-panel .todo-filter .chip', '見本の用事');
  await expectShown(app, 'やること：リストで絞り込める', '.todo-all', ['見本の床そうじ'], false);

  await openTab(app, 'shop');
  await checkTab(app, '買い物', 'shop', ['見本の買い物', 'みほんスーパー', '見本スポンジ', '100円', '1000円以上の買い物で1回だけ使える', '明日まで', '残り 1件'], '2-shop.png');
  const single = await app.page.eval(() => document.querySelector('#shop-panel .ticket').innerText);
  check('買い物：店が1つのリストには店名が付かない', !single.includes('みほんマート'), single);
  await tap(app, '#shop-panel .store-tab', 'みほんスーパー');
  await expectShown(app, '買い物：店が2つ以上のリストでは、券に店名が付く', '#shop-panel .ticket', ['みほんマート']);
  await expectShown(app, '買い物：割引の数字を大きく出す', '#shop-panel .tickets', ['10%', 'オフ', '見本の日用品から1点']);
  await shoot(app, '2-shop-stores.png');
  await tap(app, '#shop-panel .head-link', '全クーポン');
  await settle(app);
  await checkTab(app, 'クーポン', 'shop', ['みほんマート', '100円', '明日まで', '見本ポイントデー', '毎月9・19・29日', '見本しおりプレゼント', '1/20から', '不要'], '2-coupon.png');
  check('クーポン：候補はまだ出さない', !(await app.page.eval(panelText, 'shop')).includes('候補の見本クーポン'));

  await openTab(app, 'cal');
  await checkTab(app, '予定', 'cal', ['2027年1月', '見本会', '13:00', '見本記念日', '見本の床そうじ', '名前が長くて折り返すかを確かめる', '＋ 夕飯', '成人の日'], '3-cal.png');
  const dots = await app.page.eval(() => [...document.querySelectorAll('.cal-cell')].filter(c => c.querySelector('.cal-dot.on')).map(c => c.dataset.k));
  check('予定（月）：予定・やることのある日に点が出る', ['2027-01-05', '2027-01-07', '2027-01-09', '2027-01-15', '2027-01-31'].every(k => dots.includes(k)) && !dots.includes('2027-01-04'), dots.join());
  await tap(app, '.cal-cell[data-k="2027-01-05"]');
  await settle(app);
  await expectShown(app, '予定：マスのタップで、その日の行が一番上に出る', '.cal-row[data-k="2027-01-05"]', ['見本の旅行（〜1/7）']);
  check('予定：選んだ日が一番上にある', await topDay(app) === '2027-01-05', await topDay(app));
  await tap(app, '.cal-nav[aria-label="次の月"]');
  await settle(app);
  check('予定：次の月に動く', (await app.page.eval(panelText, 'cal')).includes('2027年2月') && await topDay(app) === '2027-02-01', await topDay(app));
  await shoot(app, '3-cal-next.png');
  await tap(app, '.cal-today');
  await settle(app);
  check('予定：「今日」で今日に戻る', (await app.page.eval(panelText, 'cal')).includes('2027年1月') && await topDay(app) === '2027-01-09', await topDay(app));
  await scrollToDay(app, '2027-01-10');
  await shoot(app, '3-cal-list.png');

  await openTab(app, 'stock');
  await checkTab(app, '在庫（⚠️）', 'stock', ['少ない', '見本スポンジ', '期限が近い', '見本クラッカー', '期限 1/11'], '4-stock.png');
  await tap(app, '.stock-seg button', '食品');
  await checkTab(app, '在庫（食品）', 'stock', ['見本クラッカー', '見本の水', '2L', '計 8', '1個以下で買う'], '4-stock-food.png');
  await tap(app, '.stock-seg button', '日用品');
  await checkTab(app, '在庫（日用品）', 'stock', ['見本スポンジ', '長い名前の確認に使う', '買い物リストに入れる'], '4-stock-daily.png');
  await tap(app, '.stock-seg button', 'ほか');
  await checkTab(app, '在庫（ほか）', 'stock', ['家具・家電', '見本ランプ', '型番 MIHON-100', '未分類', '見本の電池'], '4-stock-other.png');

  checkClean(app, '4つのタブ');
  const font = await app.page.eval(() => [...document.fonts].some(f => f.status === 'loaded'));
  if (!font) notes.add('! Google Fonts を読めなかったので、スクリーンショットは代わりのフォントです（文字の幅が実際と少し違います）');
  await app.page.close();
}

// ---------- 献立 ----------
// 見えていなければスクロールしてから、selector に合って text を含む要素を押す
async function tap(app, selector, text = '') {
  const pos = await app.page.eval((sel, t) => {
    const el = [...document.querySelectorAll(sel)].find(e => e.textContent.includes(t) && e.getClientRects().length && !e.disabled);
    if (!el) return null;
    const r0 = el.getBoundingClientRect();
    const hit = r => { const e = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return e && el.contains(e); };
    if (!hit(r0)) el.scrollIntoView({ block: 'center', inline: 'center' });
    const r = el.getBoundingClientRect();
    return hit(r) ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null;
  }, selector, text);
  if (!pos) { check(`押せる：${selector}「${text}」`, false, '見つからないか、ほかの物に隠れています'); return; }
  await app.page.clickAt(pos);
  await sleep(450); // シートの開け閉めの動き
}
const LIST = '.cal-page .page-body';
const scrollToDay = async (app, k) => { await app.page.eval((s, k) => { document.querySelector(s).scrollTop = document.querySelector(`.cal-row[data-k="${k}"]`).offsetTop; }, LIST, k); await sleep(200); };
const topDay = app => app.page.eval(s => { const top = document.querySelector(s).getBoundingClientRect().top; return [...document.querySelectorAll('.cal-row')].find(r => r.getBoundingClientRect().bottom > top + 2).dataset.k; }, LIST);
const dayText = (app, k) => app.page.eval(k => document.querySelector(`.cal-row[data-k="${k}"]`).textContent, k);
// その日の夕飯の欄に text が出ているか（予定タブが後ろにあっても見られるよう textContent を使う）
const hasDay = (app, k, text, on = true) => app.page.waitFor((k, t, on) => document.querySelector(`.cal-row[data-k="${k}"] .cal-meals`).textContent.includes(t) === on, [k, text, on], 3000);
const noDinner = (app, k) => app.page.waitFor(k => !document.querySelector(`.cal-row[data-k="${k}"] .dinner`), [k], 3000);
const banner = app => app.page.eval(() => document.querySelector('.inbox-btn')?.textContent || '');
const sheetTitle = app => app.page.eval(() => document.getElementById('tm-backdrop').classList.contains('show') ? document.getElementById('tm-title').textContent : '');
const shownText = (app, sel, text) => app.page.waitFor((s, t) => [...document.querySelectorAll(s)].some(e => e.innerText.includes(t)), [sel, text], 4000);
const undoText = app => app.page.eval(() => { const b = document.getElementById('undo-bar'); return b.classList.contains('show') ? b.innerText : ''; });
const mealRow = (app, title) => app.backend.rows('献立').filter(r => r.title === title);
const fill = (app, sel, value) => app.page.eval((s, v) => { const e = document.querySelector(s); e.value = v; ['input', 'change'].forEach(t => e.dispatchEvent(new Event(t, { bubbles: true }))); }, sel, value);
const settled = app => app.page.waitFor(() => !meal.ops, [], 5000);
async function openMeals(browser, meals, rules = []) {
  const app = await openApp(browser, 'ok', { backend: createBackend({ meals, rules }) });
  await app.page.waitFor(() => document.readyState === 'complete' && !!document.querySelector('.inbox-btn'), [], 20000);
  return app;
}
// 予定タブの、夕飯の並ぶ一覧まで進める
async function openWeek(browser, meals, rules = []) {
  const app = await openMeals(browser, meals, rules);
  await openTab(app, 'cal');
  await scrollToDay(app, '2027-01-09');
  return app;
}
// きょうの「確認待ち」から、献立の確認を開く
async function openReview(app, title) {
  await tap(app, '.inbox-btn');
  await tap(app, '#tm-body .link-row', title);
}
const nabe = o => meal('m1', '見本鍋', { ingredients: '見本白菜,見本肉', missing: '見本豆腐', confidence: '高', reason: '見本の理由', ...o });
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const wrote = (w, o) => !!w && Object.entries(o).every(([k, v]) => w[k] === v);

async function mealReview(browser) {
  const app = await openMeals(browser, [nabe()]);
  check('献立の確認：きょうの「確認待ち」に件数が出る', (await banner(app)).includes('確認待ち 3件') && (await banner(app)).includes('献立1'), await banner(app));
  await tap(app, '.inbox-btn');
  await checkSheet(app, '確認待ち', ['確認待ち 3件', '献立', '見本鍋', 'クーポン', '候補の見本クーポン', '在庫', '見本のお茶'], '5-inbox.png');
  await tap(app, '#tm-body .link-row', '見本鍋');
  const chips = await app.page.eval(() => {
    const box = document.querySelector('.meal-days').getBoundingClientRect();
    return [...document.querySelectorAll('.meal-day')].map(e => { const r = e.getBoundingClientRect(); return { k: e.dataset.k, text: e.innerText, seen: r.left >= box.left - 1 && r.right <= box.right + 1 }; });
  });
  check('献立の確認：日のチップが昨日から6日先まで出る', eq(chips.map(c => c.k), [8, 9, 10, 11, 12, 13, 14, 15].map(d => `2027-01-${String(d).padStart(2, '0')}`)), JSON.stringify(chips.map(c => c.k)));
  check('献立の確認：最初は今日が見える', chips[1]?.seen && !chips[0].seen);
  check('献立の確認：チップにその日の予定が出る', chips[1]?.text.includes('見本会'), chips[1]?.text);
  check('献立の確認：名前・材料・理由・確度が出る', await app.page.eval(() => ['見本鍋', '見本白菜、見本肉', '見本の理由', '確度 高', '見本豆腐'].every(t => document.getElementById('tm-body').innerText.includes(t))));
  await shoot(app, '6-meal-review.png');
  await checkSheet(app, '献立の確認', ['食べる日を押すと', '見本鍋', '確度 高']);

  await tap(app, '.meal-day[data-k="2027-01-11"]');
  check('日を選ぶ：予定の一覧にすぐ出る', await hasDay(app, '2027-01-11', '見本鍋'), await dayText(app, '2027-01-11'));
  await settled(app);
  check('日を選ぶ：date と status が送られる', app.writes.length === 1 && wrote(app.writes[0], { type: 'meal', action: 'edit', id: 'm1', date: '2027-01-11', status: '予定' }), JSON.stringify(app.writes));
  check('日を選ぶ：「確認待ち」に戻り、献立が消える', await sheetTitle(app) === '確認待ち 2件' && !(await banner(app)).includes('献立'), `${await sheetTitle(app)}／${await banner(app)}`);
  check('日を選ぶ：期限がなければ知らせない', !(await undoText(app)).includes('過ぎる'), await undoText(app));
  check('日を選ぶ：「取り消す」の帯の文が途中で切れない', await app.page.eval(() => { const s = document.querySelector('#undo-bar span'); return s.scrollWidth <= s.clientWidth; }), await undoText(app));
  await shoot(app, '6-meal-undo.png');

  await tap(app, '#undo-bar button');
  await settled(app);
  check('取り消す：確認待ちに戻り、夕飯が消える', await noDinner(app, '2027-01-11') && (await banner(app)).includes('献立1') && await sheetTitle(app) === '確認待ち 3件' && eq([mealRow(app, '見本鍋')[0].status, mealRow(app, '見本鍋')[0].date], ['', '']), JSON.stringify(mealRow(app, '見本鍋')));

  await tap(app, '#tm-body .link-row', '見本鍋');
  await tap(app, '.meal-day[data-k="2027-01-08"]');
  await settled(app);
  check('昨日を選ぶ：昨日の夕飯として入る', await hasDay(app, '2027-01-08', '見本鍋') && mealRow(app, '見本鍋')[0].date === '2027-01-08');
  checkClean(app, '献立の確認');
  await app.page.close();
}

async function mealWrong(browser) {
  const app = await openMeals(browser, [nabe(), meal('m2', '見本丼'), meal('m3', '見本汁', { useBy: '2027-01-10' })], [{ id: 'r1', kind: '見本', content: '見本の決まり', status: '候補', updatedAt: '' }]);
  check('献立の確認：決まりの候補も数える', (await banner(app)).includes('献立4'), await banner(app));
  await openReview(app, '見本鍋');
  await tap(app, '.import-info .row-action', '違う');
  await shoot(app, '6-meal-wrong.png');
  await tap(app, '.meal-wrong .chip', '間食');
  await settled(app);
  check('違う：理由が note に入る', wrote(app.writes.at(-1), { id: 'm1', status: '違う', note: '間食' }), JSON.stringify(app.writes));
  check('違う：予定の一覧に出ない', !(await app.page.eval(s => document.querySelector(s).textContent, LIST)).includes('見本鍋'));

  await tap(app, '.import-info .row-action', '直す');
  await fill(app, '#tm-body textarea', '見本丼（大盛り）');
  await shoot(app, '6-meal-fix.png');
  await tap(app, '#tm-body .meal-actions button', 'あとで決める');
  await settled(app);
  const fixed = mealRow(app, '見本丼(大盛り)')[0]; // 保存時に NFKC でそろえる
  check('直す：直した名前で、日が未定の予定になる', fixed?.id === 'm2' && fixed.status === '予定' && fixed.date === '', JSON.stringify(app.writes.at(-1)));

  await tap(app, '.meal-day[data-k="2027-01-11"]');
  await settled(app);
  check('期限を過ぎる日：入れたうえで知らせる', await hasDay(app, '2027-01-11', '見本汁') && (await undoText(app)).includes('期限（1/10）を過ぎる日です'), await undoText(app));
  check('期限を過ぎる日：予定の一覧でも分かる', await hasDay(app, '2027-01-11', '期限 1/10 を過ぎています') && await app.page.eval(() => !!document.querySelector('.cal-row[data-k="2027-01-11"] .dinner.over')));
  await shoot(app, '6-meal-over.png');
  await tap(app, '#undo-bar button');
  await settled(app);
  await tap(app, '.meal-day[data-k="2027-01-10"]');
  await settled(app);
  check('期限の当日：知らせない', await hasDay(app, '2027-01-10', '見本汁') && !(await undoText(app)).includes('過ぎる') && !(await dayText(app, '2027-01-10')).includes('過ぎ'), await undoText(app));

  await tap(app, '.import-info .row-action', '今後もこうする');
  await settled(app);
  check('決まり：「今後もこうする」で有効になる', app.backend.rows('献立の決まり')[0].status === '' && !(await banner(app)).includes('献立'), JSON.stringify(app.writes.at(-1)));
  checkClean(app, '献立の「違う」・期限・決まり');
  await app.page.close();
}

async function mealWeek(browser) {
  const app = await openWeek(browser, [nabe({ status: '予定', date: '2027-01-12' })]);
  const collapsed = await dayText(app, '2027-01-12');
  check('予定が4件の日：たたんでも夕飯が見える', ['重なる見本1', '重なる見本2', 'ほか2件', '見本鍋'].every(t => collapsed.includes(t)) && !collapsed.includes('重なる見本3'), collapsed);
  const adds = await app.page.eval(() => [...document.querySelectorAll('.dinner-add')].map(e => e.closest('.cal-row').dataset.k));
  check('「＋ 夕飯」：今日から7日先までの、決まっていない日だけに出る', eq(adds, [9, 10, 11, 13, 14, 15, 16].map(d => `2027-01-${String(d).padStart(2, '0')}`)), adds.join());

  // 買い物リストに入れる（夕飯はたたんだままでも、タップで編集シートが開く）
  await tap(app, '.cal-row[data-k="2027-01-12"] .dinner');
  check('夕飯のタップ：編集シートが開く', await shownText(app, '#tm-title', '夕飯を編集'));
  await shoot(app, '7-meal-edit.png');
  await tap(app, '.meal-missing .row-action', '買い物に入れる');
  check('買い物リスト：選ぶまでは入れない', !app.writes.length && await shownText(app, '#toast', '入れる買い物リストを選んでください'));
  await fill(app, '.meal-list', 'l4');
  await tap(app, '.meal-missing .row-action', '買い物に入れる');
  await settled(app);
  const tofu = () => app.backend.rows('リマインダー').filter(r => r.title === '見本豆腐');
  check('買い物リスト：選んだリストに1件足され、「足りないかも」から消える', tofu().length === 1 && tofu()[0].listId === 'l4' && tofu()[0].memo === '献立：見本鍋 1/12\n店：みほんマート/みほん商店'
    && !mealRow(app, '見本鍋')[0].missing && await app.page.waitFor(() => !document.querySelector('.meal-missing').innerText, [], 3000), JSON.stringify(tofu()));
  check('買い物リスト：買い物タブの一覧にも入る', await app.page.eval(() => todo.items.filter(i => i.title === '見本豆腐').length === 1));

  // もう1回分
  await tap(app, '#tm-body button', 'もう1回分を残す');
  await settled(app);
  const copies = mealRow(app, '見本鍋');
  check('もう1回分：日が未定の同じ献立が1件増える', copies.length === 2 && copies[1].date === '' && copies[1].status === '予定' && copies[1].ingredients === copies[0].ingredients, JSON.stringify(copies));
  await tap(app, '#tm-close');
  await scrollToDay(app, '2027-01-12');
  await tap(app, '.cal-row[data-k="2027-01-14"] .dinner-add');
  await checkSheet(app, '「＋ 夕飯」', ['新しく入れる', '決める', '日が未定の献立', '見本鍋'], '7-meal-add.png');
  await tap(app, '#tm-body .move-main', '見本鍋');
  await settled(app);
  check('「＋ 夕飯」：日が未定の献立から選べる', await hasDay(app, '2027-01-14', '見本鍋') && mealRow(app, '見本鍋')[1].date === '2027-01-14');

  // 手入力（HTML として読まれない）
  const name = '<b>見本カレー</b>';
  await tap(app, '.cal-row[data-k="2027-01-13"] .dinner-add');
  await fill(app, '.meal-new input', name);
  await tap(app, '.meal-new button');
  await settled(app);
  check('手入力：新しい献立が足され、文字のまま出る', await hasDay(app, '2027-01-13', name) && mealRow(app, name)[0]?.source === '手入力', await dayText(app, '2027-01-13'));

  // 編集：1日に2つ入れる
  await tap(app, '.cal-row[data-k="2027-01-13"] .dinner');
  await fill(app, '.meal-date input', '2027-01-14');
  await tap(app, '#tm-foot button', '保存');
  await settled(app);
  check('編集：日を変えられる・1日に2つ入る', await hasDay(app, '2027-01-14', name) && await hasDay(app, '2027-01-14', '見本鍋') && await hasDay(app, '2027-01-13', '＋ 夕飯'), await dayText(app, '2027-01-14'));

  // ほかの端末で変わっていたら、上書きせずに今の内容を出す
  const other = app.backend.rows('献立').find(r => r.title === name);
  app.backend.write({ type: 'meal', action: 'edit', key: DUMMY_KEY, id: other.id, was: { ...other }, date: '2027-01-15' });
  await tap(app, '.cal-row[data-k="2027-01-14"] .dinner', '見本カレー');
  await fill(app, '.meal-date input', '2027-01-13');
  await tap(app, '#tm-foot button', '保存');
  check('2人が続けて変えたとき：上書きせず、最新の内容になる', await shownText(app, '#toast', 'ほかの端末で変更されています') && await hasDay(app, '2027-01-15', name) && mealRow(app, name)[0].date === '2027-01-15', await dayText(app, '2027-01-15'));
  checkClean(app, '予定の一覧の夕飯');
  await app.page.close();
}

async function mealList(browser) {
  const app = await openMeals(browser, [nabe({ missing: '見本スポンジ,見本ねぎ' })]);
  await openReview(app, '見本鍋');
  await fill(app, '.meal-list', 'l3');
  await tap(app, '.meal-missing .row-action', '買い物に入れる');
  check('買い物リスト：同じ名前のまだの品目があれば足さず、知らせる', await shownText(app, '#toast', 'すでに入っています') && app.backend.rows('リマインダー').filter(r => r.title === '見本スポンジ').length === 1 && mealRow(app, '見本鍋')[0].missing === '見本ねぎ');
  await tap(app, '.meal-missing .row-action', '家にある');
  await settled(app);
  check('家にある：「足りないかも」から外れ、買い物リストには入らない', !mealRow(app, '見本鍋')[0].missing && !app.backend.rows('リマインダー').some(r => r.title === '見本ねぎ'));
  // 送れなかったときは元に戻る
  app.mode = 'network';
  await tap(app, '.meal-day[data-k="2027-01-11"]');
  check('送れなかったとき：確認待ちに戻り、理由が出る', await shownText(app, '#toast', '通信エラー') && await noDinner(app, '2027-01-11') && (await banner(app)).includes('献立1'));
  check('買い物リストへの追加：JavaScript のエラーがない', !app.page.errors.length, app.page.errors.join('\n    '));
  await app.page.close();
}

// 献立のデータがないとき（献立を知らない古い GAS・シートがまだない・シートが空）も、4つのタブが今までどおり開く
const EMPTY_CASES = [
  ['返事に献立がない', { patch: ({ meals, ...d }) => d }, 0],
  ['献立のシートがまだない', { backend: createBackend({ meals: null }) }, 0],
  ['献立のシートが空', { backend: createBackend({ meals: [], rules: [] }) }, 8],
];
async function mealEmpty(browser, name, opts, adds) {
  const app = await openApp(browser, 'ok', opts);
  await expectTexts(app, `${name}：きょうが開く`, 'today', ['見本の床そうじ']);
  for (const [tab, text] of [['shop', '見本スポンジ'], ['cal', '見本会'], ['stock', '見本クラッカー']]) {
    await openTab(app, tab);
    await expectTexts(app, `${name}：${tab} が開く`, tab, [text]);
    await checkLayout(app, `${name}：${tab}`, tab);
  }
  const n = await app.page.eval(() => [document.querySelectorAll('.dinner-add').length, document.querySelector('.inbox-btn').textContent.includes('献立') ? 1 : 0]);
  check(`${name}：確認待ちに献立は出ない・「＋ 夕飯」は${adds}日`, eq(n, [adds, 0]), n.join());
  check(`${name}：起動時の通信は増えていない`, app.reads.filter(a => a === 'getAll').length === 1 && !app.reads.includes('getMeals'), app.reads.join());
  checkClean(app, name);
  await app.page.close();
}

// ---------- やること・買い物・確認待ち・在庫の操作 ----------
async function start(browser, opts) {
  const app = await openApp(browser, 'ok', opts);
  // 予定も読み終わるまで待つ（描き直しと重なると、最初のタップが届かないことがある）
  await app.page.waitFor(() => document.readyState === 'complete' && !!document.querySelector('.inbox-btn') && cal.loaded.size > 0 && !cal.pending.size, [], 20000);
  return app;
}
const item = (app, id) => app.backend.rows('リマインダー').find(r => r.id === id);
async function todoDone(browser) {
  const app = await start(browser);
  await tap(app, '#today-panel .todo-tap', '見本のフィルター交換');
  check('完了：チェックが付き、行はその場に残る（打ち消し線は付けない）', await app.page.eval(() => {
    const r = [...document.querySelectorAll('#today-panel .todo-row')].find(e => e.textContent.includes('見本のフィルター交換'));
    return !!r && r.classList.contains('done') && r.querySelector('input').checked && getComputedStyle(r.querySelector('.todo-title')).textDecorationLine === 'none';
  }));
  await app.page.waitFor(() => !!document.querySelector('#undo-bar.show'), [], 2000);
  check('完了：GAS に送り、次の期限が入る', wrote(app.writes[0], { type: 'reminder', action: 'done', id: 't2' }) && String(new Date(item(app, 't2').nextDue).getTime()) > String(Date.parse('2027-02-01')), JSON.stringify(app.writes));
  await shoot(app, '1-today-done.png');
  await tap(app, '#undo-bar button', '取り消す');
  check('取り消す：元の期限に戻る', await app.page.waitFor(() => { const i = todo.items.find(x => x.id === 't2'); return !i.lastDone && new Date(i.nextDue).getDate() === 6; }, [], 4000) && wrote(app.writes.at(-1), { action: 'undo', id: 't2' }), JSON.stringify(app.writes));
  await expectShown(app, '取り消す：きょうの画面に「3日遅れ」で戻る', '#today-panel', ['見本のフィルター交換', '3日遅れ']);

  await tap(app, '#today-panel .todo-tap', '見本の床そうじ');
  await sleep(5600);
  check('完了：5秒たつと、きょうの画面から消える', !(await app.page.eval(panelText, 'today')).includes('見本の床そうじ'));

  await openTab(app, 'shop');
  await fill(app, '.add-bar input', '見本の洗剤');
  await tap(app, '.add-bar button', '追加');
  await expectShown(app, '買い物：下の欄から品目を足せる', '#shop-panel', ['見本の洗剤', '残り 2件']);
  await tap(app, '#shop-panel .todo-tap', '見本スポンジ');
  await expectShown(app, '買い物：カゴに入れると残りが減る', '#shop-panel', ['残り 1件']);
  await tap(app, '#shop-panel .ticket button', '使った');
  await expectShown(app, 'クーポン：「使った」で券が消える', '#shop-panel', ['1000円以上の買い物で1回だけ使える'], false);
  check('クーポン：used が送られる', app.writes.some(w => wrote(w, { type: 'coupon', action: 'used', id: 'c1' })), JSON.stringify(app.writes));
  checkClean(app, 'やることの完了と取り消し');
  await app.page.close();
}
async function inbox(browser) {
  const auto = { id: 'i9', itemName: '見本の自動追加', qty: 2, kind: '自動', status: '', createdAt: '2027/01/08 02:51', receiptFiles: [] };
  const app = await start(browser, { patch: d => ({ ...d, stockImports: { ...d.stockImports, auto: [auto] } }), backend: createBackend({ meals: [], rules: [] }) });
  await tap(app, '.inbox-btn');
  await checkSheet(app, '確認待ち（自動で足した分）', ['確認待ち 2件', '自動で足した分', '見本の自動追加 ＋2', '取り消す'], '5-inbox-auto.png');
  await tap(app, '#tm-body .link-row', '候補の見本クーポン');
  await checkSheet(app, 'クーポンの確認', ['クーポンの確認', 'リマインドする', '不要'], '5-inbox-coupon.png');
  await tap(app, '#tm-foot button', 'リマインドする');
  await expectShown(app, 'クーポンの確認：終わると一覧に戻り、1件減る', '#tm-backdrop.show .sheet', ['確認待ち 1件', '見本のお茶']);
  await tap(app, '#tm-body .link-row', '見本のお茶');
  await checkSheet(app, '在庫に追加', ['追加しない'], '5-inbox-stock.png');
  await tap(app, '#tm-foot button', '追加しない');
  await expectShown(app, '在庫に追加：自動で足した分だけ残る', '#tm-backdrop.show .sheet', ['見本の自動追加']);
  await tap(app, '#tm-body .link-row button', '取り消す');
  check('自動で足した分：取り消すと、全部なくなって閉じる', await app.page.waitFor(() => !document.querySelector('#tm-backdrop.show') && !document.querySelector('.inbox-btn'), [], 4000));
  check('確認待ち：送った内容', eq(app.writes.map(w => [w.type, w.action, w.id]), [['coupon', 'remind', 'c4'], ['stockImport', 'dismiss', 'i1'], ['stockImport', 'undo', 'i9']]), JSON.stringify(app.writes));
  checkClean(app, '確認待ち');
  await app.page.close();
}
async function stockOps(browser) {
  const app = await start(browser);
  await openTab(app, 'stock');
  for (let i = 0; i < 2; i++) await tap(app, '.stock-row[data-name="見本スポンジ"] .stepper button:last-child');
  await expectShown(app, '⚠️：＋で足りても、その場では行が消えない', '#stock-list', ['見本スポンジ', '少ない']);
  await app.page.waitFor(() => !pendingBumps.size && !bumpsInFlight.size, [], 5000);
  check('＋−：変えた分だけが送られる', app.writes.filter(w => w.action === 'bump').reduce((n, w) => n + w.value, 0) === 2 && app.writes.every(w => w.id === 's4'), JSON.stringify(app.writes));
  await tap(app, '.stock-seg button', '食品');
  await tap(app, '.stock-seg .care');
  await expectShown(app, '⚠️：開き直すと、足りた物は消える', '#stock-list', ['見本スポンジ'], false);

  await fill(app, '.search-box input', '床下');
  await expectShown(app, '検索：場所でも、全体から見つかる', '#stock-list', ['1件', '見本の水']);
  await shoot(app, '4-stock-search.png');
  await tap(app, '#stock-list .text-btn', '絞り込みを解除');
  await tap(app, '.filter-btn');
  await tap(app, '#tm-body .chip', '日用品');
  await tap(app, '#tm-body .chip', 'ストック');
  await checkSheet(app, '絞り込む', ['カテゴリ', 'タグの条件', '1件を表示'], '4-stock-filter.png');
  await tap(app, '#tm-foot button', '1件を表示');
  await expectShown(app, '絞り込み：条件に合う商品だけが出る', '#stock-list', ['長い名前の確認に使う', '日用品 ×', 'ストック ×']);
  check('絞り込み：合わない商品は出ない', !(await app.page.eval(panelText, 'stock')).includes('見本スポンジ'));
  await tap(app, '.stock-seg button', '食品');

  await tap(app, '#stock-panel .head-add', '登録');
  check('登録：見ているカテゴリが選んである', await app.page.eval(() => document.querySelector('#tm-body select').value) === '食品');
  await fill(app, '#tm-body input[type=text]', '見本クラ');
  await tap(app, '.name-hints .chip', '見本クラッカー');
  await checkSheet(app, '在庫を登録', ['在庫に登録済みです', '戸棚', 'この商品を登録'], '4-stock-add.png');
  await tap(app, '#tm-foot button', 'この商品を登録');
  await app.page.waitFor(() => !document.querySelector('#tm-backdrop.show'), [], 4000);
  check('登録：登録済みの商品のカテゴリ・場所・タグが送られる', wrote(app.writes.at(-1), { type: 'stock', target: '見本クラッカー', value: 1, category: '食品', location: '戸棚' }) && app.writes.at(-1).tags.includes('おやつ'), JSON.stringify(app.writes.at(-1)));

  await tap(app, '.stock-row[data-name="見本の水"] .stock-info');
  await checkSheet(app, '商品を編集', ['見本の水', '保存', '長押しで削除'], '4-stock-edit.png');
  checkClean(app, '在庫の操作');
  await app.page.close();
}
// ---------- 2人が同時に使ったとき・返事が遅いとき ----------
const errorToast = app => app.page.eval(() => { const t = document.getElementById('toast'); return t.classList.contains('show') && t.dataset.kind === 'error' ? t.innerText : ''; });
const CAN = '.stock-row[data-name="見本の缶"]';
const sheetClosed = app => app.page.waitFor(() => !document.querySelector('#tm-backdrop.show'), [], 5000);
// 編集シートの個数と場所を変えて保存する（変えないものは null）
const editCan = async (app, count, place) => {
  await app.page.eval((n, place) => {
    const set = (e, v) => { e.value = v; ['input', 'change'].forEach(t => e.dispatchEvent(new Event(t, { bubbles: true }))); };
    if (n !== null) set(document.querySelector('.lot-edit input[aria-label="個数"]'), n);
    if (place) { set(document.querySelectorAll('#tm-body select')[1], '__new__'); set(document.querySelector('#tm-body input[placeholder="新しい収納場所を入力"]'), place); }
  }, count, place);
  await tap(app, '#tm-foot button', '保存');
};
async function stockConflict(browser) {
  const app = await start(browser, { backend: createBackend({ stockRows: [lot('s1', '見本の缶', 5, { category: '食品', location: '見本の棚' })] }) });
  const row = () => { const r = app.backend.rows('在庫')[0]; return [r.stock, r.location]; };
  const other = value => app.backend.post({ type: 'stock', action: 'bump', id: 's1', value });
  await openTab(app, 'stock');
  await tap(app, '.stock-seg button', '食品');

  await tap(app, `${CAN} .stock-info`);
  other(-3);
  await editCan(app, null, '見本の床下');
  await sheetClosed(app);
  check('在庫の編集：場所だけ変えると、ほかの端末で減った個数は残る', eq(row(), [2, '見本の床下']), JSON.stringify(row()));

  other(3);
  await app.page.eval(() => loadStock());
  await tap(app, `${CAN} .stock-info`);
  other(-3);
  await editCan(app, 6, '見本の納戸');
  check('在庫の編集：個数も変わっていたら断り、何も書かない', await shownText(app, '#toast', '商品のデータが変更されています。一覧を読み込み直してください。') && eq(row(), [2, '見本の床下']), JSON.stringify(row()));
  await tap(app, '#tm-close');
  await sheetClosed(app);
  await tap(app, `${CAN} .stock-info`);
  const reopened = await app.page.eval(() => document.querySelector('.lot-edit input[aria-label="個数"]').value);
  check('在庫の編集：断られたあとに開き直すと、今の個数が出る', reopened === '2', reopened);
  await editCan(app, 6, null);
  await sheetClosed(app);
  check('在庫の編集：ほかの端末で変わっていなければ、個数を変えられる', eq(row(), [6, '見本の床下']), JSON.stringify(row()));

  // ＋を押してすぐ（まだ送っていないうちに）編集して保存する
  const quick = (count) => app.page.eval((s, n) => {
    document.querySelector(s + ' .stepper button:last-child').click();
    document.querySelector(s + ' .stock-info').click();
    if (n !== null) document.querySelector('.lot-edit input[aria-label="個数"]').value = n;
    document.querySelector('#tm-foot button').click();
  }, CAN, count);
  await quick(null);
  await sheetClosed(app);
  check('在庫の編集：＋を押してすぐ保存しても、足した分が残る', row()[0] === 7 && !(await errorToast(app)), JSON.stringify(row()) + await errorToast(app));
  await quick(3);
  await sheetClosed(app);
  check('在庫の編集：＋を押してすぐ個数を変えても、断られない', row()[0] === 3 && !(await errorToast(app)), JSON.stringify(row()) + await errorToast(app));

  // 一覧を読んでいる途中に＋を押し、押す前の内容の返事があとから届く
  app.delay.getStock = 1500;
  await app.page.eval(() => { loadStock(); });
  await sleep(300);
  await tap(app, `${CAN} .stepper button:last-child`);
  await sleep(1600);
  const late = await app.page.eval(() => stockCache[0].stock);
  await app.page.eval(() => { document.querySelector('.stock-row .stock-info').click(); document.querySelector('.lot-edit input[aria-label="個数"]').value = 9; document.querySelector('#tm-foot button').click(); });
  await app.page.waitFor(() => !tm.busy, [], 8000);
  check('在庫：古い返事があとから届いても、押した＋が戻らず、続けて編集できる', late === 4 && row()[0] === 9 && !(await errorToast(app)), `${late} ${JSON.stringify(row())} ${await errorToast(app)}`);
  checkClean(app, '在庫の編集のぶつかり');
  await app.page.close();
}
async function doneConflict(browser) {
  const app = await start(browser);
  const next = () => new Date(item(app, 't1').nextDue).getTime();
  const NEXT = Date.parse('2027-01-16T00:00:00+09:00');
  app.backend.post({ type: 'reminder', action: 'done', id: 't1', lastDoneWas: '' }); // ほかの端末で完了
  await tap(app, '#today-panel .todo-tap', '見本の床そうじ');
  check('くり返し：ほかの端末で完了したものを古い画面から完了にすると断られ、1回分しか進まない', await shownText(app, '#toast', 'すでに完了しています。読み込み直してください。') && next() === NEXT, new Date(next()).toISOString());
  check('くり返し：断られたら読み直し、完了した状態になる', await app.page.waitFor(t => new Date(todo.items.find(x => x.id === 't1').nextDue).getTime() === t && !document.getElementById('today-panel').innerText.includes('見本の床そうじ'), [NEXT], 5000));
  // 予定日より早い完了（続けて2回目）は、今までどおりできる
  await tap(app, '#today-panel .text-btn', 'すべて見る');
  await settle(app);
  const row = '#today-panel .todo-all > .todo-row .todo-tap';
  await tap(app, row, '見本の床そうじ');
  await app.page.waitFor(() => !todo.ops, [], 5000);
  check('くり返し：「今後の予定」の行は、予定日より早く完了できる', next() === Date.parse('2027-01-23T00:00:00+09:00'), new Date(next()).toISOString());
  // 取り消しの返事を待たずに、もう一度完了にする
  app.delay.undo = app.delay.done = 1200;
  await tap(app, '#undo-bar button', '取り消す');
  await tap(app, row, '見本の床そうじ');
  await sleep(300);
  await app.page.waitFor(() => !todo.ops, [], 8000);
  await sleep(200);
  check('くり返し：完了 → 取り消す → すぐ完了ができる', next() === Date.parse('2027-01-23T00:00:00+09:00') && !(await errorToast(app)) && eq(app.writes.map(w => w.action), ['done', 'done', 'undo', 'done']), `${new Date(next()).toISOString()} ${await errorToast(app)} ${app.writes.map(w => w.action)}`);
  // 完了の返事が届いたあとの画面でも、行は次の予定のまま
  check('くり返し：続けて操作しても、画面はシートと同じ内容になる', await app.page.eval(t => new Date(todo.items.find(x => x.id === 't1').nextDue).getTime() === t, next()));
  checkClean(app, 'くり返しの完了のぶつかり');
  await app.page.close();
}
// 買い物タブを開いてすぐ（やることの読み込みの返事が届く前に）操作する
async function openShopSlow(browser) {
  const app = await start(browser);
  await app.page.waitFor(() => boot.state === 'ok', [], 5000);
  app.delay.getReminders = 3000;
  await openTab(app, 'shop');
  return app;
}
const stillReading = (app, name) => check(`${name}：読み込みの途中で操作している`, app.waiting.getReminders > 0);
const readDone = async app => { for (let i = 0; i < 100 && app.waiting.getReminders; i++) await sleep(50); await sleep(200); }; // 遅らせた返事が届くまで待つ
async function lateEdit(browser) {
  const app = await openShopSlow(browser);
  await tap(app, '#shop-panel .todo-edit');
  stillReading(app, 'やることの編集');
  await readDone(app);
  app.delay = {};
  await fill(app, '#tm-body textarea.autogrow[rows="3"]', '新しいメモ');
  await tap(app, '#tm-foot button', '保存');
  await sheetClosed(app);
  await expectShown(app, 'やることの編集：シートを開いている間に読み直しても、保存した内容が一覧に出る', '#shop-panel', ['新しいメモ']);
  await tap(app, '#shop-panel .todo-edit');
  await fill(app, '#tm-body input[placeholder="例：2 ／ 2袋"]', '3');
  await tap(app, '#tm-foot button', '保存');
  await sheetClosed(app);
  const r = item(app, 't6');
  check('やることの編集：続けて個数だけ変えても、メモが消えない', String(r.qty) === '3' && r.memo === '新しいメモ', JSON.stringify([r.qty, r.memo]));
  // リストの編集シートを開いている間に、読み直しが終わる
  await app.page.eval(async () => { openSheet('todo', tmTodoListsView); tmShow(tmTodoListEditView, todo.lists.find(l => l.id === 'l3')); await loadReminders(); });
  await fill(app, '#tm-body input[type=text]', '見本の途中の名前');
  await tap(app, '#tm-foot button', '保存');
  await app.page.waitFor(() => !tm.busy, [], 5000);
  check('リストの編集：シートを開いている間に読み直しても、保存した名前が出る', (await app.page.eval(panelText, 'shop')).includes('見本の途中の名前'));
  // リストの名前を変える前に始まった読み込みの返事が、あとから届く
  app.delay.getReminders = 1500;
  await app.page.eval(() => { openSheet('todo', tmTodoListsView); tmShow(tmTodoListEditView, todo.lists.find(l => l.id === 'l3')); loadReminders(); });
  await fill(app, '#tm-body input[type=text]', '見本の新しい名前');
  await app.page.eval(() => { document.querySelector('#tm-foot button').click(); });
  await readDone(app);
  await sleep(300);
  check('リストの編集：古い返事があとから届いても、名前が戻らない', await app.page.eval(() => todo.lists.find(l => l.id === 'l3').name) === '見本の新しい名前');
  checkClean(app, '遅い読み込みと編集');
  await app.page.close();
}
async function lateDelete(browser) {
  const app = await openShopSlow(browser);
  await tap(app, '#shop-panel .todo-edit');
  stillReading(app, 'やることの削除');
  await readDone(app);
  await app.page.eval(() => { document.querySelector('#tm-body .hold-btn').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true })); });
  await sleep(1600);
  await sheetClosed(app);
  check('やることの削除：シートを開いている間に読み直しても、一覧からすぐ消える', !item(app, 't6') && !(await app.page.eval(panelText, 'shop')).includes('見本スポンジ'));
  checkClean(app, 'やることの削除');
  await app.page.close();
}
async function lateDone(browser) {
  const app = await openShopSlow(browser);
  await tap(app, '#shop-panel .todo-tap', '見本スポンジ');
  stillReading(app, '完了');
  await sleep(500);
  await fill(app, '.add-bar input', '見本の洗剤');
  await tap(app, '.add-bar button', '追加');
  stillReading(app, '追加');
  await readDone(app);
  const state = () => app.page.eval(() => [todo.items.find(x => x.id === 't6').status, todo.items.some(x => x.title === '見本の洗剤')]);
  check('完了・追加：それより前の読み込みの返事が届いても、画面が戻らない', eq(await state(), ['done', true]), JSON.stringify(await state()));
  await sleep(5000);
  check('完了・追加：5秒たっても戻らない', eq(await state(), ['done', true]) && (await app.page.eval(panelText, 'shop')).includes('残り 1件'), JSON.stringify(await state()));
  check('完了・追加：古い返事を捨てたあとの読み直しは1回だけ', app.reads.filter(a => a === 'getReminders').length === 2, app.reads.join());
  checkClean(app, '遅れて届く読み込み');
  await app.page.close();
}

// ふだん開くシートが、崩れずに開く
async function sheets(browser) {
  const app = await start(browser);
  await tap(app, '#camera-btn');
  await checkSheet(app, '撮る', ['撮る', 'レシート', '郵便物', 'カメラを開く', '最近撮った分', '¥1,000'], '8-capture.png');
  await tap(app, '#tm-close');
  await tap(app, '#today-panel .menu-btn');
  await checkSheet(app, '設定と管理', ['設定と管理', 'リストとカテゴリ', '在庫のタグ', '予定のラベル', '合言葉', '最新版を読み込む'], '8-menu.png');
  for (const [row, texts, file] of [['リストとカテゴリ', ['見本の家事', 'みほんスーパー', '＋ 新しいリスト'], '8-lists.png'], ['在庫のタグ', ['ストック', 'おやつ'], '8-tags.png'], ['予定のラベル', ['見本ラベルA', '見本ラベルB'], '8-labels.png']]) {
    await tap(app, '#tm-body .link-row', row);
    await checkSheet(app, row, texts, file);
    await tap(app, '#tm-back');
    await settle(app);
  }
  await tap(app, '#tm-close');
  await tap(app, '#today-panel .todo-row .todo-edit');
  await checkSheet(app, 'やることの編集', ['名前', '期限', '保存'], '8-todo-edit.png');
  await tap(app, '#tm-close');
  await openTab(app, 'cal');
  await tap(app, '#cal-panel .head-add', '予定');
  await checkSheet(app, '予定を追加', ['時間を決める', '終日', '見本ラベルA'], '8-event.png');
  checkClean(app, 'シート');
  await app.page.close();
}
// 指の動きを、ページの中で作ったタッチのイベントで送る（スワイプの判定が動くかまで。触った感じは iPhone で見る）
async function swipe(app, sel, x0, x1) {
  await app.page.eval(async (sel, x0, x1) => {
    const el = document.querySelector(sel), y = el.getBoundingClientRect().top + 60;
    const send = (type, x) => { const t = new Touch({ identifier: 1, target: el, clientX: x, clientY: y }); el.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, touches: type === 'touchend' ? [] : [t], changedTouches: [t] })); };
    send('touchstart', x0);
    for (let i = 1; i <= 8; i++) { await new Promise(r => setTimeout(r, 16)); send('touchmove', x0 + (x1 - x0) * i / 8); }
    send('touchend', x1);
  }, sel, x0, x1);
  await settle(app);
}
async function swipes(browser) {
  const app = await start(browser);
  await tap(app, '#today-panel .text-btn', 'すべて見る');
  await settle(app);
  await swipe(app, '#today-panel .todo-all', 300, 60);
  await expectShown(app, 'やること：左へのスワイプで隣のリストに絞る', '.todo-filter .chip.on', ['見本の家事']);
  await swipe(app, '#today-panel .todo-all', 8, 300);
  check('やること：左端からのスワイプで、きょうに戻る', await app.page.waitFor(() => !document.querySelector('.todo-all') && document.querySelectorAll('#today-panel .page').length === 1, [], 3000));
  await openTab(app, 'shop');
  await swipe(app, '#shop-panel .shop-body', 300, 60);
  await expectShown(app, '買い物：左へのスワイプで次の店になる', '#shop-panel .store-tab.on', ['みほんスーパー']);
  await openTab(app, 'cal');
  await swipe(app, '.cal-cells', 300, 60);
  await expectShown(app, '予定：左へのスワイプで次の月になる', '#cal-panel h1', ['2027年2月']);
  await swipe(app, '.cal-cells', 60, 300);
  check('予定：右へのスワイプで前の月に戻り、今日が一番上に出る', await topDay(app) === '2027-01-09' && await app.page.eval(() => document.querySelectorAll('.cal-cells').length) === 1, await topDay(app));
  await openTab(app, 'stock');
  await swipe(app, '#stock-list', 300, 60);
  await expectShown(app, '在庫：左へのスワイプで次の切り替えになる', '.stock-seg .on', ['食品']);
  // 時計の部分は iOS がページの背景の色で塗る。どのタブでも、題名の帯の一番上が背景と同じ色
  const band = await app.page.eval(() => {
    const page = getComputedStyle(document.body).backgroundColor, tops = [...document.querySelectorAll('.tab-panel .page-top')];
    return { n: tops.length, bad: tops.filter(t => { const s = getComputedStyle(t); return !(s.backgroundImage === 'none' ? s.backgroundColor : s.backgroundImage).includes(page); }).length };
  });
  check('題名の帯：4つのタブとも、ページの背景と同じ色', band.n >= 4 && band.bad === 0, JSON.stringify(band));
  // タブバーのドラッグ：在庫から買い物まで動かして離す
  const xs = await app.page.eval(() => [...document.querySelectorAll('nav.tabbar button[data-tab]')].map(b => { const r = b.getBoundingClientRect(); return [r.left + r.width / 2, r.top + 20]; }));
  await app.page.drag([xs[3], [xs[3][0] - 20, xs[3][1]], xs[2], [xs[1][0] + 60, xs[1][1]], xs[1]]);
  await settle(app);
  check('タブバー：ドラッグして離したタブが開く', await app.page.eval(() => document.querySelector('.tab-panel.active').id + document.querySelectorAll('.tab-leaving').length + document.querySelector('nav.tabbar').dataset.active) === 'shop-panel0shop');
  await checkLayout(app, 'タブバーのドラッグのあと', 'shop');
  // ホームバーのスワイプ：下の余白から始まったら何も動かさない。ボタンの上から上へ動かしたら、揺らさずに戻して切り替えない
  await app.page.eval(() => {
    const t = document.querySelector('.tab-thumb'), x = () => new DOMMatrix(getComputedStyle(t).transform).e;
    window.tabLog = { x: [], panel: 0 };
    window.tabHome = x();
    new MutationObserver(() => tabLog.x.push(x())).observe(t, { attributes: true, attributeFilter: ['style'] });
    const o = new MutationObserver(() => { if (document.querySelector('.tab-panel.active').style.transform) tabLog.panel++; });
    document.querySelectorAll('.tab-panel').forEach(p => o.observe(p, { attributes: true, attributeFilter: ['style'] }));
  });
  const resetLog = () => app.page.eval(() => { tabLog.x = []; tabLog.panel = 0; });
  const tabState = () => app.page.eval(() => ({ tab: document.querySelector('.tab-panel.active').id, bar: document.querySelector('nav.tabbar').dataset.active, leaving: document.querySelectorAll('.tab-leaving').length, n: tabLog.x.length, panel: tabLog.panel, back: tabHome - Math.min(tabHome, ...tabLog.x), off: Math.abs(new DOMMatrix(getComputedStyle(document.querySelector('.tab-thumb')).transform).e - tabHome) }));
  const stayed = s => s.tab === 'shop-panel' && s.bar === 'shop' && s.leaving === 0 && s.off < 0.5;
  const low = await app.page.eval(() => innerHeight - 4);
  await app.page.drag([[xs[3][0], low], [xs[3][0] - 10, low - 6], [xs[3][0] - 40, low - 60], [xs[3][0] - 60, low - 200]]);
  await settle(app);
  let s = await tabState();
  check('タブバー：下の余白から始まったスワイプでは、何も動かない', stayed(s) && s.n === 0 && s.panel === 0, JSON.stringify(s));
  await resetLog();
  const [ux, uy] = xs[3];
  await app.page.drag([[ux, uy], [ux - 2, uy - 5], [ux - 4, uy - 14], [ux - 40, uy - 60], [ux - 80, uy - 200]]);
  await settle(app);
  s = await tabState();
  check('タブバー：ボタンから上へのスワイプでは切り替わらず、行き過ぎずに戻る', stayed(s) && s.n > 0 && s.panel === 0 && s.back < 0.5, JSON.stringify(s));
  // 横へ動いたあとで iOS に指を取り消されたとき
  await resetLog();
  await app.page.eval(async ([x, y]) => {
    const fire = (type, dx) => document.querySelector('.tab-haptic').dispatchEvent(new PointerEvent(type, { bubbles: true, isPrimary: true, pointerId: 77, clientX: x + dx, clientY: y }));
    fire('pointerdown', 0);
    for (const dx of [10, 30, 50]) { await new Promise(r => setTimeout(r, 40)); fire('pointermove', dx); }
    fire('pointercancel', 50);
  }, xs[1]);
  await settle(app);
  s = await tabState();
  check('タブバー：ドラッグ中に指が取り消されたら、行き過ぎずに元のタブへ戻る', stayed(s) && s.panel > 0 && s.back < 0.5, JSON.stringify(s));
  await openTab(app, 'stock');
  check('タブバー：そのあとも、タップで切り替わる', (await tabState()).tab === 'stock-panel');
  checkClean(app, 'スワイプ');
  await app.page.close();
}
// 郵便物：送る前に隠した所が、送る画像でも黒くなっている（写真は、ページの中で作った真っ白な画像）
async function redact(browser) {
  const app = await start(browser);
  await tap(app, '#camera-btn');
  await tap(app, '.capture-seg button', '郵便物');
  await app.page.eval(async () => {
    const c = document.createElement('canvas'); c.width = 900; c.height = 1200;
    const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, 900, 1200); g.fillStyle = '#333'; g.font = '48px sans-serif'; g.fillText('見本の通知 1234', 60, 160);
    openRedact(await new Promise(r => c.toBlob(r, 'image/png')), RECEIPT_KIND_MAIL);
  });
  await checkSheet(app, '送る前に隠す', ['送る前に隠す', '隠した場所 0 か所', '1つ戻す', '全部消す', '撮り直す', '送る']);
  const b = await app.page.eval(() => { const r = document.querySelector('.redact-pad').getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; });
  const at = (x, y) => [b[0] + b[2] * x, b[1] + b[3] * y];
  await app.page.drag([at(.2, .3), at(.4, .4), at(.6, .5)]);
  await expectShown(app, '黒塗り：なぞった所が1か所になる', '#tm-foot', ['隠した場所 1 か所']);
  await shoot(app, '8-redact.png');
  await tap(app, '#tm-foot button', '送る');
  await app.page.waitFor(() => !capture.sending, [], 5000);
  const up = app.writes.find(w => w.type === 'receipt' && w.action === 'upload');
  const px = up && await app.page.eval(async d => {
    const i = new Image(); i.src = d.startsWith('data:') ? d : 'data:image/jpeg;base64,' + d; await i.decode();
    const c = document.createElement('canvas'); c.width = i.width; c.height = i.height; const g = c.getContext('2d'); g.drawImage(i, 0, 0);
    return [[.4, .4], [.8, .8]].map(([x, y]) => g.getImageData(i.width * x, i.height * y, 1, 1).data[0]);
  }, up.image);
  check('黒塗り：送った画像では、隠した所だけが黒い', !!px && px[0] < 20 && px[1] > 235, JSON.stringify(px || app.writes));
  await checkSheet(app, '撮る（送ったあと）', ['郵便物を送りました（1枚）', '続きを撮る', '終わる'], '8-capture-sent.png');
  checkClean(app, '郵便物の黒塗り');
  await app.page.close();
}
// 幅の狭い iPhone でも、4つのタブがはみ出さない
async function narrow(browser) {
  const app = await openApp(browser, 'ok', { size: { width: 360, height: 740 } });
  await expectTexts(app, '狭い画面：きょうが開く', 'today', ['見本の床そうじ']);
  for (const tab of ['today', 'shop', 'cal', 'stock']) {
    if (tab !== 'today') await openTab(app, tab);
    await checkLayout(app, `狭い画面：${tab}`, tab);
    const cut = await app.page.eval(s => { const e = document.querySelector(s + ' .page-head h1'); return e.scrollWidth > e.clientWidth; }, TAB_SEL[tab]);
    check(`狭い画面：${tab} の題名が切れない`, !cut);
    await shoot(app, `9-narrow-${tab}.png`);
  }
  checkClean(app, '狭い画面');
  await app.page.close();
}

// ---------- 取得に失敗したとき ----------
const RETRY = 'もう一度読み込む';
const FAIL_CASES = [
  ['きょう', 'today', '読み込みに失敗しました', '見本の床そうじ'],
  ['買い物', 'shop', '読み込みに失敗しました', '見本スポンジ'],
  ['予定', 'cal', '予定を読めませんでした', '見本会'],
  ['在庫', 'stock', '読み込みに失敗しました', '見本クラッカー'],
];
// 失敗を出すまで再試行を待つので、タブごとに別の場面にして同時に進める
async function failures(browser, name, tab, message, item) {
  const app = await openApp(browser, 'gas');
  await app.page.waitFor(() => document.readyState === 'complete', [], 20000); // 読み込みの前にタブを押さない
  if (tab !== 'today') await openTab(app, tab);
  // 画面は 1.5秒・3秒 待って再試行してから失敗を出すので、長めに待つ
  await expectTexts(app, `${name}：取得の失敗の理由とボタンが出る`, tab, [message, '確認用のエラーです', RETRY], 15000);
  if (tab === 'today') await shoot(app, '9-error.png');
  app.mode = 'ok';
  const before = app.reads.length;
  const clicked = await click(app, `#${tab}-panel button`, RETRY);
  const shown = clicked && await app.page.waitFor(hasTexts, [tab, [item]], 10000);
  check(`${name}：「${RETRY}」で一覧が出る`, shown && app.reads.length > before, clicked ? `「${item}」が出ませんでした` : 'ボタンがありません');
  checkClean(app, `${name}：取得の失敗`);
  await app.page.close();
}
async function failureReason(browser, mode, name, reason) {
  const app = await openApp(browser, mode);
  await expectTexts(app, `${name}：理由とボタンが出る`, 'today', ['読み込みに失敗しました', reason, RETRY], 15000);
  checkClean(app, name);
  await app.page.close();
}

fs.rmSync(OUTPUT_DIR, { recursive: true, force: true }); // 前回の画像を残さない（古い画像を見て判断しないように）
fs.mkdirSync(OUTPUT_DIR, { recursive: true });
// 場面ごとに別のページ（保存領域も別）で動かすので、同時に進めてよい。--only=名前 なら、その場面だけ（名前は下の1つ目）
const only = process.argv.find(a => a.startsWith('--only='))?.slice(7);
const scenes = [
  ['4つのタブ', tabs],
  ['献立の確認', mealReview],
  ['献立の「違う」・期限・決まり', mealWrong],
  ['予定の一覧の夕飯', mealWeek],
  ['足りない具材', mealList],
  ['やることの完了と取り消し', todoDone],
  ['確認待ち', inbox],
  ['在庫の操作', stockOps],
  ['在庫の編集のぶつかり', stockConflict],
  ['くり返しの完了のぶつかり', doneConflict],
  ['遅い読み込みと編集', lateEdit],
  ['遅い読み込みと削除', lateDelete],
  ['遅い読み込みと完了', lateDone],
  ['シート', sheets],
  ['スワイプ', swipes],
  ['郵便物の黒塗り', redact],
  ['狭い画面', narrow],
  ...EMPTY_CASES.map(([name, opts, adds]) => [name, b => mealEmpty(b, name, opts, adds)]),
  ...FAIL_CASES.map(([name, ...rest]) => [`${name}：取得の失敗`, b => failures(b, name, ...rest)]),
  ['通信エラー', b => failureReason(b, 'network', '通信エラー', '通信エラー')],
  ['エラーのページ', b => failureReason(b, 'html', 'GAS がエラーのページを返したとき', '確認用のエラーページ')],
].filter(([name]) => !only || name === only);
if (!scenes.length) throw new Error(`「${only}」という場面はありません`);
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

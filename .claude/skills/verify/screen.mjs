// 画面の確認：偽のデータで index.html を開き、4つのタブと、取得に失敗したときの表示を確かめる
// 本番の GAS には一切通信しない（GAS_URL への通信は偽の返事に差し替え、それ以外の通信は止めて失敗にする）
import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'node:fs';
import path from 'node:path';
import { APP_ROOT, OUTPUT_DIR } from './lib/app-root.mjs';
import { launch, sleep } from './lib/browser.mjs';
import { DUMMY_KEY, NOW, createBackend, meal } from './lib/fixtures.mjs';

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
async function openApp(browser, mode, { backend = createBackend(), patch = d => d } = {}) {
  const app = { mode, reads: [], writes: [], problems: [], backend };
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
    let data = p.type === 'get' ? backend.read(p) : app.mode === 'ok' ? backend.write(p) : null;
    if (p.action === 'getAll') data = patch(data);
    if (data === undefined) {
      app.problems.push(`予定していない GAS への通信を止めました：type=${p.type} action=${p.action}`);
      return 'fail';
    }
    if (p.type === 'get') app.reads.push(p.action); else app.writes.push(p);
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
  await click(app, '#todo-panel .todo-cats .chip', '買う物');
  await settle(app);
  await checkTab(app, 'やること（買い物）', 'todo', ['みほんスーパー', 'みほんマート：見本100円引き'], '3-todo-shop.png');
  const single = await app.page.eval(() => [...document.querySelectorAll('.todo-card')].find(c => c.textContent.includes('見本の買い物')).querySelector('.todo-card-hint').textContent);
  check('やること（買い物）：店が1つのリストには店名が付かない', single === '見本100円引き', single);
  await click(app, '#todo-panel .todo-cats .chip', '家のこと');
  await settle(app);
  await click(app, '#todo-panel .todo-card', '見本の家事');
  await settle(app);
  await checkTab(app, 'やること（リストの中）', 'todo', ['見本の床そうじ', '今日', '見本のフィルター交換', '3日遅れ（1/6（水））', '見本のごみ出し', '1/13（水） 8:00', 'とても長い名前を付けた見本のやること'], '3-todo-list.png');

  await openTab(app, 'cal');
  await checkTab(app, '予定', 'cal', ['2027年1月', '見本の旅行', '見本会', '見本記念日', '見本の書類を出す', '元日', '献立の確認 2件'], '4-cal.png');
  check('予定（月）：マス目には夕飯を出さない', !(await app.page.eval(() => document.getElementById('cal-month').innerText)).includes('夕飯'));
  await click(app, '#cal-panel .cal-cell.today');
  await settle(app);
  await checkTab(app, '予定（週の一覧）', 'cal', ['名前が長くて週の一覧で折り返す見本の打ち合わせの予定', '13:00', '見本会', '見本の旅行（〜1/7）', '献立の確認 2件'], '4-cal-week.png');
  await scrollToDay(app, '2027-01-10');
  await shoot(app, '4-cal-week-meal.png');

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
const scrollToDay = (app, k) => app.page.eval(k => { const s = document.querySelector('.cal-wscroll'); s.scrollTop = document.querySelector(`.cal-wrow[data-k="${k}"]`).offsetTop; }, k);
const dayText = (app, k) => app.page.eval(k => document.querySelector(`.cal-wrow[data-k="${k}"] .cal-witems`).innerText, k);
const hasDay = (app, k, text, on = true) => app.page.waitFor((k, t, on) => document.querySelector(`.cal-wrow[data-k="${k}"] .cal-witems`).innerText.includes(t) === on, [k, text, on], 3000);
const banner = app => app.page.eval(() => document.querySelector('.cal-wbanner').innerText);
const shownText = (app, sel, text) => app.page.waitFor((s, t) => [...document.querySelectorAll(s)].some(e => e.innerText.includes(t)), [sel, text], 4000);
const undoText = app => app.page.eval(() => { const b = document.getElementById('undo-bar'); return b.classList.contains('show') ? b.innerText : ''; });
const mealRow = (app, title) => app.backend.rows('献立').filter(r => r.title === title);
const fill = (app, sel, value) => app.page.eval((s, v) => { const e = document.querySelector(s); e.value = v; ['input', 'change'].forEach(t => e.dispatchEvent(new Event(t, { bubbles: true }))); }, sel, value);
const settled = app => app.page.waitFor(() => !meal.ops, [], 5000);
// 予定タブの週の一覧を開いたところまで進める
async function openWeek(browser, meals, rules = []) {
  const app = await openApp(browser, 'ok', { backend: createBackend({ meals, rules }) });
  await app.page.waitFor(() => document.readyState === 'complete', [], 20000);
  await openTab(app, 'cal');
  await click(app, '#cal-panel .cal-cell.today');
  await settle(app);
  await scrollToDay(app, '2027-01-08');
  return app;
}
const nabe = o => meal('m1', '見本鍋', { ingredients: '見本白菜,見本肉', missing: '見本豆腐', confidence: '高', reason: '見本の理由', ...o });
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const wrote = (w, o) => !!w && Object.entries(o).every(([k, v]) => w[k] === v);

async function mealReview(browser) {
  const app = await openWeek(browser, [nabe()]);
  check('献立の確認：週の一覧の上に件数が出る', (await banner(app)).includes('献立の確認 1件'), await banner(app));
  await tap(app, '.cal-wbanner button');
  const chips = await app.page.eval(() => {
    const box = document.querySelector('.meal-days').getBoundingClientRect();
    return [...document.querySelectorAll('.meal-day')].map(e => { const r = e.getBoundingClientRect(); return { k: e.dataset.k, text: e.innerText, seen: r.left >= box.left - 1 && r.right <= box.right + 1 }; });
  });
  check('献立の確認：日のチップが昨日から6日先まで出る', eq(chips.map(c => c.k), [8, 9, 10, 11, 12, 13, 14, 15].map(d => `2027-01-${String(d).padStart(2, '0')}`)), JSON.stringify(chips.map(c => c.k)));
  check('献立の確認：最初は今日が見える', chips[1]?.seen && !chips[0].seen);
  check('献立の確認：チップにその日の予定が出る', chips[1]?.text.includes('見本会'), chips[1]?.text);
  check('献立の確認：名前・材料・理由・確度が出る', await app.page.eval(() => ['見本鍋', '見本白菜、見本肉', '見本の理由', '確度 高', '見本豆腐'].every(t => document.getElementById('tm-body').innerText.includes(t))));
  await shoot(app, '6-meal-review.png');

  await tap(app, '.meal-day[data-k="2027-01-11"]');
  check('日を選ぶ：週の一覧にすぐ出る', await hasDay(app, '2027-01-11', '夕飯：見本鍋'), await dayText(app, '2027-01-11'));
  await settled(app);
  check('日を選ぶ：date と status が送られる', app.writes.length === 1 && wrote(app.writes[0], { type: 'meal', action: 'edit', id: 'm1', date: '2027-01-11', status: '予定' }), JSON.stringify(app.writes));
  check('日を選ぶ：「献立の確認」が消える', !(await banner(app)) && !(await app.page.eval(() => document.getElementById('tm-backdrop').classList.contains('show'))));
  check('日を選ぶ：期限がなければ知らせない', !(await undoText(app)).includes('過ぎる'), await undoText(app));
  check('日を選ぶ：「取り消す」の帯の文が途中で切れない', await app.page.eval(() => { const s = document.querySelector('#undo-bar span'); return s.scrollWidth <= s.clientWidth; }), await undoText(app));
  await shoot(app, '6-meal-undo.png');

  await tap(app, '#undo-bar button');
  await settled(app);
  check('取り消す：確認待ちに戻り、夕飯が消える', await hasDay(app, '2027-01-11', '夕飯：', false) && (await banner(app)).includes('献立の確認 1件') && eq([mealRow(app, '見本鍋')[0].status, mealRow(app, '見本鍋')[0].date], ['', '']), JSON.stringify(mealRow(app, '見本鍋')));

  await tap(app, '.cal-wbanner button');
  await tap(app, '.meal-day[data-k="2027-01-08"]');
  await settled(app);
  check('昨日を選ぶ：昨日の夕飯として入る', await hasDay(app, '2027-01-08', '夕飯：見本鍋') && mealRow(app, '見本鍋')[0].date === '2027-01-08');
  checkClean(app, '献立の確認');
  await app.page.close();
}

async function mealWrong(browser) {
  const app = await openWeek(browser, [nabe(), meal('m2', '見本丼'), meal('m3', '見本汁', { useBy: '2027-01-10' })], [{ id: 'r1', kind: '見本', content: '見本の決まり', status: '候補', updatedAt: '' }]);
  check('献立の確認：決まりの候補も数える', (await banner(app)).includes('献立の確認 4件'), await banner(app));
  await tap(app, '.cal-wbanner button');
  await tap(app, '.import-info .row-action', '違う');
  await shoot(app, '6-meal-wrong.png');
  await tap(app, '.meal-wrong .chip', '間食');
  await settled(app);
  check('違う：理由が note に入る', wrote(app.writes.at(-1), { id: 'm1', status: '違う', note: '間食' }), JSON.stringify(app.writes));
  check('違う：週の一覧に出ない', !(await app.page.eval(() => document.querySelector('.cal-wlist').innerText)).includes('見本鍋'));

  await tap(app, '.import-info .row-action', '直す');
  await fill(app, '#tm-body textarea', '見本丼（大盛り）');
  await shoot(app, '6-meal-fix.png');
  await tap(app, '#tm-body .meal-actions button', 'あとで決める');
  await settled(app);
  const fixed = mealRow(app, '見本丼(大盛り)')[0]; // 保存時に NFKC でそろえる
  check('直す：直した名前で、日が未定の予定になる', fixed?.id === 'm2' && fixed.status === '予定' && fixed.date === '', JSON.stringify(app.writes.at(-1)));

  await tap(app, '.meal-day[data-k="2027-01-11"]');
  await settled(app);
  check('期限を過ぎる日：入れたうえで知らせる', await hasDay(app, '2027-01-11', '夕飯：見本汁') && (await undoText(app)).includes('期限（1/10）を過ぎる日です'), await undoText(app));
  check('期限を過ぎる日：週の一覧でも分かる', await hasDay(app, '2027-01-11', '期限 1/10 を過ぎています') && await app.page.eval(() => !!document.querySelector('.cal-wrow[data-k="2027-01-11"] .meal.over')));
  await shoot(app, '6-meal-over.png');
  await tap(app, '#undo-bar button');
  await settled(app);
  await tap(app, '.meal-day[data-k="2027-01-10"]');
  await settled(app);
  check('期限の当日：知らせない', await hasDay(app, '2027-01-10', '夕飯：見本汁') && !(await undoText(app)).includes('過ぎる') && !(await dayText(app, '2027-01-10')).includes('過ぎ'), await undoText(app));

  await tap(app, '.import-info .row-action', '今後もこうする');
  await settled(app);
  check('決まり：「今後もこうする」で有効になる', app.backend.rows('献立の決まり')[0].status === '' && !(await banner(app)), JSON.stringify(app.writes.at(-1)));
  checkClean(app, '献立の「違う」・期限・決まり');
  await app.page.close();
}

async function mealWeek(browser) {
  const app = await openWeek(browser, [nabe({ status: '予定', date: '2027-01-12' })]);
  const collapsed = await dayText(app, '2027-01-12');
  check('予定が4件の日：たたんでも夕飯が見える', ['重なる見本1', '重なる見本2', 'ほか2件', '夕飯：見本鍋'].every(t => collapsed.includes(t)) && !collapsed.includes('重なる見本3'), collapsed);
  const adds = await app.page.eval(() => [...document.querySelectorAll('.meal-add')].map(e => e.closest('.cal-wrow').dataset.k));
  check('「＋ 夕飯」：今日から7日先までの、決まっていない日だけに出る', eq(adds, [9, 10, 11, 13, 14, 15, 16].map(d => `2027-01-${String(d).padStart(2, '0')}`)), adds.join());

  // 買い物リストに入れる（夕飯はたたんだままでも、タップで編集シートが開く）
  await tap(app, '.cal-wrow[data-k="2027-01-12"] .meal');
  check('夕飯のタップ：編集シートが開く', await shownText(app, '#tm-title', '夕飯を編集'));
  await shoot(app, '7-meal-edit.png');
  await tap(app, '.meal-missing .row-action', '買い物リストに入れる');
  check('買い物リスト：選ぶまでは入れない', !app.writes.length && await shownText(app, '#toast', '入れる買い物リストを選んでください'));
  await fill(app, '.meal-list', 'l4');
  await tap(app, '.meal-missing .row-action', '買い物リストに入れる');
  await settled(app);
  const tofu = () => app.backend.rows('リマインダー').filter(r => r.title === '見本豆腐');
  check('買い物リスト：選んだリストに1件足され、「足りないかも」から消える', tofu().length === 1 && tofu()[0].listId === 'l4' && tofu()[0].memo === '献立：見本鍋 1/12\n店：みほんマート/みほん商店'
    && !mealRow(app, '見本鍋')[0].missing && await app.page.waitFor(() => !document.querySelector('.meal-missing').innerText, [], 3000), JSON.stringify(tofu()));
  check('買い物リスト：やることタブの一覧にも入る', await app.page.eval(() => todo.items.filter(i => i.title === '見本豆腐').length === 1));

  // もう1回分
  await tap(app, '#tm-body button', 'もう1回分を残す');
  await settled(app);
  const copies = mealRow(app, '見本鍋');
  check('もう1回分：日が未定の同じ献立が1件増える', copies.length === 2 && copies[1].date === '' && copies[1].status === '予定' && copies[1].ingredients === copies[0].ingredients, JSON.stringify(copies));
  await tap(app, '#tm-close');
  await scrollToDay(app, '2027-01-12');
  await tap(app, '.cal-wrow[data-k="2027-01-14"] .meal-add');
  await shoot(app, '7-meal-add.png');
  await tap(app, '#tm-body .tm-row', '見本鍋');
  await settled(app);
  check('「＋ 夕飯」：日が未定の献立から選べる', await hasDay(app, '2027-01-14', '夕飯：見本鍋') && mealRow(app, '見本鍋')[1].date === '2027-01-14');

  // 手入力（HTML として読まれない）
  const name = '<b>見本カレー</b>';
  await tap(app, '.cal-wrow[data-k="2027-01-13"] .meal-add');
  await fill(app, '.meal-new input', name);
  await tap(app, '.meal-new button');
  await settled(app);
  check('手入力：新しい献立が足され、文字のまま出る', await hasDay(app, '2027-01-13', `夕飯：${name}`) && mealRow(app, name)[0]?.source === '手入力', await dayText(app, '2027-01-13'));

  // 編集：1日に2つ入れる
  await tap(app, '.cal-wrow[data-k="2027-01-13"] .meal');
  await fill(app, '.meal-date input', '2027-01-14');
  await tap(app, '#tm-foot button', '保存');
  await settled(app);
  check('編集：日を変えられる・1日に2つ入る', await hasDay(app, '2027-01-14', name) && await hasDay(app, '2027-01-14', '見本鍋') && await hasDay(app, '2027-01-13', '＋ 夕飯'), await dayText(app, '2027-01-14'));

  // ほかの端末で変わっていたら、上書きせずに今の内容を出す
  const other = app.backend.rows('献立').find(r => r.title === name);
  app.backend.write({ type: 'meal', action: 'edit', key: DUMMY_KEY, id: other.id, was: { ...other }, date: '2027-01-15' });
  await tap(app, '.cal-wrow[data-k="2027-01-14"] .meal', '見本カレー');
  await fill(app, '.meal-date input', '2027-01-13');
  await tap(app, '#tm-foot button', '保存');
  check('2人が続けて変えたとき：上書きせず、最新の内容になる', await shownText(app, '#toast', 'ほかの端末で変更されています') && await hasDay(app, '2027-01-15', name) && mealRow(app, name)[0].date === '2027-01-15', await dayText(app, '2027-01-15'));
  checkClean(app, '週の一覧の夕飯');
  await app.page.close();
}

async function mealList(browser) {
  const app = await openWeek(browser, [nabe({ missing: '見本スポンジ,見本ねぎ' })]);
  await tap(app, '.cal-wbanner button');
  await fill(app, '.meal-list', 'l3');
  await tap(app, '.meal-missing .row-action', '買い物リストに入れる');
  check('買い物リスト：同じ名前のまだの品目があれば足さず、知らせる', await shownText(app, '#toast', 'すでに入っています') && app.backend.rows('リマインダー').filter(r => r.title === '見本スポンジ').length === 1 && mealRow(app, '見本鍋')[0].missing === '見本ねぎ');
  await tap(app, '.meal-missing .row-action', '家にある');
  await settled(app);
  check('家にある：「足りないかも」から外れ、買い物リストには入らない', !mealRow(app, '見本鍋')[0].missing && !app.backend.rows('リマインダー').some(r => r.title === '見本ねぎ'));
  // 送れなかったときは元に戻る
  app.mode = 'network';
  await tap(app, '.meal-day[data-k="2027-01-11"]');
  check('送れなかったとき：確認待ちに戻り、理由が出る', await shownText(app, '#toast', '通信エラー') && await hasDay(app, '2027-01-11', '夕飯：', false) && (await banner(app)).includes('献立の確認 1件'));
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
  await expectTexts(app, `${name}：在庫が開く`, 'stock', ['見本クラッカー']);
  for (const [tab, text] of [['coupon', '見本100円引き'], ['todo', '見本の家事'], ['cal', '見本の旅行']]) {
    await openTab(app, tab);
    await expectTexts(app, `${name}：${tab} が開く`, tab, [text]);
    await checkLayout(app, `${name}：${tab}`, tab);
  }
  await click(app, '#cal-panel .cal-cell.today');
  await settle(app);
  const n = await app.page.eval(() => [document.querySelectorAll('.meal-add').length, document.querySelectorAll('.import-banner.meal').length]);
  check(`${name}：「献立の確認」は出ない・「＋ 夕飯」は${adds}日`, eq(n, [adds, 0]), n.join());
  check(`${name}：起動時の通信は増えていない`, app.reads.filter(a => a === 'getAll').length === 1 && !app.reads.includes('getMeals'), app.reads.join());
  checkClean(app, name);
  await app.page.close();
}

// ---------- 取得に失敗したとき ----------
const RETRY = 'もう一度読み込む';
const FAIL_CASES = [
  ['在庫', 'stock', '読み込みに失敗しました', '見本クラッカー'],
  ['クーポン', 'coupon', '読み込みに失敗しました', '見本100円引き'],
  ['やること', 'todo', '読み込みに失敗しました', '見本の家事'],
  ['予定', 'cal', '予定を読めませんでした', '見本の旅行'],
];
// 失敗を出すまで再試行を待つので、タブごとに別の場面にして同時に進める
async function failures(browser, name, tab, message, item) {
  const app = await openApp(browser, 'gas');
  await app.page.waitFor(() => document.readyState === 'complete', [], 20000); // 読み込みの前にタブを押さない
  if (tab !== 'stock') await openTab(app, tab);
  // 画面は 1.5秒・3秒 待って再試行してから失敗を出すので、長めに待つ
  await expectTexts(app, `${name}：取得の失敗の理由とボタンが出る`, tab, [message, '確認用のエラーです', RETRY], 15000);
  if (tab === 'stock') await shoot(app, '5-error.png');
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
  await expectTexts(app, `${name}：理由とボタンが出る`, 'stock', ['読み込みに失敗しました', reason, RETRY], 15000);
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
  ['週の一覧の夕飯', mealWeek],
  ['足りない具材', mealList],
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

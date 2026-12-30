// Edge をヘッドレスで動かす小さな部品（パッケージなし。Node の WebSocket で Edge の DevTools プロトコルを使う）
//
// 外との通信は二重に止める
//   1. Edge の起動時の設定で、Google Fonts 以外の名前解決をすべて失敗させる（下の仕組みから漏れても、外には出られない）
//   2. ページの通信はすべてここで受け、呼び出し側の route() が決めた返事を返す
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const FONT_HOSTS = ['fonts.googleapis.com', 'fonts.gstatic.com'];
export const sleep = ms => new Promise(r => setTimeout(r, ms));

function findBrowser() {
  const candidates = [
    process.env.VERIFY_BROWSER,
    ...[process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA].filter(Boolean)
      .map(d => path.join(d, 'Microsoft/Edge/Application/msedge.exe')),
  ].filter(Boolean);
  const found = candidates.find(f => fs.existsSync(f));
  if (!found) throw new Error('Edge が見つかりません。環境変数 VERIFY_BROWSER に Edge か Chrome の実行ファイルを指定してください');
  return found;
}

export async function launch() {
  // ふだんの Edge とは別の、空のプロファイルを使う（保存してある本物の合言葉には触れない）
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'kurashilog-verify-'));
  const proc = spawn(findBrowser(), [
    '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
    `--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, ${FONT_HOSTS.map(h => 'EXCLUDE ' + h).join(', ')}`,
    '--no-proxy-server', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-sync',
    '--disable-background-networking', '--disable-component-update', '--hide-scrollbars',
    // いくつかのページを同時に動かすので、裏に回ったページの動きを遅くさせない
    '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', '--disable-background-timer-throttling',
    'about:blank',
  ], { stdio: 'ignore' });
  let spawnError = null;
  proc.on('error', e => { spawnError = e; });
  const exited = new Promise(r => proc.once('exit', r));
  const cleanup = async () => {
    if (proc.exitCode === null && !spawnError) { proc.kill(); await Promise.race([exited, sleep(5000)]); }
    // Edge が終わった直後はファイルがまだ使われていることがあるので、少し待ちながら消す
    try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 }); }
    catch { console.warn(`一時プロファイルを消せませんでした：${profile}`); }
  };

  try {
    const portFile = path.join(profile, 'DevToolsActivePort');
    let lines = [];
    for (let i = 0; i < 150 && lines.length < 2; i++) {
      if (spawnError) throw spawnError;
      await sleep(100);
      try { lines = fs.readFileSync(portFile, 'utf8').split('\n').filter(Boolean); } catch { /* まだ起動中 */ }
    }
    if (lines.length < 2) throw new Error('Edge が15秒以内に起動しませんでした');
    const cdp = await connect(`ws://127.0.0.1:${lines[0].trim()}${lines[1].trim()}`);
    return {
      newPage: opts => newPage(cdp, opts),
      async close() {
        await Promise.race([cdp.send('Browser.close').catch(() => {}), sleep(2000)]);
        await Promise.race([exited, sleep(5000)]);
        await cleanup();
      },
    };
  } catch (e) { await cleanup(); throw e; }
}

async function connect(url) {
  const ws = new WebSocket(url);
  await new Promise((ok, ng) => { ws.onopen = ok; ws.onerror = () => ng(new Error('Edge に接続できませんでした')); });
  let seq = 0;
  const waiting = new Map(), sessions = new Map();
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    if (m.id) {
      const w = waiting.get(m.id);
      waiting.delete(m.id);
      if (m.error) w.ng(new Error(`${w.method}: ${m.error.message}`)); else w.ok(m.result);
    } else sessions.get(m.sessionId)?.(m.method, m.params);
  };
  ws.onclose = () => { waiting.forEach(w => w.ng(new Error('Edge との接続が切れました'))); waiting.clear(); };
  return {
    send: (method, params = {}, sessionId) => new Promise((ok, ng) => {
      if (ws.readyState !== WebSocket.OPEN) { ng(new Error('Edge との接続が切れています')); return; }
      waiting.set(++seq, { ok, ng, method });
      ws.send(JSON.stringify({ id: seq, method, params, sessionId }));
    }),
    listen: (sessionId, fn) => sessions.set(sessionId, fn),
  };
}

// route({url, method, body}) の返り値（Promise でもよい。遅い返事を作るとき）：{status, type, body} … その内容を返す ／ 'fail' … 通信エラーにする
// Google Fonts だけは本物を読む（文字の幅が実際と同じでないと、はみ出しを見られないため）
// initScript：ページのスクリプトより先に動かす JavaScript
async function newPage(cdp, { width, height, route, initScript }) {
  const { browserContextId } = await cdp.send('Target.createBrowserContext');
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank', browserContextId });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const send = (method, params) => cdp.send(method, params, sessionId);
  const errors = []; // JavaScript のエラー（捕まえられなかったもの・console.error）
  let closed = false;

  cdp.listen(sessionId, (method, p) => {
    if (method === 'Runtime.exceptionThrown') {
      const d = p.exceptionDetails;
      errors.push(`${d.exception?.description || d.text}（${(d.url || '').split('/').slice(3).join('/')}:${d.lineNumber + 1}）`);
    } else if (method === 'Runtime.consoleAPICalled' && (p.type === 'error' || p.type === 'assert')) {
      errors.push('console.error: ' + p.args.map(a => a.value ?? a.description).join(' '));
    } else if (method === 'Fetch.requestPaused') {
      answer(p).catch(e => { if (!closed) errors.push('確認用の通信の差し替えに失敗: ' + e.message); });
    }
  });
  async function answer({ requestId, request }) {
    const url = new URL(request.url);
    if (url.protocol === 'data:' || url.protocol === 'blob:' || FONT_HOSTS.includes(url.hostname)) return send('Fetch.continueRequest', { requestId });
    const body = request.postData ?? (request.hasPostData ? (request.postDataEntries || []).map(e => Buffer.from(e.bytes || '', 'base64').toString()).join('') : '');
    const res = await route({ url, method: request.method, body });
    if (res === 'fail') return send('Fetch.failRequest', { requestId, errorReason: 'ConnectionFailed' });
    return send('Fetch.fulfillRequest', {
      requestId, responseCode: res.status || 200,
      responseHeaders: [{ name: 'Content-Type', value: res.type }, { name: 'Access-Control-Allow-Origin', value: '*' }],
      body: Buffer.from(res.body).toString('base64'),
    });
  }

  await Promise.all([
    send('Page.enable'), send('Runtime.enable'), send('Fetch.enable', { patterns: [{ urlPattern: '*' }] }),
    send('Emulation.setTimezoneOverride', { timezoneId: 'Asia/Tokyo' }),
    send('Emulation.setLocaleOverride', { locale: 'ja-JP' }),
    // ウィンドウの最小幅（約500px）とは関係なく、iPhone と同じ幅にできる
    send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: true }),
    send('Page.addScriptToEvaluateOnNewDocument', { source: initScript }),
  ]);

  const page = {
    errors,
    goto: url => send('Page.navigate', { url }),
    // fn をページの中で動かして結果を返す
    async eval(fn, ...args) {
      const r = await send('Runtime.evaluate', { expression: `(${fn})(...${JSON.stringify(args)})`, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      return r.result.value;
    },
    // fn が true になるまで待つ。間に合わなければ false
    async waitFor(fn, args = [], timeoutMs = 10000) {
      const end = Date.now() + timeoutMs;
      for (;;) {
        if (await page.eval(fn, ...args)) return true;
        if (Date.now() > end) return false;
        await sleep(50);
      }
    },
    // 本物の指やマウスと同じく、座標を押す
    async clickAt({ x, y }) {
      const at = { x, y, button: 'left', clickCount: 1 };
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...at });
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...at });
    },
    // マウスを押したまま points の順に動かして離す
    async drag(points) {
      const at = p => ({ x: p[0], y: p[1], button: 'left', buttons: 1, clickCount: 1 });
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...at(points[0]) });
      for (const p of points.slice(1)) { await sleep(40); await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...at(p) }); }
      await sleep(120); // 止めてから離す（はじいたことにしない）
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...at(points.at(-1)) });
    },
    async screenshot(file) {
      const { data } = await send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(file, Buffer.from(data, 'base64'));
    },
    async close() { closed = true; await cdp.send('Target.disposeBrowserContext', { browserContextId }); },
  };
  return page;
}

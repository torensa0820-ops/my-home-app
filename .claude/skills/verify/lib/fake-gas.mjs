// gas/ のコードを、メモリの中の偽のシートで動かす（Google には一切つながらない）
// 確かめられるのは、このアプリのコードの判断（どの行に何を書くか）まで。本物のシートの書式や速さは分からない
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { APP_ROOT } from './app-root.mjs';

const A1 = a => { const [, c, r] = a.match(/^([A-Z]+)(\d+)$/); return [Number(r), [...c].reduce((n, x) => n * 26 + x.charCodeAt(0) - 64, 0)]; };

class FakeSheet {
  constructor(name, values = []) { this.name = name; this.values = values.map(r => [...r]); this.formats = {}; this.writes = 0; }
  getName() { return this.name; }
  getLastRow() { return this.values.length; }
  getLastColumn() { return Math.max(0, ...this.values.map(r => r.length)); }
  getMaxRows() { return 1000; }
  getMaxColumns() { return 26; }
  getDataRange() { return this.getRange(1, 1, Math.max(1, this.getLastRow()), Math.max(1, this.getLastColumn())); }
  set(row, col, v) {
    while (this.values.length < row) this.values.push([]);
    const r = this.values[row - 1];
    while (r.length < col) r.push('');
    r[col - 1] = v;
    this.writes++;
  }
  getRange(row, col, rows = 1, cols = 1) {
    return {
      getValues: () => Array.from({ length: rows }, (_, i) => Array.from({ length: cols }, (_, j) => this.values[row - 1 + i]?.[col - 1 + j] ?? '')),
      setValues: vs => vs.forEach((r, i) => r.forEach((v, j) => this.set(row + i, col + j, v))),
      setValue: v => { for (let i = 0; i < rows; i++) for (let j = 0; j < cols; j++) this.set(row + i, col + j, v); },
      setNumberFormat: f => { this.formats[col] = f; },
    };
  }
  getRangeList(list) { return { setValue: v => list.map(A1).forEach(([r, c]) => this.set(r, c, v)) }; }
  appendRow(row) { this.values.push([...row]); this.writes++; }
  deleteRow(n) { this.values.splice(n - 1, 1); this.writes++; }
  deleteRows(n, count) { this.values.splice(n - 1, count); this.writes++; }
}

// now：コードから見える「今」。sheets：{シート名: 行のオブジェクトの配列}（見出しは行のキー）。key：偽の合言葉。props：スクリプトプロパティ
export function createFakeGas({ now, key, sheets = {}, props = {} }) {
  const book = new Map(), logs = [], sent = []; // sent：Discord に送ろうとした内容（送らない）
  const properties = { APP_KEY: key, ...props };
  const lock = { held: 0, taken: 0 };
  let uuid = 0;
  const ss = {
    getSheetByName: n => book.get(n) || null,
    insertSheet: n => { const s = new FakeSheet(n); book.set(n, s); return s; },
  };
  const getLock = () => ({
    waitLock() { if (lock.held) throw new Error('ロックが重なっています'); lock.held++; lock.taken++; },
    tryLock() { if (lock.held) return false; lock.held++; lock.taken++; return true; },
    releaseLock() { lock.held--; },
  });
  const pad = n => String(n).padStart(2, '0');
  const ctx = vm.createContext({
    console, setTimeout,
    Logger: { log: s => logs.push(String(s)) },
    SpreadsheetApp: { getActiveSpreadsheet: () => ss, flush() {} },
    LockService: { getScriptLock: getLock },
    PropertiesService: { getScriptProperties: () => ({
      getProperty: k => properties[k] ?? null, setProperty: (k, v) => { properties[k] = String(v); }, deleteProperty: k => { delete properties[k]; },
    }) },
    ContentService: { MimeType: {}, createTextOutput: text => ({ text, setMimeType() { return this; } }) },
    UrlFetchApp: { fetch: (url, o) => { sent.push(JSON.parse(o.payload)); return { getResponseCode: () => 204 }; } },
    Utilities: {
      sleep() {},
      getUuid: () => `00000000-0000-4000-8000-${String(++uuid).padStart(12, '0')}`,
      // 日本時間だけ（テストは TZ=Asia/Tokyo で動かす）
      formatDate: (d, tz, f) => f.replace(/yyyy|MM|dd|HH|mm|ss/g, t => ({ yyyy: d.getFullYear(), MM: pad(d.getMonth() + 1), dd: pad(d.getDate()), HH: pad(d.getHours()), mm: pad(d.getMinutes()), ss: pad(d.getSeconds()) })[t]),
    },
  });
  vm.runInContext(`{ let at; const Real = Date; at = ${Date.parse(now)}; globalThis.setNow = t => { at = t; };
    globalThis.Date = class Date extends Real { constructor(...a) { if (a.length) super(...a); else super(at); } static now() { return at; } }; }`, ctx);
  const dir = path.join(APP_ROOT, 'gas');
  for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.js'))) vm.runInContext(fs.readFileSync(path.join(dir, f), 'utf8'), ctx, { filename: f });

  const toDate = v => (v instanceof Date ? vm.runInContext(`new Date(${v.getTime()})`, ctx) : v);
  // 見出しは行のキーを合わせたもの。行がなければ headers を使う
  const put = (name, rows, headers = []) => {
    const cols = [...new Set([...headers, ...rows.flatMap(r => Object.keys(r))])];
    book.set(name, new FakeSheet(name, [cols, ...rows.map(r => cols.map(c => toDate(r[c] ?? '')))]));
  };
  Object.entries(sheets).forEach(([name, rows]) => put(name, rows));
  return {
    logs, lock, book, put, sent,
    run: code => vm.runInContext(code, ctx),
    setNow: t => { ctx.setNow(Date.parse(t)); }, // コードから見える「今」を進める
    rows: name => { const [head, ...rest] = book.get(name).values; return rest.map(r => Object.fromEntries(head.map((c, i) => [c, r[i] ?? '']))); },
    // 画面からのリクエストと同じ入口（doPost）から呼ぶ
    post: payload => JSON.parse(ctx.doPost({ postData: { contents: JSON.stringify({ key, ...payload }) } }).text),
  };
}

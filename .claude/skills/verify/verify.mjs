// 動作確認をまとめて行う：node .claude/skills/verify/verify.mjs
// 日付計算などのテストと画面の確認を同時に動かし、1つでも失敗すれば 1 で終わる
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { SKILL_DIR } from './lib/app-root.mjs';

if (Number(process.versions.node.split('.')[0]) < 22) {
  console.error('Node.js 22 以上が必要です');
  process.exit(1);
}
const testDir = path.join(SKILL_DIR, 'tests');
const tests = fs.readdirSync(testDir).filter(f => f.endsWith('.test.mjs')).map(f => path.join(testDir, f));

const run = (name, args) => new Promise(done => {
  const p = spawn(process.execPath, args, { env: { ...process.env, TZ: 'Asia/Tokyo' } });
  let out = '';
  p.stdout.setEncoding('utf8').on('data', d => { out += d; });
  p.stderr.setEncoding('utf8').on('data', d => { out += d; });
  p.on('error', e => { out += e.stack; done({ name, out, ok: false }); });
  p.on('close', code => done({ name, out, ok: code === 0 }));
});
const parts = await Promise.all([
  run('日付計算・共通の判定・GAS の構文', ['--test', '--test-reporter=spec', ...tests]),
  run('画面', [path.join(SKILL_DIR, 'screen.mjs')]),
]);
for (const { name, out } of parts) console.log(`\n===== ${name} =====\n${out.trim()}`);
console.log('\n===== 結果 =====');
for (const { name, ok } of parts) console.log(`${ok ? '✓ 成功' : '✗ 失敗'}：${name}`);
process.exitCode = parts.every(p => p.ok) ? 0 : 1;

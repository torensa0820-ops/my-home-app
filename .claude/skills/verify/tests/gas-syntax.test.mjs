// gas/ の全ファイルを、実行せずに構文だけ確かめる
// GAS は全ファイルを1つの場所で動かすので、つなげて読み、ファイルをまたいだ const の重なりも見つける
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { APP_ROOT } from '../lib/app-root.mjs';

const dir = path.join(APP_ROOT, 'gas');
const files = fs.readdirSync(dir).filter(f => f.endsWith('.js'));
const read = f => fs.readFileSync(path.join(dir, f), 'utf8');

for (const f of files) test(`構文：gas/${f}`, () => { new vm.Script(read(f), { filename: f }); });
test('構文：gas/ の全ファイルを合わせても名前が重ならない', () => {
  new vm.Script(files.map(read).join('\n;\n'), { filename: 'gas（全ファイル）' });
});

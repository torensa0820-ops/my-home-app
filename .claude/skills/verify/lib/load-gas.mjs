// gas/ の共通ファイル（素の JavaScript）を、書き写さずにそのまま読み込む。関数はグローバルになる
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { APP_ROOT } from './app-root.mjs';

export function loadGas(name) {
  const file = path.join(APP_ROOT, 'gas', name);
  vm.runInThisContext(fs.readFileSync(file, 'utf8'), { filename: file });
}

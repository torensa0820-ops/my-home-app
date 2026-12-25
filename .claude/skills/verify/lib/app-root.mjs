// 確かめるアプリの場所。ふだんはこのリポジトリ。
// VERIFY_ROOT があればそこを見る（わざと壊した一時コピーを確かめる self-check.mjs が使う）
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const SKILL_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const REPO_ROOT = path.resolve(SKILL_DIR, '../../..');
export const APP_ROOT = process.env.VERIFY_ROOT || REPO_ROOT;
export const OUTPUT_DIR = process.env.VERIFY_OUTPUT || path.join(SKILL_DIR, 'output');

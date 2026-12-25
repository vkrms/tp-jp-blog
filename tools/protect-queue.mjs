//   node tools/protect-queue.mjs --base <sha> --task writer|updater|editor|discover
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';
import { protectQueue, misplacedProposals } from './lib/protect-queue.mjs';

const ROOT = new URL('../', import.meta.url);
const arg = (name, d = '') => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : d; };
const path = new URL('content/queue.json', ROOT);
const base = JSON.parse(execFileSync('git', ['show', `${arg('base', 'HEAD')}:content/queue.json`], { cwd: ROOT, encoding: 'utf8' }));
const next = JSON.parse(fs.readFileSync(path, 'utf8'));
const out = protectQueue(base, next, arg('task'));
const moved = arg('task') === 'discover' ? misplacedProposals(base, next) : [];
if (moved.length) console.log(`очередь: темы перенесены в queue из чужого списка: ${moved.map((r) => r.keyword).join(', ')}`);
if (isDeepStrictEqual(out, next)) console.log('очередь: защищённые поля не менялись');
else {
  fs.writeFileSync(path, JSON.stringify(out, null, 1) + '\n');
  console.log('очередь: защищённые поля восстановлены из базового коммита');
}

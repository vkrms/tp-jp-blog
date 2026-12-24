// После проверки пересечения тем (tools/check-topic-overlap.mjs): убирает из content/queue.json ТОЛЬКО те
// предложения, которые модель признала дублями уже опубликованных статей, и вычищает их из findings, чтобы гейт
// не держал весь PR discover из-за одного кандидата (2026-12-03: один дубль заблокировал 3 хорошие темы, очередь
// осталась пустой). Если проверка не запускалась или упала — ничего не трогаем, решает гейт как раньше.
//   node tools/prune-topics.mjs
import fs from 'node:fs';
import { pruneDuplicates } from './lib/check-topic-overlap.mjs';
import { rememberDropped } from './lib/dropped-topics.mjs';
import { jstToday } from './lib/writer-brief.mjs';

const ROOT = new URL('../', import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, ROOT), 'utf8');
const write = (p, s) => fs.writeFileSync(new URL(p, ROOT), s);

let check;
try {
  check = JSON.parse(read('agent-out/overlap.json'));
} catch {
  console.log('нечего чистить: проверка пересечения тем не запускалась');
  process.exit(0);
}
if (check.error) {
  console.log(`нечего чистить: проверка пересечения тем не выполнена (${check.error}) — гейт решит, как раньше`);
  process.exit(0);
}

const file = JSON.parse(read('content/queue.json'));
const { dropped, kept } = pruneDuplicates(file.queue, check.findings, check.newKeywords ?? null);
if (!dropped.length) {
  console.log('дублей в очереди нет — чистить нечего');
  process.exit(0);
}

const why = new Map(check.findings.map((f) => [f.keyword, `повторяет ${f.existing_slug}: ${f.reason}`]));
const next = rememberDropped({ ...file, queue: kept }, dropped.map((q) => ({ ...q, reason: why.get(q.keyword) })), jstToday());
write('content/queue.json', JSON.stringify(next, null, 1) + '\n');

// Гейт читает findings: снимаем только те, что реально удалены из очереди. Если тема почему-то не нашлась —
// finding остаётся и PR держится, то есть страховка не ломается.
const removed = new Set(dropped.map((q) => q.keyword));
check.findings = (check.findings ?? []).filter((f) => !removed.has(f.keyword));
write('agent-out/overlap.json', JSON.stringify(check, null, 1) + '\n');

const note = [
  'Пересечение тем: дубли удалены из очереди, остальные предложения едут дальше:',
  ...dropped.map((q) => `- «${q.keyword}»`),
].join('\n');
const mdPath = new URL('agent-out/overlap.md', ROOT);
if (fs.existsSync(mdPath)) fs.appendFileSync(mdPath, `\n${note}\n`);
else write('agent-out/overlap.md', `${note}\n`);
console.log(note);

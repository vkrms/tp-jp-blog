// Проверка планов тем (tools/lib/check-plans.mjs).
//   node tools/check-plans.mjs --base <sha>   # новые темы после discover: неподходящие убираются из очереди
//   node tools/check-plans.mjs --all          # разовый прогон по открытым темам: только отчёт, файл не меняется
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { newPlans, openPlans, affiliateRule, buildMessages, parseFindings, toDrop } from './lib/check-plans.mjs';
import { askJson } from './lib/claims-run.mjs';
import { rememberDropped } from './lib/dropped-topics.mjs';
import { jstToday } from './lib/writer-brief.mjs';

const ROOT = new URL('../', import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, ROOT), 'utf8');
const all = process.argv.includes('--all');
const i = process.argv.indexOf('--base');
const base = i > 0 ? process.argv[i + 1] : 'HEAD';

let check = { items: 0 };
let md;
try {
  const file = JSON.parse(read('content/queue.json'));
  const { sources } = JSON.parse(read('content/sources.json'));
  const plans = all ? openPlans(file.queue) : newPlans(JSON.parse(execFileSync('git', ['show', `${base}:content/queue.json`], { cwd: ROOT, encoding: 'utf8' })).queue, file.queue);
  check = { items: plans.length };
  if (plans.length) {
    const excluded = JSON.parse(read('content/rules.json')).excluded_topics;
    const rule = affiliateRule(read('agents/rules.md'));
    const findings = (await Promise.all(plans.map((p) => askJson(buildMessages(p, excluded, sources, rule), (t) => parseFindings(t, p.keyword), check, 'seo-blog-plans')))).flat();
    const dropped = toDrop(plans, findings, sources);
    Object.assign(check, { findings, dropped });
    if (!all && dropped.length) {
      const gone = new Set(dropped.map((d) => d.keyword));
      check.removed = file.queue.filter((q) => gone.has(q.keyword)); // полные записи — в артефакте запуска, чтобы тему можно было вернуть
      const next = rememberDropped({ ...file, queue: file.queue.filter((q) => !gone.has(q.keyword)) }, dropped, jstToday());
      fs.writeFileSync(new URL('content/queue.json', ROOT), JSON.stringify(next, null, 1) + '\n');
    }
  }
  md = [
    `Проверка планов тем: проверено ${check.items}.`,
    ...(check.dropped ?? []).map((d) => `- ${all ? 'следует убрать' : 'убрана'} «${d.keyword}»: ${d.reason}`),
    ...(check.findings ?? []).filter((f) => f.problem !== 'excluded').map((f) => `- замечание по «${f.keyword}»: ${f.reason}`),
  ].join('\n');
} catch (e) {
  check.items ||= 1;
  check.error = e.message.slice(0, 200);
  md = `Проверка планов тем: **не выполнена** (${check.error}).`;
}
if (!all) {
  fs.mkdirSync(new URL('agent-out/', ROOT), { recursive: true });
  fs.writeFileSync(new URL('agent-out/plans.json', ROOT), JSON.stringify(check, null, 1) + '\n');
  fs.writeFileSync(new URL('agent-out/plans.md', ROOT), md + '\n');
}
console.log(md);

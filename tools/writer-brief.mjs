// Задание автору (tools/lib/writer-brief.mjs).
//   node tools/writer-brief.mjs                        какую тему writer получит сейчас и как идёт квота
//   node tools/writer-brief.mjs finalize --base <sha>  после запуска: отметить тему новой статьи в очереди
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { loadArticles, loadArticlesAt } from './lib/articles.mjs';
import { parsePolicy } from './lib/agent-gate.mjs';
import { pickBrief, renderBrief, finalizeQueue, affiliateShortage, jstToday } from './lib/writer-brief.mjs';

const ROOT = new URL('../', import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, ROOT), 'utf8');
const arg = (name, d = '') => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : d; };
const policy = parsePolicy(read('content/policy.yaml'));
const date = process.env.AGENT_PUBLISH_DATE || jstToday();

if (process.argv[2] === 'finalize') {
  const base = arg('base') || 'HEAD';
  const show = (f) => JSON.parse(execFileSync('git', ['show', `${base}:${f}`], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 << 20 }));
  const baseArticles = loadArticlesAt(base);
  const baseQueue = show('content/queue.json').queue;
  const known = new Set(baseArticles.map((a) => a.slug));
  const added = loadArticles().filter((a) => !known.has(a.slug));
  if (added.length !== 1) { console.log(`новых статей: ${added.length} — очередь не трогаем`); process.exit(0); }
  const file = JSON.parse(read('content/queue.json'));
  const brief = pickBrief({ policy, queue: baseQueue, articles: baseArticles, date });
  file.queue = finalizeQueue({ brief, baseQueue, newQueue: file.queue, article: added[0] });
  fs.writeFileSync(new URL('content/queue.json', ROOT), JSON.stringify(file, null, 1) + '\n');
  console.log(`${added[0].slug} → «${file.queue.find((q) => q.published_slug === added[0].slug)?.keyword ?? 'тема не найдена'}»`);
} else {
  const { queue } = JSON.parse(read('content/queue.json'));
  const articles = loadArticles();
  const brief = pickBrief({ policy, queue, articles, date });
  const { quota } = brief;
  console.log(`${date}: квота с ${quota.monday}: ${quota.done.length}/${quota.min}; не хватает тем в запасе: ${affiliateShortage({ policy, queue, articles, date })}\n`);
  console.log(renderBrief(brief) || 'доступных тем нет');
}

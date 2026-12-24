// CLI вокруг tools/lib/agent-gate.mjs для GitHub Actions (.github/workflows/agent.yml).
//   node tools/agent-gate.mjs pre  --task writer
//   node tools/agent-gate.mjs post --task editor --slug ai-seo --base <sha>
// Пишет решение в $GITHUB_OUTPUT (если есть) и в agent-out/gate.md; код выхода 0, кроме сбоев самого скрипта.
import fs from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { ARTICLES_DIR, loadArticles, loadArticlesAt } from './lib/articles.mjs';
import { parsePolicy, preCheck, postCheck } from './lib/agent-gate.mjs';
import { pickBrief, checkBrief, affiliateShortage, jstToday } from './lib/writer-brief.mjs';

const ROOT = new URL('../', import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, ROOT), 'utf8');
const arg = (name, d = '') => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : d; };
const git = (...a) => execFileSync('git', a, { cwd: ROOT, encoding: 'utf8' });

const mode = process.argv[2];
const task = arg('task');
if (!['pre', 'post'].includes(mode) || !['writer', 'updater', 'editor', 'discover'].includes(task)) {
  console.error('usage: node tools/agent-gate.mjs pre|post --task writer|updater|editor|discover [--slug s] [--base sha]');
  process.exit(2);
}

const output = (pairs) => {
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, Object.entries(pairs).map(([k, v]) => `${k}=${v}\n`).join(''));
};
const policy = parsePolicy(read('content/policy.yaml'));
const date = process.env.AGENT_PUBLISH_DATE || jstToday();
let articles = null;
let articlesError = '';
try { articles = loadArticles(); } catch (e) { articlesError = e.message; }
if (mode === 'pre' && !articles) { console.error(`статьи не разбираются: ${articlesError}`); process.exit(1); }

if (mode === 'pre') {
  const queue = JSON.parse(read('content/queue.json')).queue;
  const ctx = { policy, articles, queue, date };
  let r = preCheck({ task, policy, articles, queue, affiliateShortage: affiliateShortage(ctx) });
  if (r.run && task === 'writer' && !pickBrief(ctx).primary) r = { run: false, reason: 'по всем доступным темам уже есть статьи' };
  console.log(r.run ? `pre-check: ok (${task})` : `pre-check: skip — ${r.reason}`);
  output({ run: r.run, reason: r.reason ?? '' });
  process.exit(0);
}

// post
const base = arg('base') || git('rev-parse', 'HEAD').trim();
const untrackedFiles = git('ls-files', '--others', '--exclude-standard').split('\n').filter(Boolean);
const changedFiles = [...new Set([...git('diff', '--name-only', base).split('\n'), ...untrackedFiles].filter(Boolean))];
const baseArticles = loadArticlesAt(base);
const validator = spawnSync('node', ['tools/validate.mjs'], { cwd: ROOT, encoding: 'utf8' });
let report = null;
try { report = JSON.parse(read('agent-out/report.json')); } catch { /* нет отчёта → hold */ }
let numberCheck = null;
try { numberCheck = JSON.parse(read('agent-out/numbers.json')); } catch { /* сверка не запускалась */ }
let topicCheck = null;
try { topicCheck = JSON.parse(read('agent-out/topics.json')); } catch { /* проверка тем не запускалась */ }
let tpCheck = null;
try { tpCheck = JSON.parse(read('agent-out/travelpayouts.json')); } catch { /* проверка Travelpayouts не запускалась */ }
let overlapCheck = null;
try { overlapCheck = JSON.parse(read('agent-out/overlap.json')); } catch { /* проверка пересечения тем не запускалась */ }

let claimCheck = null;
try { claimCheck = JSON.parse(read('agent-out/claims.json')); } catch { /* проверка утверждений не запускалась */ }

let planCheck = null;
try { planCheck = JSON.parse(read('agent-out/plans.json')); } catch { /* проверка планов не запускалась */ }

// Не разобрали очередь — значения разные, и PR ждёт человека.
let blockedTopics = null;
if (changedFiles.includes('content/queue.json')) {
  const list = (text) => { try { return JSON.parse(text).blocked_topics ?? null; } catch { return 'очередь не разбирается'; } };
  blockedTopics = { before: list(git('show', `${base}:content/queue.json`)), after: list(read('content/queue.json')) };
}

let briefCheck = null;
const known = new Set(baseArticles.map((a) => a.slug));
const addedSlugs = (articles ?? []).map((a) => a.slug).filter((s) => !known.has(s));
if (task === 'writer' && addedSlugs.length === 1) {
  try {
    const baseQueue = JSON.parse(git('show', `${base}:content/queue.json`)).queue;
    const brief = pickBrief({ policy, queue: baseQueue, articles: baseArticles, date });
    briefCheck = checkBrief({ brief, baseQueue, newQueue: JSON.parse(read('content/queue.json')).queue, slug: addedSlugs[0], mode: policy.affiliate_quota.mode });
  } catch (e) { briefCheck = { holds: [`сверка с заданием не выполнена: ${e.message.slice(0, 120)}`], notes: [] }; }
}

// Сломанный JSON (агент испортил файл и ремонт не помог) — это отказ, а не падение скрипта.
const brokenJson = changedFiles
  .filter((f) => ['content/queue.json', 'content/sources.json', 'content/glossary.json'].includes(f)
    || (f.startsWith(`${ARTICLES_DIR}/`) && f.endsWith('.json') && fs.existsSync(new URL(f, ROOT)))) // удалённую статью отклонит postCheck
  .filter((f) => { try { JSON.parse(read(f)); return false; } catch { return true; } });
const r = brokenJson.length
  ? { decision: 'reject', reasons: brokenJson.map((f) => `${f}: не разбирается как JSON (см. agent-out/repairs.md)`), summary: {} }
  : postCheck({ task, slug: arg('slug'), policy, baseArticles, newArticles: articles, changedFiles, untrackedFiles, validatorOk: validator.status === 0, report, numberCheck, topicCheck, tpCheck, overlapCheck, claimCheck, planCheck, blockedTopics, briefCheck, publishDate: process.env.AGENT_PUBLISH_DATE ?? '' });

const md = [
  `### Gate: **${r.decision}**`,
  r.reasons.length ? r.reasons.map((x) => `- ${x}`).join('\n') : '- все проверки пройдены',
  r.summary.added?.length ? `\nНовые статьи: ${r.summary.added.join(', ')}` : '',
  r.summary.changed?.length ? `Изменённые статьи: ${r.summary.changed.join(', ')}` : '',
  '\n<details><summary>Валидатор</summary>\n\n```\n' + (validator.stdout + validator.stderr).trim() + '\n```\n</details>',
].filter(Boolean).join('\n');
fs.mkdirSync(new URL('agent-out/', ROOT), { recursive: true });
fs.writeFileSync(new URL('agent-out/gate.md', ROOT), md + '\n');
console.log(md);
output({ decision: r.decision, title: (report?.title || '').replace(/\n/g, ' ').slice(0, 120) });

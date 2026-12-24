// Проверка и починка утверждений со ссылкой на источник после запуска агента (tools/lib/check-claims.mjs).
//   node tools/check-claims.mjs --base <sha>
// Правит content/articles.json: неподтверждённое сужает или удаляет. Пишет agent-out/claims.json (читает гейт)
// и agent-out/claims.md (идёт в PR). Код выхода 0 всегда: ошибка записывается в отчёт.
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { claimItems, replaceSentences, pruneEmpty, sameFacts, buildTranslateMessages, parseResults, tooMuchCut } from './lib/check-claims.mjs';
import { MODEL, askJson, runClaims } from './lib/claims-run.mjs';

const ROOT = new URL('../', import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, ROOT), 'utf8');
const arg = (name, d = '') => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : d; };
// report (по умолчанию) — только список в PR; hold — ещё и задержать PR; repair — править статьи.
const mode = ['hold', 'repair'].includes(process.env.CLAIMS_MODE) ? process.env.CLAIMS_MODE : 'report';

/** Переводит заново английские строки, чьи японские изменились. Не прошедший проверку перевод — в failed. */
async function translate(articles, jobs, check) {
  if (!jobs.length) return;
  const done = new Map((await askJson(buildTranslateMessages(jobs), parseResults, check, 'seo-blog-translate')).map((r) => [Number(r.id), r.en]));
  for (const job of jobs) {
    const en = done.get(job.id);
    if (!sameFacts(job.ja, en)) { check.failed.push(`${job.slug}: перевод не совпал с японским текстом (${job.path.join('.')})`); continue; }
    const a = articles.find((x) => x.slug === job.slug);
    job.path.slice(0, -1).reduce((v, k) => v[k], a)[job.path.at(-1)] = en;
  }
}

const base = arg('base') || execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim();
let check = { items: 0 };
try {
  const baseArticles = JSON.parse(execFileSync('git', ['show', `${base}:content/articles.json`], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 << 20 }));
  const original = JSON.parse(read('content/articles.json'));
  const { sources } = JSON.parse(read('content/sources.json'));
  const items = claimItems(baseArticles, original);
  check = { items: items.length, mode, model: MODEL, cost_usd: 0, pages: [], fixes: [], unchecked: [], failed: [] };
  if (items.length) {
    const res = await runClaims(items, original, sources, check);
    Object.assign(check, { fixes: res.fixes, unchecked: res.unchecked, failed: res.failed, pages: res.pages });
    if (mode === 'repair' && check.fixes.length) {
      const replaced = replaceSentences(original, check.fixes);
      await translate(replaced.articles, replaced.jobs, check);
      const { articles, failed } = pruneEmpty(replaced.articles, check.fixes);
      check.failed.push(...failed, ...tooMuchCut(original, articles));
      fs.writeFileSync(new URL('content/articles.json', ROOT), JSON.stringify(articles, null, 1) + '\n');
    }
  }
} catch (e) {
  check.error = e.message.slice(0, 200);
}

fs.mkdirSync(new URL('agent-out/', ROOT), { recursive: true });
fs.writeFileSync(new URL('agent-out/claims.json', ROOT), JSON.stringify(check, null, 1) + '\n');
const md = !check.items ? 'Проверка утверждений: новых ссылок на источники нет.'
  : check.error ? `Проверка утверждений: **не выполнена** (${check.error}).`
    : [
      `Проверка утверждений (${check.model}): предложений ${check.items}, ${check.mode === 'repair' ? 'исправлено' : 'предлагается исправить (текст не менялся)'} ${check.fixes.length}, не проверено ${check.unchecked.length}.`,
      ...check.fixes.map((f) => `- ${f.slug}: «${f.sentence}» → ${f.replacement ? `«${f.replacement}»` : '**удалено**'}`),
    ].join('\n');
fs.writeFileSync(new URL('agent-out/claims.md', ROOT), md + '\n');
console.log(md);

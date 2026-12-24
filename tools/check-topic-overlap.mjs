// Проверка пересечения тем после запуска discover (tools/lib/check-topic-overlap.mjs).
//   node tools/check-topic-overlap.mjs --base <sha>
// Пишет agent-out/overlap.json (читает гейт) и agent-out/overlap.md (идёт в PR). Код выхода 0 всегда:
// ошибка — в отчёт, гейт сам решит держать PR или нет.
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { loadArticles } from './lib/articles.mjs';
import { chat } from './lib/openrouter.mjs';
import { articleContext, newProposals, queuedContext, buildMessages, parseFindings } from './lib/check-topic-overlap.mjs';

const ROOT = new URL('../', import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, ROOT), 'utf8');
const arg = (name, d = '') => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : d; };
const MODEL = process.env.VERIFY_MODEL || 'anthropic/claude-sonnet-4.5';

const base = arg('base') || execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim();
let check = { items: 0 };
try {
  const baseQueue = JSON.parse(execFileSync('git', ['show', `${base}:content/queue.json`], { cwd: ROOT, encoding: 'utf8' })).queue;
  const newQueue = JSON.parse(read('content/queue.json')).queue;
  const articles = loadArticles().map(articleContext);
  const proposals = newProposals(baseQueue, newQueue);
  const queued = queuedContext(baseQueue);
  check = { items: proposals.length, model: MODEL, newKeywords: proposals.map((p) => p.keyword) };
  if (proposals.length) {
    let messages = buildMessages(proposals, articles, queued);
    for (let attempt = 1; ; attempt++) {
      const r = await chat({ model: MODEL, messages, temperature: 0, max_tokens: 1500, title: 'seo-blog-overlap', json: true });
      check.model = r.model; // могла ответить fallback-модель
      const { content } = r;
      try { check.findings = parseFindings(content); break; }
      catch (e) {
        if (attempt >= 2) throw new Error(`ответ модели не JSON: ${e.message}`);
        messages = [...messages, { role: 'assistant', content }, { role: 'user', content: 'That was not valid JSON. Reply again with valid JSON only, escaping double quotes inside strings.' }];
      }
    }
  }
} catch (e) {
  check.error = e.message.slice(0, 200);
}

fs.mkdirSync(new URL('agent-out/', ROOT), { recursive: true });
fs.writeFileSync(new URL('agent-out/overlap.json', ROOT), JSON.stringify(check, null, 1) + '\n');
const md = !check.items ? 'Проверка пересечения тем: новых предложений нет.'
  : check.error ? `Проверка пересечения тем: **не выполнена** (${check.error}).`
    : check.findings.length
      ? ['Проверка пересечения тем: **найдено**', ...check.findings.map((f) => `- «${f.keyword}» ~ ${f.existing_slug}: ${f.reason}`)].join('\n')
      : `Проверка пересечения тем (${check.model}): дублей не найдено.`;
fs.writeFileSync(new URL('agent-out/overlap.md', ROOT), md + '\n');
console.log(md);

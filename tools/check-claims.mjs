// Проверка и починка утверждений со ссылкой на источник после запуска агента (tools/lib/check-claims.mjs).
//   node tools/check-claims.mjs --base <sha>
// Правит content/articles.json: неподтверждённое сужает или удаляет. Пишет agent-out/claims.json (читает гейт)
// и agent-out/claims.md (идёт в PR). Код выхода 0 всегда: ошибка записывается в отчёт.
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { chat } from './lib/openrouter.mjs';
import { sourceUrls } from './lib/verify-numbers.mjs';
import { fetchText } from './lib/fetch-page.mjs';
import { claimItems, buildMessages, parseResults, misquoted, judge, applyRepairs, tooMuchCut } from './lib/check-claims.mjs';

const ROOT = new URL('../', import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, ROOT), 'utf8');
const arg = (name, d = '') => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : d; };
const MODEL = process.env.VERIFY_MODEL || 'anthropic/claude-sonnet-4.5';

async function ask(items, pages, check) {
  let messages = buildMessages(items, pages);
  for (let attempt = 1; ; attempt++) {
    const r = await chat({ model: MODEL, messages, temperature: 0, max_tokens: 8000, title: 'seo-blog-claims', json: true });
    check.model = r.model;
    check.cost_usd += r.usage?.cost ?? 0;
    try { return parseResults(r.content); }
    catch (e) {
      if (attempt >= 2) throw new Error(`ответ модели не JSON: ${e.message}`);
      messages = [...messages, { role: 'assistant', content: r.content }, { role: 'user', content: 'That was not valid JSON. Reply again with valid JSON only.' }];
    }
  }
}

/** Ответ модели плюс один повтор для предложений, где цитата не нашлась на странице. */
async function verdicts(items, pages, check) {
  const results = await ask(items, pages, check);
  const retry = misquoted(items, results, pages);
  if (!retry.length) return results;
  const second = await ask(retry, pages, check);
  const ids = new Set(second.map((r) => Number(r.id)));
  return [...results.filter((r) => !ids.has(Number(r.id))), ...second];
}

const base = arg('base') || execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim();
let check = { items: 0 };
try {
  const baseArticles = JSON.parse(execFileSync('git', ['show', `${base}:content/articles.json`], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 << 20 }));
  const original = JSON.parse(read('content/articles.json'));
  const { sources } = JSON.parse(read('content/sources.json'));
  const items = claimItems(baseArticles, original);
  check = { items: items.length, model: MODEL, cost_usd: 0, pages: [], fixes: [], unchecked: [], failed: [] };
  if (items.length) {
    const pages = [];
    for (const url of sourceUrls(items.map((x) => ({ slug: x.slug, text: x.sentence })), original, sources, 15)) {
      try { pages.push({ url, text: await fetchText(url) }); check.pages.push({ url, ok: true }); }
      catch (e) { check.pages.push({ url, ok: false, error: e.message }); }
    }
    if (!pages.length) throw new Error('не удалось скачать ни одной страницы-источника');
    const first = judge(items, await verdicts(items, pages, check), pages);
    // Замены проверяются ещё раз; не подтвердилась — удаляем предложение. Второй починки нет.
    const again = first.fixes.filter((f) => f.replacement).map((f, i) => ({ ...f, id: i, sentence: f.replacement }));
    const rejected = new Set();
    if (again.length) {
      const second = judge(again, await verdicts(again, pages, check), pages);
      check.failed.push(...second.failed);
      for (const f of [...second.fixes, ...second.unchecked]) rejected.add(`${f.slug}|${f.sentence}`);
    }
    check.fixes = first.fixes.map((f) => (rejected.has(`${f.slug}|${f.replacement}`) ? { ...f, replacement: '' } : f));
    check.unchecked = first.unchecked;
    check.failed.push(...first.failed);
    if (check.fixes.length) {
      const { articles, failed } = applyRepairs(original, check.fixes);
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
      `Проверка утверждений (${check.model}): предложений ${check.items}, исправлено ${check.fixes.length}, не проверено ${check.unchecked.length}.`,
      ...check.fixes.map((f) => `- ${f.slug}: «${f.sentence}» → ${f.replacement ? `«${f.replacement}»` : '**удалено**'}`),
    ].join('\n');
fs.writeFileSync(new URL('agent-out/claims.md', ROOT), md + '\n');
console.log(md);

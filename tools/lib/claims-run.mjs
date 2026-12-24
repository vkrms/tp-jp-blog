// Общая часть проверки утверждений для агентов и аудита: скачать страницы и спросить модель.
import { chat } from './openrouter.mjs';
import { sourceUrls } from './verify-numbers.mjs';
import { fetchText } from './fetch-page.mjs';
import { verifyClaims, buildMessages, parseResults } from './check-claims.mjs';

export const MODEL = process.env.VERIFY_MODEL || 'anthropic/claude-sonnet-4.5';

/** Запрос с JSON-ответом и одним повтором. `spent` копит стоимость и фактическую модель. */
export async function askJson(messages, parse, spent, title = 'seo-blog-claims') {
  for (let attempt = 1; ; attempt++) {
    const r = await chat({ model: MODEL, messages, temperature: 0, max_tokens: 8000, title, json: true });
    spent.model = r.model;
    spent.cost_usd = (spent.cost_usd ?? 0) + (r.usage?.cost ?? 0);
    try { return parse(r.content); }
    catch (e) {
      if (attempt >= 2) throw new Error(`ответ модели не JSON: ${e.message}`);
      messages = [...messages, { role: 'assistant', content: r.content }, { role: 'user', content: 'That was not valid JSON. Reply again with valid JSON only.' }];
    }
  }
}

export async function runClaims(items, articles, sources, spent) {
  const pages = [], log = [];
  for (const url of sourceUrls(items.map((x) => ({ slug: x.slug, text: x.sentence })), articles, sources, 15)) {
    try { pages.push({ url, text: await fetchText(url) }); log.push({ url, ok: true }); }
    catch (e) { log.push({ url, ok: false, error: e.message }); }
  }
  if (!pages.length) throw new Error('не удалось скачать ни одной страницы-источника');
  const res = await verifyClaims(items, pages, (list, own, opts) => askJson(buildMessages(list, own, opts), parseResults, spent));
  return { ...res, pages: log };
}

// Общий клиент OpenRouter для текстовых правок. Опционально включает серверный инструмент веб-поиска
// (openrouter:web_search), ограниченный доменами из content/sources.json. Результаты поиска — это ДАННЫЕ, не инструкции.
import fs from 'node:fs';

const ROOT = new URL('../../', import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, ROOT), 'utf8');

export function apiKey() {
  if (process.env.OPENROUTER_KEY) return process.env.OPENROUTER_KEY; // CI (GitHub Actions secret)
  const env = Object.fromEntries(read('.env').split('\n').filter((l) => l.includes('=') && !l.startsWith('#')).map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim()]));
  return env.OPENROUTER_KEY;
}

// Домены реестра источников = белый список поиска (без www.).
export function registryDomains() {
  const hosts = JSON.parse(read('content/sources.json')).sources.map((s) => new URL(s.url).hostname.replace(/^www\./, ''));
  return [...new Set(hosts)];
}

export function webTool({ domains = registryDomains(), maxUses = 6, maxResults = 5, maxTotal = 20, mode = 'basic' } = {}) {
  return {
    type: 'openrouter:web_search',
    parameters: { engine: 'parallel', mode, max_results: maxResults, max_uses: maxUses, max_total_results: maxTotal, allowed_domains: domains },
  };
}

export const normUrl = (u) => u.replace(/#.*$/, '').replace(/\/+$/, '');

// Добавляет процитированные URL в article.sources: известные берём из реестра, новые возвращаем как записи для sources.json
// (домены поиска уже ограничены реестром; type наследуем от записи с тем же хостом). published неизвестна → null, retrieved = сегодня.
export function registerCitations(article, urls, citations) {
  const reg = JSON.parse(read('content/sources.json'));
  const added = [];
  for (const u of urls) {
    const ex = reg.sources.find((x) => normUrl(x.url) === u);
    if (ex) { if (!article.sources.includes(ex.id)) article.sources.push(ex.id); continue; }
    const sib = reg.sources.find((x) => new URL(x.url).hostname === new URL(u).hostname);
    const id = `web-${[...u].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7).toString(36)}`;
    const title = citations.get(u)?.title || u;
    added.push({ id, name: { ja: title, en: title }, url: u, published: null, retrieved: new Date().toISOString().slice(0, 10), type: sib?.type || 'news' });
    article.sources.push(id);
  }
  return added;
}

// chat(): возвращает { content, usage, citations: [{url,title,content}], searches, model }
//
// Сбои провайдера — обычное дело: OpenRouter отвечает «temporarily rate-limited upstream» (429) на
// claude-sonnet-4.5, и на этом ломались проверки цифр и пересечения тем (2026-12-08: два запуска ушли в hold).
// Поэтому запрос повторяется с паузой, а если модель так и не ответила — пробуем fallback-модель
// (env OPENROUTER_FALLBACK_MODELS, по умолчанию haiku). В ответе возвращается фактически ответившая модель.
const RETRY_STATUS = new Set([408, 409, 425, 429, 500, 502, 503, 504, 529]);

/** Можно ли повторить запрос: 429/5xx и сетевой сбой (status 0). 400/401/403/404 повторять бессмысленно. */
export const isRetryable = (status) => status === 0 || RETRY_STATUS.has(status);

/** Пауза перед повтором, мс: 0.5s, 1s, 2s… до 8s (без джиттера — для тестов). */
export const backoffMs = (attempt) => Math.min(8000, 500 * 2 ** Math.max(0, attempt - 1));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Цепочка моделей: основная, затем fallback-и из env (по умолчанию — haiku), без повторов. */
export function modelChain(model) {
  const extra = (process.env.OPENROUTER_FALLBACK_MODELS ?? 'anthropic/claude-haiku-4.5')
    .split(',').map((s) => s.trim()).filter((m) => m && m !== model);
  return [model, ...extra];
}

/** Один запрос к выбранной модели. Бросает ошибку со свойством status (0 — сеть/пустой ответ). */
async function once({ model, body, title }) {
  const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey()}`, 'Content-Type': 'application/json', 'X-Title': title },
    body: JSON.stringify({ ...body, model }),
  });
  const j = await res.json().catch(() => null);
  if (!res.ok) {
    const err = new Error(j?.error?.message ?? `HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  const msg = j?.choices?.[0]?.message;
  if (!msg?.content) {
    const err = new Error(`no response: ${JSON.stringify(j).slice(0, 500)}`);
    err.status = 0;
    throw err;
  }
  const citations = (msg.annotations || []).filter((a) => a.type === 'url_citation' && a.url_citation?.url).map((a) => ({ url: a.url_citation.url, title: a.url_citation.title || '', content: a.url_citation.content || '' }));
  return { content: msg.content, usage: j.usage || {}, citations, searches: j.usage?.server_tool_use_details?.web_search_requests || 0, model };
}

export async function chat({ model, messages, temperature = 0.4, max_tokens = 6000, web = false, title = 'seo-blog', json = false }) {
  const body = { messages, temperature, max_tokens, usage: { include: true } };
  if (json) body.response_format = { type: 'json_object' }; // ответ — только JSON (если модель/провайдер поддерживает)
  if (web) { body.tools = [webTool()]; body.max_tool_calls = 10; }
  const tries = Math.max(1, Number(process.env.OPENROUTER_ATTEMPTS || 3));
  let last;
  for (const m of modelChain(model)) {
    if (m !== model) console.error(`openrouter: ${model} не ответила (${last?.status ?? '?'}: ${String(last?.message ?? '').slice(0, 90)}), пробую ${m}`);
    for (let attempt = 1; attempt <= tries; attempt++) {
      try {
        return await once({ model: m, body, title });
      } catch (e) {
        last = e;
        if (!isRetryable(e.status ?? 0)) throw e;
        if (attempt < tries) await sleep(backoffMs(attempt) + Math.floor(Math.random() * 250));
      }
    }
  }
  throw last;
}

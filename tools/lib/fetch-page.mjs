// Загрузка страницы-источника для проверок (цифры, утверждения). Справочный центр TP читается через публичный API.
import { htmlToText, helpCenterApiUrl } from './verify-numbers.mjs';

export const PAGE_CHARS = 20000;

export async function fetchText(url) {
  const api = helpCenterApiUrl(url);
  const res = await fetch(api ?? url, { redirect: 'follow', signal: AbortSignal.timeout(20000), headers: { 'User-Agent': 'Mozilla/5.0 (compatible; content-check)' } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const finalHost = new URL(res.url).hostname.replace(/^www\./, '');
  if (finalHost !== new URL(url).hostname.replace(/^www\./, '')) throw new Error(`redirected off-host to ${finalHost}`);
  if (api) { const { article } = await res.json(); return htmlToText(`${article.title}\n${article.body}`).slice(0, PAGE_CHARS); }
  return htmlToText((await res.text()).slice(0, 3_000_000)).slice(0, PAGE_CHARS);
}

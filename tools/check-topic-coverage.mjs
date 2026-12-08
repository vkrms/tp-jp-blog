// Проверка «можно ли писать эту тему на текущем реестре источников» — по настоящему тексту страниц.
//   node tools/check-topic-coverage.mjs           проверить все темы со статусом held
//   node tools/check-topic-coverage.mjs --apply   вернуть в proposed те, что подтвердились
//
// Зачем: writer ставит темы в held, когда источники реестра не покрывают предмет (2026-12-08 так накопилось 13 тем).
// Но эти вердикты ставились на старом реестре (30 источников) и никогда не пересматривались: ни discover, ни гейт
// не умеют ответить «покрывает ли реестр эту тему» без полноценного запуска writer'а (~$1.5). Этот скрипт делает
// это дешево и по факту — скачивает страницы-кандидаты и спрашивает модель по тексту, а не по заголовкам.
//
// Два шага: (1) модель выбирает до 3 источников-кандидатов из реестра, (2) по скачанному тексту этих страниц
// решает, есть ли там цифры/утверждения под угол темы. Пишет agent-out/coverage.json и coverage.md.
//
// Перепроверяются только темы, которые держатся из-за источников (hold_kind нет или "no-sources").
// hold_kind "excluded" / "low-demand" / "duplicate" — решение по правилам или по спросу, новый реестр его не меняет.
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { chat } from './lib/openrouter.mjs';
import { htmlToText } from './lib/verify-numbers.mjs';

const ROOT = new URL('../', import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, ROOT), 'utf8');
const MODEL = process.env.COVERAGE_MODEL || process.env.VERIFY_MODEL || 'anthropic/claude-sonnet-4.5';
const PAGE_CHARS = 8000; // на страницу: хватает на таблицы и ключевые абзацы, но 3 страницы не раздувают запрос
const MAX_CANDIDATES = 3;

/** Разбор JSON из ответа модели: снимает ```-заборы, берёт первый {...} блок. */
export function parseJsonLoose(content) {
  const json = String(content).replace(/```(?:json)?/gi, '').replace(/^[\s\S]*?(\{[\s\S]*\})[\s\S]*$/, '$1');
  return JSON.parse(json);
}

/** Стадия 1: {keyword: [id...]} — только реальные id реестра, не больше MAX_CANDIDATES. */
export function parseCandidates(content, knownIds, max = MAX_CANDIDATES) {
  const parsed = parseJsonLoose(content);
  const out = {};
  for (const pick of parsed.picks ?? []) {
    if (!pick?.keyword) continue;
    const ids = (pick.sources ?? []).filter((id) => knownIds.has(id)).slice(0, max);
    if (ids.length) out[pick.keyword] = ids;
  }
  return out;
}

/** Стадия 2: вердикт по теме. feasible только при непустом списке источников, цифре в evidence (agents/discover.md §5a:
 * «назови цифру») и topic_match = 2 (цифра именно о предмете темы, а не общий фон). */
export function parseVerdict(content) {
  const v = parseJsonLoose(content);
  const sources = (v.sources ?? []).filter((s) => typeof s === 'string');
  const evidence = String(v.evidence ?? '').replace(/\s+/g, ' ').slice(0, 200);
  const match = Number(v.topic_match);
  return {
    feasible: v.feasible === true && sources.length > 0 && /\d/.test(evidence) && match === 2,
    topic_match: Number.isFinite(match) ? match : -1,
    sources,
    evidence,
    why: String(v.why ?? '').replace(/\s+/g, ' ').slice(0, 300),
  };
}

/** Строки реестра для промпта: id, тип, название и правило использования. */
export function registryLines(sources) {
  return sources.map((s) => {
    const note = s.note ? ` — ${s.note}` : '';
    return `- ${s.id} [${s.type}] ${s.name?.ja ?? s.name?.en ?? ''}${note}`;
  });
}

/** Описание темы для промпта (одинаковое на обеих стадиях). Причина прошлого held — это ровно то, чего не хватило. */
export function topicBrief(t) {
  return [
    `keyword: ${t.keyword}`,
    `topic: ${t.topic ?? ''}`,
    t.intent ? `intent: ${t.intent}` : '',
    t.angle ? `angle: ${t.angle}` : '',
    (t.sources_planned ?? []).length ? `previously planned sources: ${t.sources_planned.join(', ')}` : '',
    t.reason ? `previous writer held it because: ${String(t.reason).replace(/\s+/g, ' ').slice(0, 240)}` : '',
  ].filter(Boolean).join('\n');
}

/** Темы, которые держатся именно из-за источников: policy-hold (excluded/low-demand/duplicate) перепроверять бессмысленно. */
export function sourceBlocked(queue) {
  return queue.filter((t) => t.status === 'held' && (!t.hold_kind || t.hold_kind === 'no-sources'));
}

const TOPICS = () => sourceBlocked(JSON.parse(read('content/queue.json')).queue);

async function fetchPage(url) {
  const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(20000), headers: { 'User-Agent': 'Mozilla/5.0 (compatible; content-check)' } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  if (!/\.pdf($|\?)/i.test(url) && (await res.headers.get('content-type') || '').includes('pdf')) throw new Error('PDF — текст не извлекается');
  return htmlToText((await res.text()).slice(0, 3_000_000)).slice(0, PAGE_CHARS);
}

const main = async () => {
  const topics = TOPICS();
  const { sources } = JSON.parse(read('content/sources.json'));
  const byId = new Map(sources.map((s) => [s.id, s]));
  if (!topics.length) return console.log('нет тем со статусом held — проверять нечего');

  // --- шаг 1: кандидаты под каждую тему (без сети). Отдельный запрос на тему: общий запрос на все темы модель
  // закрывала одним «обзором рынка» (jao25) не глядя на реестр — вердикты получались про лень, а не про покрытие.
  const knownIds = new Set(byId.keys());
  const registry = registryLines(sources).join('\n');
  const candidates = {};
  for (const t of topics) {
    try {
      const { content } = await chat({
        model: MODEL,
        messages: [
          { role: 'system', content: 'You triage one topic for a Japanese travel-affiliate blog. The writer only writes a topic if a listed source publishes the specific figures the topic needs. Read the whole registry, then pick up to 3 source ids most likely to publish those figures. Never answer with a general market survey (e.g. affiliate income stats) just because it is broad: prefer the official statistics, primary data or portal that actually publishes the subject. Answer JSON only: {"picks":[{"keyword":"...","sources":["id"]}]}' },
          { role: 'user', content: `## Registry\n${registry}\n\n## Topic\n${topicBrief(t)}` },
        ],
        temperature: 0,
        max_tokens: 600,
        title: 'seo-blog-coverage-pick',
        json: true,
      });
      const picked = Object.values(parseCandidates(content, knownIds));
      if (picked.length) candidates[t.keyword] = picked[0];
    } catch (e) {
      console.error(`шаг 1 «${t.keyword}» не удался (${e.message}); беру previously planned sources`);
    }
  }

  // --- шаг 2: скачать страницы-кандидаты (кеш по URL) и спросить по тексту
  const pageCache = new Map();
  const verdicts = [];
  for (const t of topics) {
    const ids = (candidates[t.keyword] ?? t.sources_planned ?? []).filter((id) => byId.has(id)).slice(0, MAX_CANDIDATES);
    const pages = [];
    for (const id of ids) {
      const url = byId.get(id)?.url;
      if (!url || !/^https:/.test(url)) continue;
      if (!pageCache.has(url)) {
        try { pageCache.set(url, { ok: true, text: await fetchPage(url) }); }
        catch (e) { pageCache.set(url, { ok: false, error: e.message }); }
      }
      const page = pageCache.get(url);
      pages.push({ id, url, ...page });
    }
    const usable = pages.filter((p) => p.ok);
    if (!usable.length) {
      verdicts.push({ keyword: t.keyword, feasible: false, sources: [], evidence: '', why: `страницы-кандидаты не скачались (${ids.join(', ') || 'нет кандидатов'})` });
      continue;
    }
    try {
      const { content } = await chat({
        model: MODEL,
        messages: [
          { role: 'system', content: 'You audit whether ONE blog topic is writable using ONLY the source pages below. Rule: feasible:true needs a figure — a number, percentage, price or dated series — that is ABOUT THE TOPIC ITSELF, quoted in "evidence".\n\nRate how directly the best figure answers the topic in "topic_match":\n- 2 = the figure is about the topic subject (a topic on JNTO inbound arrivals + the October 2026 arrivals number).\n- 1 = related background that the article would mention but not build on.\n- 0 = a different subject (topic on comparing WordPress vs Blogger, figure = "12.4% of affiliates earn over 30,000 yen/month").\n\nAnswer feasible:true only when topic_match is 2. A general market figure stretched to fit a specific subject is topic_match 0-1, not 2: income distribution does not answer how to earn PR deals or how to rewrite an article. A bare category mention, a general remark or a claim without a number is never enough. Never infer from the topic, the source name, or what a typical site would say. Answer JSON only: {"feasible":true|false,"topic_match":0|1|2,"sources":["id"],"evidence":"the exact on-topic figure, max 140 chars","why":"one sentence"}' },
          { role: 'user', content: `## Topic\n${topicBrief(t)}\n\n## Pages\n${usable.map((p) => `### ${p.id} — ${p.url}\n${p.text}`).join('\n\n')}` },
        ],
        temperature: 0,
        max_tokens: 1200,
        title: 'seo-blog-coverage',
        json: true,
      });
      verdicts.push({ keyword: t.keyword, ...parseVerdict(content), tried: ids });
    } catch (e) {
      verdicts.push({ keyword: t.keyword, feasible: false, sources: [], evidence: '', why: `оценка не выполнена (${e.message})`, tried: ids });
    }
  }

  // --- отчёт
  const check = { model: MODEL, topics: topics.length, pages: pageCache.size, verdicts };
  fs.mkdirSync(new URL('agent-out/', ROOT), { recursive: true });
  fs.writeFileSync(new URL('agent-out/coverage.json', ROOT), JSON.stringify(check, null, 1) + '\n');
  const rows = verdicts.map((v) => `| ${v.feasible ? '✅ можно' : '— нет'} | ${v.keyword.replace(/\|/g, '/')} | ${(v.sources ?? []).join(', ') || '-'} | ${String(v.evidence || v.why || '').replace(/\|/g, '/').slice(0, 110)}${v.topic_match >= 0 ? ` _(match ${v.topic_match})_` : ''} |`);
  const md = [`Покрытие тем источниками (${MODEL}, страниц: ${pageCache.size}):`, '', '| | тема | источники | что нашлось |', '|---|---|---|---|', ...rows].join('\n');
  fs.writeFileSync(new URL('agent-out/coverage.md', ROOT), md + '\n');
  console.log(md);

  // --- --apply: вернуть в очередь подтверждённые темы
  if (process.argv.includes('--apply')) {
    const ok = new Set(verdicts.filter((v) => v.feasible).map((v) => v.keyword));
    if (!ok.size) return console.log('\nнечего возвращать: ни одна тема не подтвердилась');
    const file = JSON.parse(read('content/queue.json'));
    let n = 0;
    for (const t of file.queue) {
      if (t.status !== 'held' || !ok.has(t.keyword)) continue;
      const v = verdicts.find((x) => x.keyword === t.keyword);
      t.status = 'proposed';
      delete t.hold_kind;
      t.sources_planned = v.sources;
      t.revived_at = new Date().toISOString().slice(0, 10);
      t.coverage_note = `${v.evidence || v.why}`.slice(0, 200);
      n++;
    }
    fs.writeFileSync(new URL('content/queue.json', ROOT), JSON.stringify(file, null, 1) + '\n');
    console.log(`\nвозвращено в proposed: ${n}`);
  }
};

// при импорте из теста main() не запускается
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main().catch((e) => { console.error(e); process.exit(1); });

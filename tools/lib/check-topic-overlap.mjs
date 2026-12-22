// Проверка: не дублирует ли предложенная агентом-discover тема интент уже опубликованной статьи или другой
// открытой темы очереди. Модель, которая и предлагает тему, плохо проверяет сама себя на это (запуск 2026-11-26:
// travel-blog-affiliate дублировал travel-blog-income, несмотря на явное требование проверить уникальность в
// agents/discover.md) — отдельный вызов с единственной этой задачей надёжнее. Проверка по открытым темам
// добавлена 2026-12-22: discover предложил две темы про Korea 10M в разных запусках, дубль относительно
// ещё не опубликованной очереди не ловился. Чистые функции; сеть — tools/check-topic-overlap.mjs.

/** Текст статьи как краткий контекст интента: slug, ключ, заголовок, ответ в начале (без markdown). */
const ja = (t) => (Array.isArray(t) ? t[0] : t?.ja) ?? '';

export function articleContext(a) {
  return { slug: a.slug, keyword: a.keyword ?? '', title: ja(a.title), answer_first: ja(a.answer_first).replace(/\*\*/g, '') };
}

/** Новые предложения темы (ключ которых не встречался в queue на начало запуска), с их полями. */
export function newProposals(baseQueue, newQueue) {
  const baseKeywords = new Set((baseQueue ?? []).map((q) => q.keyword));
  return (newQueue ?? []).filter((q) => q.keyword && !baseKeywords.has(q.keyword));
}

/** Открытые темы очереди (не плейсхолдер) — контекст, чтобы ловить дубли между запусками discover. */
export function queuedContext(queue) {
  return (queue ?? []).filter((q) => q.keyword && q.keyword !== '(next)' && ['ready', 'approved', 'proposed', 'idea'].includes(q.status));
}

export function buildMessages(proposals, articles, queued = []) {
  const system = [
    'You check whether a newly proposed blog topic (for a Japanese travel-affiliate blog) duplicates the search',
    'intent an existing article already covers, or another topic already queued (listed as `queued:<keyword>`).',
    'A different keyword string can still be the same intent (e.g. "how to start a travel blog" vs "first steps to',
    'monetising a travel blog"). Flag a proposal only if an existing article or queued topic already substantially',
    'answers the same reader question/intent.',
    'Do NOT flag a proposal that covers a different angle, a narrower or broader question, or a different intent',
    '(definition vs how-to vs comparison), even on a similar general subject.',
    'Put the NEW proposal keyword in "keyword"; put the existing article slug or `queued:<keyword>` in "existing_slug".',
    'Answer with JSON only: {"findings":[{"keyword":"...","existing_slug":"...","reason":"one sentence: what intent they share"}]}',
    'Return {"findings":[]} if every proposal is distinct from all existing articles and queued topics.',
  ].join('\n');
  const user = [
    '## Existing articles',
    ...articles.map((a) => `- ${a.slug} | keyword: ${a.keyword} | ${a.title} | ${a.answer_first}`),
    '',
    ...(queued.length ? ['## Already queued topics (not published yet)', ...queued.map((q) => `- queued:${q.keyword} | ${q.topic ?? ''} | ${q.angle ?? ''}`), ''] : []),
    '## New proposals to check',
    ...proposals.map((p, i) => `[${i}] keyword: ${p.keyword} | topic: ${p.topic ?? ''} | angle: ${p.angle ?? ''}`),
  ].join('\n');
  return [{ role: 'system', content: system }, { role: 'user', content: user }];
}

export function parseFindings(content) {
  const json = content.replace(/^[\s\S]*?(\{[\s\S]*\})[\s\S]*$/, '$1');
  const parsed = JSON.parse(json);
  if (!Array.isArray(parsed.findings)) throw new Error('no findings array');
  return parsed.findings;
}

/** @returns {string[]} причины задержать PR */
export function holdReasons(check) {
  if (!check || !check.items) return [];
  if (check.error) return [`проверка пересечения тем не выполнена (${check.error}) — новые темы проверить вручную`];
  return (check.findings ?? []).map((f) => (String(f.existing_slug ?? '').startsWith('queued:')
    ? `тема «${f.keyword}» пересекается с темой в очереди «${String(f.existing_slug).slice(7)}»: ${String(f.reason ?? '').slice(0, 140)}`
    : `тема «${f.keyword}» пересекается со статьёй ${f.existing_slug}: ${String(f.reason ?? '').slice(0, 140)}`));
}

/**
 * Убирает из очереди только те предложения, которые проверка признала дублями уже опубликованных статей.
 * Один дубль не должен держать весь PR discover — остальные кандидаты получают шанс.
 * @returns {{ dropped: object[], kept: object[] }}
 */
export function pruneDuplicates(queue, findings, onlyKeywords = null) {
  const dupes = new Set((findings ?? []).map((f) => f.keyword));
  const allow = onlyKeywords ? new Set(onlyKeywords) : null;
  const droppable = (q) => dupes.has(q.keyword) && ['proposed', 'idea'].includes(q.status) && (!allow || allow.has(q.keyword));
  return { dropped: (queue ?? []).filter(droppable), kept: (queue ?? []).filter((q) => !droppable(q)) };
}

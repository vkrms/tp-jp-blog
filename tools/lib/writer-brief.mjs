// Задание автору (writer brief) и квота «про тревел-аффилиатку» (docs/spec-autonomy.md, O4).
// Тему выбирает код ДО запуска writer'а: модель получает одну тему и одну запасную, а не весь список.
// Чистые функции без git и файлов (тесты: tools/writer-brief.test.mjs); CLI: tools/writer-brief.mjs.
import { writableTopics, openTopics, firstPublished } from './agent-gate.mjs';

export const AFFILIATE = 'travel_affiliate';
export const KINDS = [AFFILIATE, 'travel_general'];

const DAY = 86400_000;
const parse = (iso) => new Date(`${iso}T00:00:00Z`);
const addDays = (iso, n) => new Date(parse(iso).getTime() + n * DAY).toISOString().slice(0, 10);
/** Сегодня в Японии: недели и слоты считаются по JST, CI работает в UTC. */
export const jstToday = (now = new Date()) => new Date(now.getTime() + 9 * 3600_000).toISOString().slice(0, 10);
/** 1 = понедельник … 7 = воскресенье. */
const isoDay = (iso) => parse(iso).getUTCDay() || 7;
export const mondayOf = (iso) => addDays(iso, 1 - isoDay(iso));
/** День, когда статью впервые видят читатели: запланированная (publish_at) считается в неделе выхода. */
const liveDate = (a) => a.publish_at ?? firstPublished(a);

/** Минимум статей в неделю, на которую приходится `date`: последняя ступень, начавшаяся не позже понедельника. */
export function weeklyMin(policy, date) {
  const monday = mondayOf(date);
  const steps = (policy.affiliate_quota?.steps ?? []).filter((s) => s.from <= monday).sort((a, b) => a.from.localeCompare(b.from));
  return steps.at(-1)?.min ?? 0;
}

/** Состояние квоты на неделю пн–вс (JST). Статья засчитывается по `kind` своей записи в очереди. */
export function quotaState({ policy, articles, queue, date }) {
  const monday = mondayOf(date), sunday = addDays(monday, 6);
  const slugs = new Set((queue ?? []).filter((q) => q.kind === AFFILIATE && q.published_slug).map((q) => q.published_slug));
  const done = articles.filter((a) => slugs.has(a.slug) && liveDate(a) >= monday && liveDate(a) <= sunday).map((a) => a.slug);
  const min = weeklyMin(policy, date);
  return { monday, min, done, remaining: Math.max(0, min - done.length), lastSlot: isoDay(date) >= 5 };
}

/** Темы, которые действительно можно отдать writer'у: доступные по policy и ещё без статьи с тем же ключом. */
export const availableTopics = ({ policy, queue, articles }) => writableTopics(queue, policy)
  .filter((q) => q.keyword && q.keyword !== '(next)' && !articles.some((a) => a.keyword === q.keyword));

/** Выбор темы: пока квота не закрыта — сначала travel_affiliate; дальше одобренные человеком, балл, порядок в очереди. */
export function pickBrief({ policy, queue, articles, date }) {
  const quota = quotaState({ policy, articles, queue, date });
  const rank = (q) => [
    quota.remaining > 0 && q.kind === AFFILIATE ? 1 : 0,
    ['ready', 'approved'].includes(q.status) ? 1 : 0,
    q.score ?? 0,
  ];
  const sorted = availableTopics({ policy, queue, articles })
    .map((q, i) => ({ q, i, r: rank(q) }))
    .sort((a, b) => b.r[0] - a.r[0] || b.r[1] - a.r[1] || b.r[2] - a.r[2] || a.i - b.i)
    .map((x) => x.q);
  return { primary: sorted[0] ?? null, reserve: sorted[1] ?? null, quota };
}

/** Квота на этой неделе не закрыта, а подходящей темы нет — discover нужен до слота writer'а. */
export const quotaStarved = (ctx) => quotaState(ctx).remaining > 0 && !availableTopics(ctx).some((q) => q.kind === AFFILIATE);

/**
 * Сколько тем travel_affiliate не хватает до запаса. Смотрим и на следующую неделю, чтобы запас появился
 * к старту квоты. Пока не хватает, discover работает даже при полной очереди общих тем (discover_backlog_cap).
 */
export function affiliateShortage({ policy, queue, articles, date }) {
  if (!Math.max(weeklyMin(policy, date), weeklyMin(policy, addDays(date, 7)))) return 0;
  const usable = new Set(availableTopics({ policy, queue, articles }));
  const stock = openTopics(queue).filter((q) => q.kind === AFFILIATE && usable.has(q)).length;
  return Math.max(0, (policy.affiliate_quota?.stock ?? 0) - stock);
}

/**
 * Отметка в очереди после запуска — код, а не модель: у темы новой статьи status=published и published_slug,
 * а `kind` — как был до запуска (writer не может сам отнести тему к квоте). Возвращает новую очередь.
 */
export function finalizeQueue({ brief, baseQueue, newQueue, article }) {
  const base = new Map(baseQueue.map((q) => [q.keyword, q]));
  const rows = newQueue.map((q) => {
    const kind = base.get(q.keyword)?.kind;
    const { kind: _drop, ...rest } = q;
    return kind ? { ...q, kind } : base.has(q.keyword) ? rest : q;
  });
  const fresh = rows.filter((q) => q.status === 'published' && base.get(q.keyword)?.status !== 'published');
  const held = (t) => rows.find((q) => q.keyword === t?.keyword)?.status === 'held';
  const row = rows.find((q) => q.published_slug === article.slug)
    ?? (fresh.length === 1 ? fresh[0] : null)
    ?? rows.find((q) => q.keyword === article.keyword)
    ?? rows.find((q) => q.keyword === (held(brief.primary) ? brief.reserve : brief.primary)?.keyword);
  if (row) { row.status = 'published'; row.published_slug = article.slug; }
  return rows;
}

/** Сверка результата с заданием. `brief` считается заново по базовому коммиту, файлам агента не верим. */
export function checkBrief({ brief, baseQueue, newQueue, slug, mode = 'hard' }) {
  const holds = [], notes = [];
  const row = newQueue.find((q) => q.published_slug === slug);
  const allowed = [brief.primary, brief.reserve].filter(Boolean).map((t) => t.keyword);
  if (!row) holds.push(`${slug}: статья не связана с темой из очереди (published_slug)`);
  else if (!allowed.includes(row.keyword)) holds.push(`${slug}: тема «${row.keyword}» не из задания (задано: ${allowed.join(' / ') || 'нет'})`);
  const kind = baseQueue.find((q) => q.keyword === row?.keyword)?.kind;
  const { quota } = brief;
  if (quota.remaining > 0 && kind !== AFFILIATE) {
    const msg = `квота «про тревел-аффилиатку»: ${quota.done.length} из ${quota.min} за неделю с ${quota.monday}, а эта статья не засчитывается`;
    if (quota.lastSlot && mode === 'hard') holds.push(`${msg}; это последний слот недели`);
    else notes.push(msg);
  }
  return { holds, notes };
}

const topicLines = (t) => [
  `- **Ключ:** ${t.keyword}`,
  `- **Тема:** ${t.topic ?? ''}`,
  `- **Тип:** ${t.kind === AFFILIATE ? 'про тревел-аффилиатку (`travel_affiliate`)' : 'общая (`travel_general`)'}`,
  t.reader ? `- **Читатель:** ${t.reader}` : t.kind === AFFILIATE ? '- **Читатель:** ведёт блог, сайт или соцсети о путешествиях' : '',
  t.outcome ? `- **После чтения сможет:** ${t.outcome}` : '',
  t.intent ? `- **Интент:** ${t.intent}` : '',
  t.angle ? `- **Угол:** ${t.angle}` : '',
  (t.sources_planned ?? []).length ? `- **Источники:** ${t.sources_planned.join(', ')}` : '',
].filter(Boolean);

/** Текст задания для промпта writer'а. */
export function renderBrief({ primary, reserve }) {
  if (!primary) return '';
  return [
    '## Задание автору',
    '',
    'Тему уже выбрал код. Напиши статью по ней, свою тему не подбирай.',
    '',
    ...topicLines(primary),
    '- **Глубина:** конкретные шаги, примеры или данные, которые читатель применит у себя, а не общие советы.',
    primary.kind === AFFILIATE ? '- Статья должна подходить под правило «Про тревел-аффилиатку» из `agents/rules.md`: конкретный тревел-продукт и партнёрская механика — основа статьи, а не один абзац.' : '',
    '',
    'Если реестр покрывает предмет темы, но не все цифры — сузь угол до подтверждённых данных и пиши (шаг 1a в `agents/writer.md`).',
    'После статьи поставь этой записи очереди `published` и `published_slug`. Поле `kind` не меняй.',
    ...(reserve ? [
      '',
      '### Запасная тема',
      '',
      'Только если **ни один** источник реестра не говорит о предмете основной темы: поставь основной `held` с причиной и пиши эту.',
      '',
      ...topicLines(reserve),
    ] : []),
  ].filter((l, i, all) => l !== '' || all[i - 1] !== '').join('\n');
}

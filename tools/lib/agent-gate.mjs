import { holdReasons as numberHoldReasons } from './verify-numbers.mjs';
import { holdReasons as topicHoldReasons } from './check-topics.mjs';
import { holdReasons as tpHoldReasons } from './check-travelpayouts.mjs';
import { holdReasons as overlapHoldReasons } from './check-topic-overlap.mjs';
import { holdReasons as claimHoldReasons } from './check-claims.mjs';
import { holdReasons as planHoldReasons } from './check-plans.mjs';
import { ARTICLES_DIR, isArticleFile } from './articles.mjs';

// Решение о публикации результата агента — код, а не модель (docs/launch-plan.md, «Guardrails»).
// Чистые функции без git и файлов: их проверяют тесты (tools/agent-gate.test.mjs), CLI — tools/agent-gate.mjs.

/** Файлы, которые агенту разрешено менять, кроме самих статей (content/articles/<slug>.json). Всё остальное — отказ. */
export const ALLOWED_FILES = [
  'content/facts.yaml',
  'content/sources.json',
  'content/queue.json',
  'content/glossary.json',
];

/**
 * discover только предлагает темы — дешёвый шаг, не должен и не должен уметь трогать статьи/факты/источники
 * (это работа writer/updater, с их собственными дорогими проверками). Остальные задачи — как раньше, весь список.
 */
const TASK_ALLOWED_FILES = { discover: ['content/queue.json'] };
const isAllowed = (task, f) => TASK_ALLOWED_FILES[task]?.includes(f) ?? (ALLOWED_FILES.includes(f) || isArticleFile(f));

/** Минимальный разбор content/policy.yaml: только нужные ключи (без YAML-зависимостей). */
export function parsePolicy(yaml) {
  const val = (re, d) => { const m = yaml.match(re); return m ? m[1] : d; };
  const num = (re, d) => Number(val(re, d));
  return {
    publish_mode: val(/^publish_mode:\s*(\w+)/m, 'review'),
    paused: val(/^paused:\s*(true|false)/m, 'true') === 'true', // неразборчиво → считаем, что пауза
    max_new_articles_per_week: num(/^\s+max_new_articles_per_week:\s*(\d+)/m, 5),
    max_changed_articles_per_run: num(/^\s+max_changed_articles_per_run:\s*(\d+)/m, 10),
    topic_discovery: val(/^topic_discovery:[^\n]*\n\s+enabled:\s*(true|false)/m, 'false') === 'true',
    // Автоодобрение: сильные предложения discover годятся writer'у без человека (см. writableTopics).
    topic_auto_approve: val(/^\s+auto_approve:\s*(true|false)/m, 'false') === 'true',
    topic_min_score: num(/^\s+min_score:\s*(\d+)/m, 7),
    discover_backlog_cap: num(/^\s+discover_backlog_cap:\s*(\d+)/m, 7),
    // Квота «про тревел-аффилиатку» (tools/lib/writer-brief.mjs). Нет блока — нет квоты.
    affiliate_quota: {
      mode: val(/^\s+travel_affiliate_mode:\s*(hard|soft)/m, 'hard'),
      stock: num(/^\s+travel_affiliate_stock:\s*(\d+)/m, 0),
      steps: [...yaml.matchAll(/^\s+-\s*\{\s*from:\s*(\d{4}-\d{2}-\d{2}),\s*min_per_week:\s*(\d+)\s*\}/gm)]
        .map((m) => ({ from: m[1], min: Number(m[2]) })),
    },
  };
}

/**
 * Первая публикация = самая ранняя строка `update_log`. Порядку строк в файле не доверяем: 2026-12-05 updater
 * вставил новую строку в начало списка, и пять статей от 11-09 стали выглядеть «новыми» — это раздуло недельный
 * лимит (8 вместо 3) и заблокировало writer. Валидатор теперь требует возрастающий порядок, а тут — страховка.
 */
export const firstPublished = (a) => {
  const dates = (a.update_log ?? []).map((e) => e.date).filter(Boolean).sort();
  return dates[0] ?? a.updated_at;
};
const daysAgo = (iso, now) => (now - new Date(`${iso}T00:00:00Z`)) / 86400000;

/** Сегодня в Японии: лимиты и расписание считаются по JST, а CI работает в UTC. */
const jstDate = (now = new Date()) => new Date(now.getTime() + 9 * 3600_000).toISOString().slice(0, 10);
/** Статья уже видна на сайте: без publish_at — сразу, с ним — с этого дня (запланированные ещё не опубликованы). */
const live = (a, now) => !a.publish_at || a.publish_at <= jstDate(now);

/** Статьи, впервые опубликованные за последние 7 дней (запланированные в будущем не считаются). */
export const publishedLastWeek = (articles, now = new Date()) =>
  articles.filter((a) => live(a, now)).filter((a) => { const d = firstPublished(a); return d && daysAgo(d, now) < 7; });

/**
 * Темы, которые писатель имеет право взять: одобренные человеком (ready/approved) плюс — если в policy.yaml
 * `topic_discovery.auto_approve: true` — сильные предложения discover (proposed/idea с score >= min_score).
 * Так очередь работает без человека: discover предлагает, код же и решает, что тема достаточно сильная.
 */
export const writableTopics = (queue, policy) => (queue ?? []).filter((q) =>
  ['ready', 'approved'].includes(q.status) ||
  (policy?.topic_discovery && policy?.topic_auto_approve &&
   ['proposed', 'idea'].includes(q.status) && (q.score ?? 0) >= policy.topic_min_score));
/** Неиспользованные темы в очереди: сколько discover может ещё добавить, прежде чем упрётся в cap. */
/** Неиспользованные темы в очереди: сколько discover может ещё добавить, прежде чем упрётся в cap. Плейсхолдер
 *  «(next)» — не тема и не занимает место в backlog-капе (2026-12-22 из-за него реальный лимит был 6 при cap 7). */
export const openTopics = (queue) => (queue ?? []).filter((q) => ['ready', 'approved', 'proposed', 'idea'].includes(q.status) && q.keyword !== '(next)');

/** Можно ли вообще запускать задачу. @returns {{run: boolean, reason?: string}} */
export function preCheck({ task, policy, articles, queue = null, affiliateShortage = 0, now = new Date() }) {
  if (policy.paused) return { run: false, reason: 'policy.yaml: paused = true' };
  if (task === 'writer' && queue && !writableTopics(queue, policy).length) {
    return { run: false, reason: 'в content/queue.json нет доступных тем (ready/approved, либо proposed/idea с score >= min_score при auto_approve)' };
  }
  if (task === 'discover') {
    if (!policy.topic_discovery) return { run: false, reason: 'policy.yaml: topic_discovery.enabled = false' };
    const n = openTopics(queue).length;
    // Нехватка тем для квоты важнее общего капа: иначе полная очередь общих тем не пускала бы нужные.
    if (n >= policy.discover_backlog_cap && !affiliateShortage) return { run: false, reason: `в очереди уже ${n} неиспользованных тем (ready/approved/proposed/idea) — discover ждёт, пока writer их разберёт` };
  }
  if (task === 'writer') {
    const n = publishedLastWeek(articles, now).length;
    if (n >= policy.max_new_articles_per_week) return { run: false, reason: `лимит: уже ${n} новых статей за 7 дней (max ${policy.max_new_articles_per_week})` };
  }
  return { run: true };
}

// Ставки комиссий — условия ASP (исключённая тема), а автосверки пропускают их, если цифры совпадают с источником
// (статья travelpayouts-high-commission-programs, 2026-12-24). Поэтому новый такой текст всегда смотрит человек.
const RATE_WORDS = /報酬率|料率|コミッション|RevShare|commission|reward rate|revenue share/i;
const PERCENT = /\d\s*[%％]/;

/** Блоки статьи (абзац, таблица, шаг, вопрос FAQ), где рядом названы ставка комиссии и проценты. */
export function commissionBlocks(article) {
  const { answer_first, sections = [], faq = [], matome = [] } = article ?? {};
  return [answer_first, ...sections.flatMap((s) => s.b ?? []), ...faq, ...matome]
    .filter(Boolean)
    .map((block) => JSON.stringify(block))
    .filter((text) => RATE_WORDS.test(text) && PERCENT.test(text));
}

/**
 * Решение по результату запуска.
 * @returns {{decision: 'merge'|'hold'|'reject'|'empty', reasons: string[], summary: object}}
 *   merge  — всё чисто, можно вливать (если publish_mode = auto и не dry run);
 *   hold   — PR открыть, но не вливать (нужен человек);
 *   reject — нарушение границ (чужие файлы, удаление статей, ошибки валидатора): PR не открывать;
 *   empty  — агент ничего не изменил.
 */
export function postCheck({ task, slug, policy, baseArticles, newArticles, changedFiles, untrackedFiles = [], validatorOk, report, numberCheck = null, topicCheck = null, tpCheck = null, overlapCheck = null, claimCheck = null, planCheck = null, blockedTopics = null, briefCheck = null, publishDate = '', now = new Date() }) {
  const reject = [], hold = [], notes = [];
  // Новые неотслеживаемые файлы — черновики агента (скрипты и т. п.): не коммитятся, только отмечаем.
  // Кроме папки статей: workflow добавляет её в коммит целиком, поэтому чужой файл в ней — отказ.
  const scratch = untrackedFiles.filter((f) => !isAllowed(task, f) && !f.startsWith('agent-out/') && !f.startsWith(`${ARTICLES_DIR}/`));
  if (scratch.length) notes.push(`временные файлы агента не публикуются: ${scratch.join(', ')}`);
  const files = changedFiles.filter((f) => !f.startsWith('agent-out/') && !scratch.includes(f));
  if (!files.length) return { decision: 'empty', reasons: ['агент ничего не изменил', ...notes], summary: {} };

  for (const f of files) if (!isAllowed(task, f)) reject.push(`изменён запрещённый файл: ${f}`);
  if (!validatorOk) reject.push('node tools/validate.mjs: есть ошибки');

  const base = new Map(baseArticles.map((a) => [a.slug, a]));
  const next = new Map(newArticles.map((a) => [a.slug, a]));
  const removed = [...base.keys()].filter((s) => !next.has(s));
  const added = [...next.keys()].filter((s) => !base.has(s));
  const changed = [...next.keys()].filter((s) => base.has(s) && JSON.stringify(base.get(s)) !== JSON.stringify(next.get(s)));

  if (added.includes('en')) reject.push('slug «en» зарезервирован (английская версия страницы = её адрес + en/)');
  if (removed.length) reject.push(`удалены или переименованы статьи: ${removed.join(', ')} (slug после публикации не меняется)`);

  if (task === 'writer') {
    for (const s of added) {
      if (!(next.get(s).sources ?? []).length) hold.push(`${s}: у новой статьи нет источников (sources пуст) — факты нечем проверить`);
      // Догоняющая публикация (--publish_date): дата должна быть ровно та, что просили, иначе статья
      // выглядит «свежей» и обходит смысл догона (а модель легко подставляет сегодняшнее число сама).
      if (publishDate) {
        const fp = firstPublished(next.get(s));
        if (fp !== publishDate) hold.push(`${s}: дата первой публикации ${fp}, ожидалась ${publishDate} (запрошенная дата догоняющей публикации)`);
      }
    }
    if (added.length > 1) reject.push(`за запуск больше одной новой статьи: ${added.join(', ')}`);
    // 2026-12-14: writer отметил тему published и добавил факты, а саму статью не добавил
    // (писал её во временный файл и скрипт, который не мог запустить) — гейт влил это как merge.
    // Пустой прогон writer'а не вливаем: изменения отбрасываются целиком, тема остаётся в очереди.
    if (!added.length) reject.push('writer не создал новую статью: в content/articles/ не появилось ни одной новой статьи');
    const week = publishedLastWeek(baseArticles, now).length + added.length;
    if (week > policy.max_new_articles_per_week) hold.push(`лимит новых статей за 7 дней: ${week} > ${policy.max_new_articles_per_week}`);
  } else if (added.length) {
    reject.push(`${task} не создаёт статьи: ${added.join(', ')}`);
  }
  if (task === 'editor' && slug) {
    const others = changed.filter((s) => s !== slug);
    if (others.length) hold.push(`редактор изменил не только ${slug}: ${others.join(', ')}`);
  }
  if (changed.length > policy.max_changed_articles_per_run) {
    hold.push(`изменено статей: ${changed.length} > ${policy.max_changed_articles_per_run}`);
  }

  // Дата обновления двигается только вместе с новой строкой 更新履歴 (agents/seo-ja.md §2).
  for (const s of changed) {
    const b = base.get(s), n = next.get(s);
    if (b.updated_at !== n.updated_at && (n.update_log?.length ?? 0) <= (b.update_log?.length ?? 0)) {
      hold.push(`${s}: updated_at изменён без новой строки update_log (освежение даты запрещено)`);
    }
  }

  // Только новый или изменённый текст: уже опубликованные ставки не задерживают обычные обновления.
  for (const s of [...added, ...changed]) {
    const before = new Set(commissionBlocks(base.get(s)));
    if (commissionBlocks(next.get(s)).some((b) => !before.has(b))) hold.push(`${s}: в новом тексте есть ставки комиссий — нужен человек`);
  }

  // О Travelpayouts — проверка по одобренным фактам (tools/check-travelpayouts.mjs), не по дословному совпадению.
  hold.push(...tpHoldReasons(tpCheck));

  // Автосверка изменённых цифр с источниками (tools/verify-numbers.mjs): расхождение — PR ждёт человека.
  hold.push(...numberHoldReasons(numberCheck));
  // Утверждения со ссылкой на источник чинит tools/check-claims.mjs; сюда доходит только непочиненное.
  hold.push(...claimHoldReasons(claimCheck));
  hold.push(...planHoldReasons(planCheck));
  // Список запрещённых тем восстанавливает tools/protect-queue.mjs; если тот шаг не сработал, ловит гейт.
  if (blockedTopics && JSON.stringify(blockedTopics.before) !== JSON.stringify(blockedTopics.after)) hold.push('content/queue.json: изменён список blocked_topics');
  // Смысловая проверка исключённых тем (tools/check-topics.mjs): пересказ права/налогов/условий ASP другими словами.
  hold.push(...topicHoldReasons(topicCheck));
  // discover: новая тема не должна дублировать интент уже опубликованной статьи (tools/check-topic-overlap.mjs) —
  // модель, которая сама предложила тему, плохо замечает это за собой (travel-blog-affiliate, 2026-11-26).
  hold.push(...overlapHoldReasons(overlapCheck));

  // Статья должна быть по заданию, которое выдал код, и не ломать недельную квоту (tools/lib/writer-brief.mjs).
  hold.push(...(briefCheck?.holds ?? []));
  notes.push(...(briefCheck?.notes ?? []));

  if (!report) hold.push('нет отчёта агента (agent-out/report.json)');
  else {
    if (report.needs_human) hold.push(`агент просит человека: ${report.needs_human_reason || 'без причины'}`);
    if (report.injection_suspected) hold.push('агент подозревает prompt injection на внешней странице');
  }
  if (policy.paused) hold.push('policy.yaml: paused = true');
  if (policy.publish_mode !== 'auto') hold.push(`publish_mode = ${policy.publish_mode}`);

  const decision = reject.length ? 'reject' : hold.length ? 'hold' : 'merge';
  return { decision, reasons: [...reject, ...hold, ...notes], summary: { added, changed, removed } };
}

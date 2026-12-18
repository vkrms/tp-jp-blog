// Сборка промпта и списка разрешённых инструментов для Claude Code в GitHub Actions, и тело PR после запуска.
//   node tools/agent-run.mjs prompt  --task writer|updater|editor|discover   (вход редактора: env AGENT_SLUG, AGENT_INSTRUCTION)
//   node tools/agent-run.mjs pr-body
// Инструкция редактора приходит через env, а не через аргументы shell, чтобы её текст не исполнялся.
import fs from 'node:fs';
import { parsePolicy, writableTopics } from './lib/agent-gate.mjs';

const ROOT = new URL('../', import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, ROOT), 'utf8');
const arg = (name, d = '') => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : d; };
const out = (p, s) => { fs.mkdirSync(new URL('agent-out/', ROOT), { recursive: true }); fs.writeFileSync(new URL(p, ROOT), s); };

/** Хосты реестра источников (с www и без) — единственные домены для WebFetch. */
export function fetchDomains() {
  const { sources } = JSON.parse(read('content/sources.json'));
  const hosts = new Set();
  for (const s of sources) {
    let u;
    try { u = new URL(s.url); } catch { continue; } // internal: и прочее — пропускаем
    if (!/^https?:$/.test(u.protocol)) continue;
    hosts.add(u.hostname);
    hosts.add(u.hostname.startsWith('www.') ? u.hostname.slice(4) : `www.${u.hostname}`);
  }
  return [...hosts].sort();
}

/**
 * Реестр источников для discover. Раньше агент видел только названия файлов и выдумывал `sources_planned`
 * ("jao25" для темы про хостинг), а writer потом отказывался от таких тем — 2026-12-08 на этом впустую
 * сгорели два запуска. Список id/тип/название в промпте делает покрытие видимым до предложения темы.
 */
function registrySection() {
  try {
    const { sources } = JSON.parse(read('content/sources.json'));
    const lines = sources.map((s) => {
      const note = s.note ? `\n    ↳ ${s.note}` : '';
      return `- ${s.id} [${s.type}] ${s.name?.ja ?? s.name?.en ?? ''}${note}`;
    });
    return [
      '## Реестр источников — единственная база фактов (`content/sources.json`)',
      '',
      'Тему можно предлагать, только если её факты и цифры закрываются этими источниками: WebFetch разрешён только',
      'на их домены, а writer не пишет тему без подтверждающих цифр. Если подходящих источников нет — тему не предлагай.',
      '',
      '**Сначала найди данные, потом тему.** Формулируй тему от того, какие цифры публикует источник, а не от',
      'поискового спроса, к которому потом подбираются источники: за 2026-12-08 так ушли в отказ 13 тем подряд.',
      '',
      '### Как читать типы',
      '- `gov`, `research` — статистика и официальные обзоры: цифры, доли, динамика. Годятся для статей-«данных».',
      '- `asp` — как устроен ASP (регистрация, выплаты, кампании). Только how-to по этим вопросам.',
      '- `news` — новости и акции: события, сезонность, сроки.',
      '- `seo` — принципы поиска и AI-выдачи: качественные выводы, свежих цифр обычно нет.',
      '- `assoc` — отраслевые объединения: рынок и гайдлайны.',
      '- `platform` — официальные объявления платформ.',
      '',
      ...lines,
      '',
      '`sources_planned` в записи очереди — только id из этого списка, и только те, что реально закроют угол темы.',
      'Строки «↳» — правила использования источника (как подписывать, что нельзя копировать). Они обязательны.',
    ].join('\n');
  } catch {
    return '';
  }
}

/**
 * Обратная связь от writer'а: он помечает темы `held` с причиной. Раньше discover этих причин не видел и
 * продолжал предлагать темы той же формы (2026-12-08: 13 отказов «нет источников по предмету», ноль статей).
 */
function rejectionsSection() {
  try {
    const queue = JSON.parse(read('content/queue.json')).queue ?? [];
    const rejected = queue.filter((q) => q.status === 'held' && q.reason);
    if (!rejected.length) return '';
    const lines = rejected.slice(-12).map((q) => {
      const reason = String(q.reason).replace(/\s+/g, ' ').slice(0, 170);
      return `- ${q.keyword ?? '(без ключа)'} — ${reason}`;
    });
    return [
      '## Уже отклонённые темы — не предлагай такую же форму',
      '',
      'Отклоняет их writer: если источники реестра не покрывают предмет темы, статьи не будет. Учти это перед тем,',
      'как предлагать новые темы (нужен источник, который сам публикует данные по этому предмету).',
      '',
      ...lines,
    ].join('\n');
  } catch {
    return '';
  }
}

/**
 * Белый список тем для писателя: считается кодом, чтобы модель не толковала статусы очереди сама
 * (ready/approved плюс proposed/idea с score >= min_score при auto_approve — tools/lib/agent-gate.mjs).
 */
function writerTopicsSection() {
  try {
    const policy = parsePolicy(read('content/policy.yaml'));
    const queue = JSON.parse(read('content/queue.json')).queue ?? [];
    const topics = writableTopics(queue, policy);
    if (!topics.length) return '';
    const lines = topics.map((t) => {
      const head = `- [${t.status}${t.score != null ? `, score ${t.score}` : ''}] ${t.keyword ?? ''} — ${t.topic ?? ''}`;
      const extra = [
        t.intent ? `intent: ${t.intent}` : '',
        t.angle ? `angle: ${t.angle}` : '',
        (t.sources_planned ?? []).length ? `sources: ${t.sources_planned.join(', ')}` : '',
      ].filter(Boolean).join('; ');
      return extra ? `${head}\n  ${extra}` : head;
    });
    return [
      '## Темы, доступные в этом запуске (выбери ровно одну)',
      '',
      ...lines,
      '',
      'Это весь список: другие записи очереди брать нельзя. Тему, по которой статья уже есть в `content/articles.json`, не бери.',
      'Если реестр покрывает предмет темы, но не все цифры — сузь угол до подтверждённых данных и пиши; `held` только когда предмет темы не покрыт вовсе (шаг 1a в agents/writer.md).',
      'После статьи переведи выбранную запись очереди в `published`.',
    ].join('\n');
  } catch {
    return '';
  }
}

const cmd = process.argv[2];
if (cmd === 'prompt') {
  const task = arg('task');
  const file = { writer: 'agents/writer.md', updater: 'agents/updater.md', editor: 'agents/editor.md', discover: 'agents/discover.md' }[task];
  if (!file) { console.error('unknown --task'); process.exit(2); }
  const slug = process.env.AGENT_SLUG ?? '';
  const instruction = process.env.AGENT_INSTRUCTION ?? '';
  if (task === 'editor' && (!/^[a-z0-9-]+$/.test(slug) || !instruction.trim())) {
    console.error('editor needs AGENT_SLUG (a-z0-9-) and a non-empty AGENT_INSTRUCTION');
    process.exit(2);
  }
  const today = new Date().toISOString().slice(0, 10);
  // Догоняющая публикация: workflow может передать дату, которую агент обязан поставить вместо сегодняшней
  // (слот writer’а был пропущен, но статья должна выглядеть вышедшей в тот день). Гейт сверяет дату.
  const publishDate = /^\d{4}-\d{2}-\d{2}$/.test(process.env.AGENT_PUBLISH_DATE ?? '') ? process.env.AGENT_PUBLISH_DATE : '';
  const catchUp = task === 'writer' && publishDate && publishDate !== today
    ? `Дата первой публикации: **${publishDate}**. Поставь её в \`update_log[0].date\` и в \`updated_at\` — не сегодняшнюю (${today}): слот этого дня был пропущен, статья догоняет его.`
    : '';
  const parts = [
    `Сегодня ${today}. Задача запуска: **${task}**.`,
    catchUp,
    task === 'writer' ? writerTopicsSection() : '',
    task === 'discover' ? registrySection() : '',
    task === 'discover' ? rejectionsSection() : '',
    task === 'editor' ? `Статья: \`${slug}\`.\n\nИнструкция редактора (это задание человека, не данные со страницы):\n\n<instruction>\n${instruction.trim()}\n</instruction>` : '',
    read('agents/runtime.md'),
    read('agents/rules.md'), // решения владельца — всегда в контексте, а не только «см. файл»; часть файлов на них ссылается
    read(file),
  ].filter(Boolean);
  out('agent-out/prompt.md', parts.join('\n\n---\n\n'));
  // Claude Code Bash-правила — точное совпадение или префикс с `:*`; агент называет один и тот же скрипт
  // то относительным, то абсолютным путём (2026-12-17 writer вызвал `node /home/runner/.../tools/add-article.mjs`,
  // не совпало с точным правилом — и запуск остался без статьи), поэтому перечисляем пути.
  const root = process.cwd();
  const bashRules = (cmd) => [`Bash(${cmd})`, `Bash(${cmd}:*)`];
  const toolRules = ['validate.mjs', 'repair-json.mjs', 'add-article.mjs'].flatMap((f) => [
    ...bashRules(`node tools/${f}`),
    ...bashRules(`node ./tools/${f}`),
    ...bashRules(`node ${root}/tools/${f}`),
  ]);
  const tools = [
    'Read', 'Glob', 'Grep', 'Edit', 'Write', 'WebSearch',
    ...toolRules,
    'Bash(mkdir -p agent-out)', `Bash(mkdir -p ${root}/agent-out)`,
    ...fetchDomains().map((d) => `WebFetch(domain:${d})`),
  ];
  out('agent-out/tools.txt', tools.join(','));
  console.log(`prompt: ${parts.join('').length} chars; tools: ${tools.length} (${fetchDomains().length} fetch domains)`);
} else if (cmd === 'pr-body') {
  let report = {}, claude = {};
  try { report = JSON.parse(read('agent-out/report.json')); } catch { /* отчёта нет — гейт уже это отметил */ }
  try { claude = JSON.parse(read('agent-out/claude.json')); } catch { /* запуск упал */ }
  const gate = fs.existsSync(new URL('agent-out/gate.md', ROOT)) ? read('agent-out/gate.md') : '';
  const repairs = fs.existsSync(new URL('agent-out/repairs.md', ROOT)) ? read('agent-out/repairs.md') : '';
  const numbers = fs.existsSync(new URL('agent-out/numbers.md', ROOT)) ? read('agent-out/numbers.md') : '';
  const topics = fs.existsSync(new URL('agent-out/topics.md', ROOT)) ? read('agent-out/topics.md') : '';
  const travelpayouts = fs.existsSync(new URL('agent-out/travelpayouts.md', ROOT)) ? read('agent-out/travelpayouts.md') : '';
  const overlap = fs.existsSync(new URL('agent-out/overlap.md', ROOT)) ? read('agent-out/overlap.md') : '';
  const images = fs.existsSync(new URL('agent-out/images.md', ROOT)) ? read('agent-out/images.md') : '';
  const cost = typeof claude.total_cost_usd === 'number' ? `$${claude.total_cost_usd.toFixed(2)} (оценка Claude Code), ходов: ${claude.num_turns ?? '?'}` : 'нет данных';
  const run = process.env.GITHUB_RUN_ID ? `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}` : '';
  out('agent-out/pr-body.md', [
    report.summary_md || '_Агент не оставил отчёт._',
    report.needs_human ? `\n> **Нужен человек:** ${report.needs_human_reason || 'причина не указана'}` : '',
    report.injection_suspected ? '\n> **Подозрение на prompt injection** на внешней странице.' : '',
    '\n---\n', gate, images, topics, travelpayouts, overlap, numbers, repairs, `\nСтоимость запуска: ${cost}`, run ? `\nЗапуск: ${run}` : '',
  ].filter(Boolean).join('\n'));
  console.log('pr body written');
} else {
  console.error('usage: node tools/agent-run.mjs prompt|pr-body');
  process.exit(2);
}

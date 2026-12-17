// Дописывание статьи-черновика в content/articles.json (CLI — tools/add-article.mjs).
// 2026-12-14 и 2026-12-16 writer пытался дописать статью собственным скриптом (`node -e`, add-article.py),
// упирался в запрос разрешения и завершал запуск с пустым гейтом. Теперь это одна разрешённая команда,
// и файл не переформатируется: новая статья дописывается текстом в конец массива (в файле есть компактные
// вложенные массивы, поэтому JSON.stringify всего файла даёт большой дифф).

export const REQUIRED_FIELDS = [
  'slug', 'category', 'title', 'answer_first', 'sections', 'faq', 'matome', 'sources', 'update_log', 'updated_at',
];
const SLUG_RE = /^(?!en$)[a-z0-9]+(-[a-z0-9]+)*$/;

/** Проверка черновика до записи. existingSlugs — slug'и уже существующих статей. */
export function draftErrors(draft, existingSlugs = []) {
  if (!draft || typeof draft !== 'object' || Array.isArray(draft)) return ['черновик должен быть JSON-объектом одной статьи'];
  const errs = [];
  if (typeof draft.slug !== 'string' || !SLUG_RE.test(draft.slug)) {
    errs.push(`slug «${draft.slug}» не подходит (латиница/цифры/дефисы; «en» зарезервирован)`);
  } else if (existingSlugs.includes(draft.slug)) {
    errs.push(`статья со slug «${draft.slug}» уже есть в content/articles.json`);
  }
  for (const f of REQUIRED_FIELDS) {
    if (draft[f] == null || (Array.isArray(draft[f]) && !draft[f].length)) errs.push(`нет поля ${f}`);
  }
  if (typeof draft.updated_at === 'string' && !/^\d{4}-\d{2}-\d{2}$/.test(draft.updated_at)) {
    errs.push(`updated_at: нужна дата ГГГГ-ММ-ДД (сейчас ${JSON.stringify(draft.updated_at)})`);
  }
  return errs;
}

/** Дописать статью в конец JSON-массива, сохранив форматирование существующего текста. */
export function appendArticle(text, draft) {
  const items = JSON.parse(text);
  if (!Array.isArray(items)) throw new Error('content/articles.json должен быть JSON-массивом');
  // элемент массива в файле имеет отступ в один пробел; JSON.stringify(..., null, 1) внутри даёт 1 пробел на уровень
  const item = JSON.stringify(draft, null, 1).split('\n').map((l) => ` ${l}`).join('\n');
  if (!items.length) {
    const next = `[\n${item}\n]\n`;
    JSON.parse(next);
    return next;
  }
  const idx = text.lastIndexOf('\n]');
  if (idx === -1) throw new Error('в content/articles.json не найден закрывающий массив');
  const tail = text.slice(idx);
  if (!/^\n\]\s*$/.test(tail)) throw new Error('неожиданный конец content/articles.json');
  const next = text.slice(0, idx) + ',\n' + item + tail;
  const parsed = JSON.parse(next);
  if (parsed.length !== items.length + 1) throw new Error('не удалось дописать статью');
  return next;
}

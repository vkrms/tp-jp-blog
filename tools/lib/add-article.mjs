// Проверка статьи-черновика перед записью в content/articles/<slug>.json (CLI — tools/add-article.mjs).
// 2026-12-14 и 2026-12-16 writer пытался записать статью собственным скриптом (`node -e`, add-article.py),
// упирался в запрос разрешения и завершал запуск с пустым гейтом. Теперь это одна разрешённая команда.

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
    errs.push(`статья со slug «${draft.slug}» уже есть`);
  }
  for (const f of REQUIRED_FIELDS) {
    if (draft[f] == null || (Array.isArray(draft[f]) && !draft[f].length)) errs.push(`нет поля ${f}`);
  }
  if (typeof draft.updated_at === 'string' && !/^\d{4}-\d{2}-\d{2}$/.test(draft.updated_at)) {
    errs.push(`updated_at: нужна дата ГГГГ-ММ-ДД (сейчас ${JSON.stringify(draft.updated_at)})`);
  }
  return errs;
}

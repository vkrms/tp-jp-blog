// Structural checks of an article that the Astro components rely on (ArticleCard, ArticleLayout, ArticleHeader,
// UpdateLog). 2026-12-21: the writer submitted `level: "中級"` and `sections: [{heading, blocks}]`;
// validate.mjs missed both (it only checked s.h when present and iterated `s.b || []`), so the PR merged and
// the deploy build broke on tr(T.lvl[article.level]) — and would break again on `section.b.map`.
const isText = (v) =>
  (Array.isArray(v) && v.length === 2) ||
  (!!v && typeof v === 'object' && !Array.isArray(v) && typeof v.ja === 'string' && typeof v.en === 'string');

export const SECTION_KEYS = ['h', 'b'];

/** @returns {string[]} error messages (empty when the shape is valid). */
export function articleShapeErrors(a) {
  const e = [];
  if (![0, 1].includes(a.level)) e.push(`level: нужен 0 или 1 (сейчас ${JSON.stringify(a.level)})`);
  if (typeof a.read_minutes !== 'number' || !(a.read_minutes > 0)) e.push(`read_minutes: нужно положительное число (сейчас ${JSON.stringify(a.read_minutes)})`);
  if (typeof a.keyword !== 'string' || !a.keyword.trim()) e.push('keyword: нужна непустая строка');
  if (!Array.isArray(a.sections)) e.push('sections: нужен массив');
  for (const [i, s] of (a.sections || []).entries()) {
    if (!s || typeof s !== 'object' || Array.isArray(s)) { e.push(`sections[${i}]: нужен объект {h, b}`); continue; }
    for (const k of Object.keys(s)) if (!SECTION_KEYS.includes(k)) e.push(`sections[${i}]: неизвестный ключ «${k}» (нужны только h и b)`);
    if (s.h == null) e.push(`sections[${i}]: нет поля h (заголовок)`);
    else if (!isText(s.h)) e.push(`sections[${i}].h: нужен текст на обоих языках (ja и en)`);
    if (!Array.isArray(s.b)) e.push(`sections[${i}]: нет массива b (блоки)`);
  }
  for (const [i, l] of (a.update_log || []).entries()) {
    if (!isText(l?.public)) e.push(`update_log[${i}].public: нужен текст на обоих языках (ja и en)`);
  }
  return e;
}

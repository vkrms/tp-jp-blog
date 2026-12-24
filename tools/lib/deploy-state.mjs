// Сверка живого сайта с main (docs/spec-autonomy.md, §6.5). Чистая функция; git и сеть — tools/deploy-check.mjs.
/** Нужен ли повторный деплой. `includes(sha)` — содержит ли задеплоенный коммит нужный коммит сайта. */
export const needsDeploy = ({ liveSha, siteSha, includes, running }) => !running && (!liveSha || !includes(siteSha));

/** Адреса для проверки после деплоя: версия, sitemap и самая свежая видимая статья. */
export function smokeTargets(articles, today, site) {
  const first = (a) => a.publish_at ?? (a.update_log ?? []).map((e) => e.date).sort()[0] ?? a.updated_at;
  const latest = articles.filter((a) => !a.publish_at || a.publish_at <= today).sort((a, b) => first(a).localeCompare(first(b))).at(-1);
  return [`${site}/sitemap.xml`, ...(latest ? [`${site}/articles/${latest.slug}/`] : [])];
}

# Для devops: настройки хостинга jp-blog.travelpayouts.com (временный документ)

Дата: 2026-11-26, обновлено 2026-12-17. Удалить после того, как вопросы закрыты.

Сайт `https://jp-blog.travelpayouts.com/` — статический (HTML/CSS/JS, сборка Astro), выкладывается из GitHub Actions по SSH (rsync в `public_html`). Файл `.htaccess` лежит в корне сайта (исходник `astro/public/.htaccess`) и выкладывается деплоем.

## Статус на 2026-12-15

Владелец включил кастомный `.htaccess` в hPanel — платформа применила его частично. Проверено `curl`:

| Что настроено в `.htaccess` | Что на самом деле (2026-12-15) |
|---|---|
| `ErrorDocument 404 /404.html` | ✅ работает: несуществующий адрес → **404** + `/404.html` (было 200 + главная) |
| `RedirectMatch 301` старых EN-адресов (`mod_alias`) | ✅ работает: `/en/articles/` → `/articles/en/`, `/en/articles/<slug>/` → `/articles/<slug>/en/`, `/en/glossary/` → `/glossary/en/` |
| `Header set Cache-Control` (`mod_headers`) | ❌ **игнорируется**: ни на HTML, ни на `/_astro/*.css` заголовка `Cache-Control` нет вообще (старый дефолт платформы `max-age=31536000` при этом пропал) |
| `ExpiresByType` в `<IfModule mod_expires.c>` | ❌ тоже не применяется (проверено 2026-12-15) |
| `RewriteRule` http → https | ⚠️ **удалён из `.htaccess`** — см. «Грабли» ниже; http → https при этом работает (редиректит платформа/edge) |
| `Options -Indexes` | 403 на листинг каталога |

### Что осталось нужно

1. **Кэш HTML.** Сейчас в ответах нет `Cache-Control` вовсе — браузеры и промежуточные кэши переходят на эвристический кэш (~10% от возраста с `Last-Modified`), а хэшированные `/_astro/*` потеряли длинный кэш. Проявилось 2026-12-17 (см. «Симптом» ниже). Нужно одно из:
   - включить `mod_headers` (и/или `mod_expires`) для кастомного `.htaccess` — тогда уже написанный блок в `astro/public/.htaccess` начнёт отдавать `Cache-Control: public, max-age=0, must-revalidate` для `*.html` и `public, max-age=31536000, immutable` для `/_astro/*`;
   - либо выставить TTL кэша по типам файлов в панели (LiteSpeed cache), если такая настройка есть.
2. **Edge перед сайтом (к Travelpayouts devops).** DNS `jp-blog.travelpayouts.com` указывает не на Hostinger, а на edge Travelpayouts: `135.106.198.37/114` (AS50340 Selectel, Москва) и `94.131.81.109` / `94.131.82.6` (AS208795 Cloud Services Kazakhstan, Алматы); TLS-сертификат — `*.travelpayouts.com` (Let's Encrypt, до 18.01.2027). Заголовки Hostinger (`platform: hostinger`, `x-litespeed-cache`) просто проксируются. Вопросы: кэширует ли этот прокси HTML (если да — какой TTL и есть ли purge-хук, который можно дёргать из деплоя); он же, судя по всему, делает http → https.
3. **CDN Hostinger — включён в hPanel, но в пути не участвует**: DNS указывает на edge Travelpayouts (п.2). Либо направить DNS на CNAME, который показывает панель CDN, либо выключить CDN в hPanel, чтобы не путал при отладке кэша.

## Грабли: `RewriteCond %{HTTPS} !=on` за прокси

2026-12-15, сразу после включения `.htaccess`: правило

```apache
RewriteCond %{HTTPS} !=on
RewriteRule ^ https://%{HTTP_HOST}%{REQUEST_URI} [L,R=301]
```

за прокси Hostinger ведёт себя как **бесконечный редирект на тот же URL**: `%{HTTPS}` на бэкенде = `off`, поэтому на каждый некэшированный запрос отдаётся `301 Location: https://<тот же адрес>`. LiteSpeed успел закэшировать этот `301` для `/` (`x-litespeed-cache: HIT`), и главная была в цикле. Вдобавок `RewriteRule` срабатывает раньше `RedirectMatch`, поэтому старые EN-адреса получали тот же self-301 вместо редиректа. Правило удалено (коммит `a532ba3`) — http → https и так делает платформа/edge. **Не возвращать.**

## Симптом: главная и `/articles/` показывают разный порядок статей после деплоя (2026-12-17)

После деплоя бэкфилла `inbound-vs-outbound-strategy` (13:16 JST) владелец увидел, что на главной первой стоит `seasonal-content-calendar`, а в `/articles/` — уже новая статья. Это **не ошибка сортировки**: обе страницы сортируют по дате первой публикации (`astro/src/data/content.ts` → `publishedAt`), и на сервере обе отдают новую статью первой (первая ссылка на `/` — `sales-calendar` — это тикер «お知らせ», не список статей).

Проверено: все четыре edge-IP отдают одинаковый свежий HTML одного билда (одинаковые `etag` и `last-modified: 2026-12-17 04:16:33 GMT`), а `Cache-Control` в ответах нет — значит, дело в эвристическом кэше браузера (или промежуточного кэша) без заголовков, как в п.1 «Что осталось нужно». У владельца лечится жёсткой перезагрузкой (`Cmd+Shift+R`) / приватным окном; серверный фикс — `Cache-Control` через `mod_headers` (см. п.1).

Диагностика (сравнить все edge-IP):

```sh
for ip in 135.106.198.114 94.131.82.6 135.106.198.37 94.131.81.109; do
  echo "== $ip"
  curl -s --resolve jp-blog.travelpayouts.com:443:$ip https://jp-blog.travelpayouts.com/ | grep -o 'href="/articles/[a-z0-9-]*/"' | head -5
  curl -sI --resolve jp-blog.travelpayouts.com:443:$ip https://jp-blog.travelpayouts.com/ | grep -iE 'etag|last-modified|cache-control'
done
```

## Как проверить после изменений

```sh
# 1. кэш HTML: ожидаем public, max-age=0, must-revalidate (сейчас заголовка нет)
curl -sI https://jp-blog.travelpayouts.com/articles/market-size/ | grep -i cache-control
# ассеты — на год, immutable
curl -sI "https://jp-blog.travelpayouts.com$(curl -s https://jp-blog.travelpayouts.com/ | grep -oE '/_astro/[^"]+\.css' | head -1)" | grep -i cache-control

# 2. 404: ожидаем 404, не 200
curl -s -o /dev/null -w "%{http_code}\n" https://jp-blog.travelpayouts.com/no-such-page-xyz/

# 3. редиректы старых EN-адресов: 301 и сразу https-адрес (без промежуточного http)
curl -s -o /dev/null -w "%{http_code} → %{redirect_url}\n" https://jp-blog.travelpayouts.com/en/articles/market-size/
curl -s -o /dev/null -w "%{http_code} → %{redirect_url}\n" https://jp-blog.travelpayouts.com/en/glossary/
```

## История (2026-11-26)

До включения кастомного `.htaccess` платформа его не применяла вовсе: HTML отдавался с `cache-control: max-age=31536000` (год), любой несуществующий адрес — 200 и главная страница, редиректов не было. Это и было причиной «расхождения» японской и английской версий индекса у владельца: браузер держал старую копию страницы с годовым `max-age`, а старый адрес `/en/articles/` отдавал японскую главную.

## Заодно, на будущее (не срочно)

Для стадии 2 (админка на Laravel, `docs/spec.md` §2.2, §11.1) понадобится: PHP **8.3+** с `mbstring`, `intl`, `pdo_mysql`, `curl`; MySQL; cron раз в минуту (`php artisan schedule:run`); отдельный поддомен для админки с document root на `laravel/public`. Стоит заранее проверить, поддерживает ли эта платформа такой вариант.

Вопросы — Павел.

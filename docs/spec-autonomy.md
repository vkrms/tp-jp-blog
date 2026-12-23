# Spec: autonomy backlog — pipeline self-sufficiency & owner inputs (2026-12-23)

Status: **draft, planning only** (branch `spec/autonomy-backlog`). Nothing described here is implemented yet.
Related: `docs/autonomy-backlog.md` (what shipped 2026-12-22 and the short intention list), `docs/plan-2026-12-21.md` (per-article JSON split).

## 1. Problem and goal

The pipeline is only nominally autonomous. Over the previous ~7 workdays the writer needed a human rescue on
12-16 (stall → backfill), 12-17 (absolute-path permission denied → missed day), 12-21 (wrong schema merged →
deploy build broke → repair) and 12-22 (`point` blocks wrong shape + a wrong figure → gate reject → salvage).
Only 12-18 went through cleanly.

Fixes shipped 2026-12-22 (see `docs/autonomy-backlog.md`): article-shape validation (`tools/lib/article-schema.mjs`),
date-range comparison in `verify-numbers`, `add-article` permission variants + workflow draft fallback, writer
prompt schema skeleton incl. `point`, pre-merge `astro check` + production build, fail on writer no-op
(`gate: empty`), daily digest (`tools/digest.mjs` + "Pipeline digest" issue), `(next)` excluded from the backlog
cap, overlap check against open queue topics, deploy rsync retry, prompt guardrails.

Goals of this backlog:
- 5/5 writer workdays publish an article without human intervention; a human is pulled in only for fact/policy
  doubts (and the weekly digest review).
- Failures are visible and recoverable without editing code.
- Cost stays bounded (~$2/article, bounded repair attempts).
- The new owner inputs below are enforced by the system where practical, not only by prompt text.

Non-goals: removing humans from fact/policy decisions; moving content to a DB/CMS (stage 2, `docs/spec.md`);
changing the article block schema.

## 2. New owner inputs (2026-12-23) — must be included

Original wording is quoted in Russian; translations are working interpretations.

### O1 — Editor date semantics

> «Агенту-редактору: менять дату только при содержательной правке. Если изменились факты, сроки, условия или
> смысл текста, в одном запуске меняем видимую дату обновления, updated_at и dateModified; datePublished не
> трогаем. Опечатка, перестановка ссылок и повторный прогон без правок не меняют дату.»

**Requirement:** the editor changes dates only on substantive edits — changed facts, deadlines (сроки), conditions
(условия) or meaning of the text. In one editor run the visible update date, `updated_at` and JSON-LD
`dateModified` move together; `datePublished` is never touched. Typos, link reordering and a repeat run with no
edits do not change the date.

**How it works today:**
- Visible update date = `article.updated_at` (`astro/src/components/article/ArticleHeader.astro:30`,
  `EndStrip` also shows published/updated; `dateDots(article.updated_at)`).
- JSON-LD (`astro/src/components/seo/ArticleJsonLd.astro`): `datePublished = publishedAt(article)` (earliest
  `update_log` date), `dateModified = article.updated_at`. Both are derived, so they follow `update_log`/`updated_at`.
- `tools/validate.mjs`: `updated_at` format, `update_log` non-empty and ascending; `tools/lib/article-schema.mjs`:
  `update_log[].public` bilingual.
- Gate (`tools/lib/agent-gate.mjs` postCheck) holds if `updated_at` changed without a new `update_log` row.
- `agents/editor.md` step 5 lists "new fact, number, section, substantial meaning change"; typos/style/title don't
  change the date.

**Gaps to close:**
- Gate does not check that the new `update_log` date equals the new `updated_at`, nor that *content actually
  changed*: adding only an `update_log` row + bumping `updated_at` with identical public text would pass. Add
  checks: (a) last `update_log.date === updated_at`; (b) on a date bump, public content (`title`, `eyebrow`,
  `answer_first`, `sections`, `faq`, `matome`; excluding `update_log`/`updated_at`) must differ from base, else
  hold; (c) older `update_log` entries must be unchanged (append-only), else hold.
- `agents/rules.md` gets the owner decision (single place); `agents/editor.md` step 5 points to it and mentions
  "сроки, условия", `datePublished` untouched and "repeat run with no edits does not change the date".

**Acceptance:** typo/link-reorder/no-op editor run → `updated_at`, `update_log`, `dateModified`, `datePublished`
unchanged; substantive edit → `updated_at` equals the new `update_log` date, `dateModified` follows,
`datePublished` stays the first date; gate holds date bumps with no content change or edited old log rows; tests
in `tools/agent-gate.test.mjs`.

### O2 — Source must confirm the exact thesis (writer + editor)

> «Автору и редактору (они уже должны так делать, но пусть перепроверяют): источник должен подтверждать именно
> тезис. Ставим прямую ссылку рядом с фактом или цифрой. Если в источнике есть только часть тезиса, оставляем
> подтверждённую часть. Например, в статье о спам-обновлении Google подтверждает обычное глобальное обновление,
> но не отдельную меру против ИИ и не гарантию, что сайт не пострадает.»

**Requirement:** every claim/figure links directly to the page that proves it (same sentence). If the source
covers only part of a claim, keep only the confirmed part; otherwise mark as a hypothesis with how to verify, or
drop the claim/topic. Owner's example: the Google spam-update article — the source confirms a regular global
update, not a separate measure against AI, and gives no guarantee a site won't suffer.

**How it works today:** `agents/rules.md` § «Источник подтверждает именно вывод» (2026-12-08) already states the
rule and examples; writer/editor prompts include `rules.md`. `tools/verify-numbers.mjs` checks figures only;
`check-topics` checks excluded topics; `check-travelpayouts` checks Travelpayouts claims.

**Gap:** the new article `google-spam-update-dec2026` (published 2026-12-23) appears to contain exactly the
overclaims the owner warns about (e.g. "AI生成スパムと大量発行サイトを対象とした…"), and the automated checks only
verify numbers, not unquantified claims.

**Planned:**
1. Add the owner's example to the existing `rules.md` rule (no duplicate rule).
2. Add a **claim checker**: `tools/check-claims.mjs` + `tools/lib/check-claims.mjs` — for changed public sentences
   that link a source page, fetch the linked page (reuse `verify-numbers` fetching/prompt conventions), ask the
   verifier model whether each non-quantitative claim is supported by that page; findings hold the PR. Skip
   numbers (already covered), cap pages/statements, same fail semantics as `verify-numbers`. Include the
   spam-update overclaim as a prompt example and a unit fixture.
3. Editorial audit of `google-spam-update-dec2026`: rework the overclaimed sentences to what the sources
   (`suzspam` / Google post) actually say (editor run or manual).
4. Note: this is semantic, so the validator cannot catch it; the LLM check is the enforcement path.

**Acceptance:** rules example present; claim checker flags the spam-update sentence and passes a properly hedged
version; existing spam article audited/fixed.

### O3 — Travelpayouts blog and help center in the source registry

> «Автору и редактору: добавить в реестр источников https://www.travelpayouts.com/blog (кейсы партнёров, полезные
> статьи, статьи, похожие на SEO) и справочный центр TP. Пометка 公式サイト記載 (EN: stated on the official website).»

**Facts checked:** `https://www.travelpayouts.com/blog` → 200 (`/jp/blog/` 301 → `/blog/`; specific articles live
under it). Help center: `https://support.travelpayouts.com/` → 302 `/hc` (Zendesk; our sandbox got 403 on
`/hc/ja` and `/hc/en-us` — confirm the working locale URL at implementation). There are currently **no**
Travelpayouts entries in `content/sources.json`.

**Planned:**
- Add two registry entries to `content/sources.json` (type `platform`, specific-page links required):
  - `tpblog` — Travelpayouts official blog (`https://www.travelpayouts.com/blog`), partner cases / useful /
    SEO-like articles;
  - `tphelp` — Travelpayouts Help Center (`https://support.travelpayouts.com/hc/...`, locale TBD).
  - `note` for both: "В тексте помечать 公式サイト記載 (EN: stated on the official website). Ссылаться на
    конкретную статью/страницу, не на главную; для цифр — первоисточник."
- `fetchDomains()` derives WebFetch permissions from `sources.json`, so `travelpayouts.com`,
  `www.travelpayouts.com`, `support.travelpayouts.com` become fetchable automatically; `validate.mjs` accepts
  links to these hosts and still warns on homepage links.
- **Interaction with Travelpayouts claims check** (`tools/check-travelpayouts.mjs`): any changed sentence
  mentioning Travelpayouts is checked against `agents/rules.md` § «О Travelpayouts (только это)» +
  `content/rules.json` notes; new official-source citations would be held. Options:
  1. Extend the static approved-facts list from TP blog/help (hard: unreviewed claims).
  2. Allow sentences that link an official TP page and only state what that page says to be verified against
     the page (O2 claim checker), while still enforcing forbidden numbers, competitors and no income promises.
  **Recommendation: 2**, documented in `rules.md`: facts cited from the official blog/Help Center are labelled
  公式サイト記載 / stated on the official website and verified against the linked page; generic Travelpayouts
  claims still go through the approved-facts list.
- `agents/rules.md`: add the owner line; `writer.md` / `editor.md` point to the registry and attribution.

**Acceptance:** entries exist; fetch works; a fixture article citing TP blog/help passes `validate` and the TP
check when attributed 公式サイト記載; an unsupported TP claim still holds.

### O4 — Travel-affiliate article quota (Jan 2027 → 2/week, from Feb 2027 → 1/week)

> «Автору: до конца января писать минимум 2 статьи в неделю именно про тревел-аффилиатку (более узкая тема –
> обращаем внимание на то, что статья должна быть полезна блогерам, которые ведут блоги именно про путешествия),
> не меняя частоту написания статей. Основную информацию можно брать из блога Travelpayouts и справочного центра
> (пункт 3 выше). С февраля сократить написание статей про тревел-аффилиатку до 1 в неделю.»

**Requirement:** until end of January (assumed **through 2027-01-31**) at least **2 articles per week** specifically
about travel affiliation (narrower topic, useful for bloggers who run blogs specifically about travel), without
changing the overall article frequency; main info from the TP blog and Help Center (O3). From February (assumed
**from 2027-02-01**) — **1 per week**.

**Design:**
- **Classification:** add `kind` to queue entries (`travel_affiliate` | `travel_general`; define
  `travel_affiliate` = travel-blog affiliate monetization: programs/verticals, niche/product choice, content that
  converts for travel blogs, Travelpayouts tools/partner cases; not general travel/SEO/news). Discover tags what
  it proposes; open queue rows need initial tagging; published articles map via queue `published_slug` (optionally
  mirror `kind` onto the article for history).
- **Policy config:** `content/policy.yaml`:
  ```yaml
  owner_quotas:
    travel_affiliate:
      until: 2027-01-31
      min_per_week: 2
      from: 2027-02-01
      min_per_week_after: 1
  ```
  Parse in `tools/lib/agent-gate.mjs → parsePolicy` (with date-boundary tests).
- **Week:** calendar week Mon–Sun in JST (matches writer slots); count articles published that week whose queue
  row is `kind: travel_affiliate` (first publication date; decide how `publish_at` delayed articles count — use
  the effective publication date). Add helpers (`affiliateQuotaForWeek`, `affiliatePublishedInWeek`) and tests.
- **Writer selection:** `tools/agent-run.mjs writerTopicsSection` computes remaining quota for the current week
  and, when short, marks the available topics and instructs the writer to pick a `travel_affiliate` topic.
  Gate (`postCheck`, writer) gets a hard check for the week's last writer slot (Friday): if the quota is still
  unmet and the new article is not `travel_affiliate` → hold. (Alt: soft-only with digest warning — decide.)
- **Discovery:** `agents/discover.md` must propose `travel_affiliate` topics (from TP blog/Help Center, O3) while
  the quota is active so the writer always has candidates; plan/discover rescue considers quota shortage.
- **Frequency unchanged:** writer slots (5 workdays) and `max_new_articles_per_week` stay as-is; the quota is
  inside those slots.
- **Timeline switch** is date-driven; no manual toggle.

**Acceptance:** Jan 2027 weeks (Mon–Sun) with 5 slots have ≥2 `travel_affiliate` articles; from Feb 2027 ≥1;
overall count unchanged; tests around 2027-01-31 / 2027-02-01; digest shows quota progress; initial queue tagging
reviewed.

## 3. Engineering workstreams (rest of the autonomy backlog)

### W1. Per-article JSON split (see `docs/plan-2026-12-21.md`)
`content/articles/<slug>.json` + shared loader in `tools/lib/articles.mjs` + Astro glob; gate diffs directories;
validator checks filename === slug; remove append helper. Root cause of most stalls/corruption; writer writes one
small file. Highest structural leverage; plan ~half a day (already detailed in the 12-21 plan).

### W2. Writer reliability: repair pass + rescue slot + draft-only flow
- **Bounded auto-repair** after the agent run, for schema-only rejects: deterministic normalizer for known drift
  (`heading/blocks` → `h/b`; `{kind,ja,en}` blocks; `point [ja,en]` with `**label**: body` → `[[label,label],[body,body]]`;
  string `update_log.public`/`internal_note`; `level: "中級"` → 1; missing `read_minutes`/`keyword`/`eyebrow`) or
  one cheap model pass with validator errors + draft. Never touches numbers; max 1 attempt; logged to
  `agent-out/repair.md`; still failing → human.
- **Draft-only writer:** model writes `agent-out/draft-article.json` (+ facts/queue patches); code appends to
  `articles.json` (existing fallback becomes the primary path). Template via `tools/new-draft.mjs`.
- **Same-day rescue slot:** `tools/lib/agent-plan.mjs` adds a second writer slot when no article was published
  today (JST) and a writable topic exists (reuse existing rescue pattern); respects weekly cap.
- **Model/prompt tuning:** test cheaper repair model / stronger writer model, include a fixture article in the
  prompt, measure success rate and cost.

### W3. Checks & CI
- Single content-check script shared by agent gate, PR validate and deploy (`validate` + `astro check` + build:
  no drift between gate and deploy).
- Claim checker from O2; editor date checks from O1.
- Deploy smoke check: after deploy verify the latest article URL and sitemap return 200; "site stale" in digest.

### W4. Queue, discovery, ops
- O3/O4 kinds and quota; `discover` proposals for travel-affiliate topics; duplicate check (done 12-22).
- Auto-close stale `[needs human]` bot PRs that conflict with main and are superseded (PR #61 pattern).
- Deploy retry is in; Hostinger edge/caching open (devops).

### W5. Visibility
- Digest (in place) to show: quota progress, writer missed days, open needs-human PRs, stale site, OpenRouter
  usage. Decide if GitHub issue comments are enough or email/Slack is needed.
- Optional `/dev/reports` health view.

### W6. Longer term
- Schema-first structured output: model emits constrained draft (JSON schema/tool call); code builds blocks,
  facts, queue, backlinks. Model never edits `articles.json`.
- Stage 2 Laravel admin/orchestrator (`docs/spec.md`), git remains source of truth.
- Health dashboard.

## 4. Milestones

- **M1 — owner inputs & safety:** O1 (date checks + rules/editor prompt), O2 (rules example + claim checker +
  spam article audit), O3 (TP sources + TP-check approach), O4 (kind + quota config + selection/gate + digest);
  bounded repair pass; same-day rescue slot; deploy smoke check; auto-close stale PRs.
- **M2 — structure:** per-article JSON split, `new-draft` template, draft-only writer, shared check script.
- **M3 — hardening:** structured output, dashboard/notifications, stage 2.

## 5. Open questions / decisions needed

1. Help Center canonical URL/locale and access (sandbox got 403 on `/hc/ja` and `/hc/en-us`).
2. Travelpayouts claims check: accept option 2 (official-page citations verified against the page, 公式サイト記載)
   or extend static approved facts? Who maintains approved facts as the TP blog changes?
3. Definition and initial tagging of `travel_affiliate` topics; do existing published articles count for the
   quota, or does it start from the first enforced week?
4. Quota enforcement: soft (selection + digest) vs hard Friday gate hold; how delayed `publish_at` articles count.
5. Repair model/budget limits; acceptable extra cost per writer run.
6. Merge this spec/backlog branch into main after planning (docs only) or keep it separate until M1 is ready?

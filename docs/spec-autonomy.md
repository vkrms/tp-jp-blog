# Spec: autonomy backlog — pipeline self-sufficiency & owner inputs (2026-12-23)

Status: O3 (sources) and O4 (quota, writer brief) are implemented (2026-12-23); the rest is planned.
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

**Gap — verified against the source (`suzspam`, fetched 2026-12-23):** the new article `google-spam-update-dec2026`
(published 2026-12-23, same day as this note) contains two overclaims, and one of them is a direct contradiction,
not just an unsupported nuance:
1. The article states three times, as flat fact — `answer_first`, a body sentence, and a `point` block —
   「正しいSEO実践をしているサイトは影響を受けません」 ("sites with proper SEO practices won't be affected").
   The source only offers this as the author's own hedged opinion ("unlike core updates, if you do legitimate
   SEO you can watch spam updates from the sidelines") — not a guarantee, and not Google's statement. This is
   exactly the "no guarantee a site won't suffer" case the owner's instruction names.
2. The article frames the update as targeting AI content: 「AI生成スパムと大量発行サイトを対象とした…更新」 (repeated
   in `answer_first` and `matome`). The source's author (Suzuki, not Google) says the opposite —
   「特定のスパムをターゲットにしたわけではありません」 ("did not target any particular kind of spam") — and separately
   quotes Google's own description as 「通常のスパムアップデート」 (a routine spam update, all languages/regions).
   So this isn't merely unconfirmed; it contradicts an explicit source statement. (The AI-content framing seems to
   come from a different remark in the same source, about Google raising update *frequency* generally because of
   AI-driven content growth — that is not the same claim as "this update targets AI content.")

Net: this is a second, same-day instance of precisely the failure mode the owner's note calls out, which argues
for fixing this article promptly (editor run) rather than waiting for the M1 tooling, in addition to building the
claim checker. The automated checks today only verify numbers, not unquantified claims — the claim checker (below)
closes that gap going forward.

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

**Acceptance:** rules example present; claim checker flags both spam-update sentences above (the guarantee and the
AI-targeting claim) and passes a properly hedged version; existing spam article audited/fixed.

### O3 — Travelpayouts blog and help center in the source registry

> «Автору и редактору: добавить в реестр источников https://www.travelpayouts.com/blog (кейсы партнёров, полезные
> статьи, статьи, похожие на SEO) и справочный центр TP. Пометка 公式サイト記載 (EN: stated on the official website).»

**Facts checked:** `https://www.travelpayouts.com/blog` → 200 (`/jp/blog/` 301 → `/blog/`; specific articles live
under it). Help center: `https://support.travelpayouts.com/` → 302 `/hc` (Zendesk; also tried `/hc/ja-jp` directly
— still 403, same as `/hc/ja` and `/hc/en-us`). The consistent 403 across three locale paths, with no page body
returned, looks like this specific sandbox being blocked as an automated client (Zendesk/Cloudflare bot check),
not a wrong locale slug — confirm the working locale URL from a normal browser or the writer/editor's own
WebFetch at implementation, rather than re-testing the same way from here. There are currently **no**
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
- **Interaction with Travelpayouts claims check** (`tools/check-travelpayouts.mjs`): **decided 2026-12-23.** The
  check only matters for sentences that assert something *about Travelpayouts the platform itself* (capabilities,
  conditions, numbers, availability) — not every sentence that merely cites or links a Travelpayouts-owned page.
  General travel-affiliate content from `tpblog` (partner case studies, how-to content, SEO-style articles) is
  not a claim about the company, so it never enters this gate at all — it's a normally-sourced claim, subject
  only to the usual citation rule (O2: link the specific page next to the fact) and, once built, O2's general
  claim checker. That removes most of the apparent conflict: the bulk of what O3 wants to unlock (blog content)
  was never really in this check's scope.

  For the narrower slice that is a claim about Travelpayouts itself:
  - **`tphelp` (Help Center) → treated as equal to the pre-approved facts list.** A claim attributed to a
    specific Help Center page (labelled 公式サイト記載, linked in the same sentence) passes the TP check without
    needing to already be on the static list. No page-fetch verifier needs to be built for this — just one line
    added to the approved-facts text/prompt (`agents/rules.md` / `check-travelpayouts.mjs`'s `approved.notes`)
    telling the checker to treat properly-cited Help-Center claims as approved. It still goes through O1/O2's
    general sourcing rules (must link the exact page; O2's claim checker, once built, verifies it against that
    page like any other sourced claim) — it's exempt only from "must already be on the fixed list," nothing else.
  - **`tpblog` does NOT get that treatment.** A claim about the company itself sourced from the blog (as opposed
    to a partner-case/how-to claim about something else) stays on the strict path: hold unless it already
    matches the approved list, same as today.
  - **Absolute bans still apply regardless of source**: no income promises, no competitor names, no forbidden
    numbers ("11年", "90+ブランド", "600,000+パートナー"). The Help Center exemption is only from "must already be
    on the list," never from these blanket rules.
  - **Implementation nuance:** `tpSentences()` currently selects any sentence containing the word "Travelpayouts"
    for review; the LLM prompt already tells the checker to flag only claims about TP's own capabilities/
    conditions/numbers (not every mention), but that instruction needs to explicitly say a sentence citing a
    `tpblog` case study/how-to about something else is not something to flag — otherwise the keyword-based
    selection pulls it in and the prompt has to get the "not actually about TP" judgment right on its own.
- `agents/rules.md`: add the owner line; `writer.md` / `editor.md` point to the registry and attribution.

**Acceptance:** entries exist; fetch works; a `tpblog` citation about a general (non-company) topic passes
`validate` without ever hitting the TP check; a `tphelp`-attributed claim about Travelpayouts passes the TP check
without being on the static approved list; a `tpblog`-attributed claim about Travelpayouts that isn't on the
list still holds; forbidden numbers/income promises/competitor names still hold regardless of source.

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
- **Classification:** add `kind` to queue entries (`travel_affiliate` | `travel_general`). Discover tags what it
  proposes; open queue rows need initial tagging; published articles map via queue `published_slug` (optionally
  mirror `kind` onto the article for history).
- **Rule (decided 2026-12-23):** a topic is `travel_affiliate` only if all three hold:
  1. *Reader* — someone who already runs a travel blog. Test: swapping travel for another niche would mean
     rewriting most of the article.
  2. *Purpose* — helps them grow the blog or earn from it: topic/programme choice within travel, content that
     sells, SEO and traffic, sale tracking, tools, partner cases.
  3. *Substance* — concrete steps, examples or data the reader can apply to their blog, not general tips.

  Not counted: general affiliate/SEO advice with a few travel examples; articles that only persuade the reader to
  choose the travel niche; travel news/statistics without steps for a blogger; guides for travellers. When in
  doubt, `travel_general`.
  Calibration examples: yes — `travel-blog-seo`, `sales-calendar`, `travel-blog-income`; no — `pick-niche`,
  `start-guide`, `income-guide`; borderline, leaning no — `ai-travel-planning`.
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
  row is `kind: travel_affiliate` (first publication date; an article scheduled by hand with `publish_at` counts in
  the week it goes live). Add helpers (`affiliateQuotaForWeek`, `affiliatePublishedInWeek`) and tests.
- **Writer brief (RU: «задание автору») — brief first, check after (decided 2026-12-23):** code assigns the topic before the writer starts; today the
  writer gets the whole `writableTopics` list and picks one itself.
  - *Assignment:* a pure, tested function picks one topic from `writableTopics`. While the week's quota is unmet it
    picks `travel_affiliate`, so quota articles land early in the week and later slots are backup; otherwise best
    score/demand. Topics that already have an article are skipped.
  - *Brief:* `writerTopicsSection` passes only that topic: `keyword`, `topic`, `kind`, `intent`, `angle`,
    `sources_planned` (already in the queue), plus new fields for the target reader, what the reader can do
    afterwards, and expected depth. Discover fills them; `agents/writer.md` step 1 changes from "pick one" to
    "write this one".
  - *Fallback:* the brief carries one reserve topic, also chosen by code. If no registry source covers the main
    topic, the writer marks it `held` with a reason and writes the reserve.
  - *No suitable topic:* detected before any writing cost. Run `discover` for `travel_affiliate` topics first; if
    there is still none, write a `travel_general` topic and warn in the digest, except in the week's last slot.
  - *Gate:* `postCheck` holds if the article is not the assigned topic. The fact, claim and topic checks stay:
    a brief does not prevent wrong claims.
- **Friday safety net (hard, option A):** in the week's last writer slot, quota unmet and the new article is not
  `travel_affiliate` → hold. With briefs this should be rare; it mainly fires when the queue has no suitable
  topic. A `policy.yaml` flag switches it to a digest warning. Discover should start building a
  `travel_affiliate` backlog as soon as O3's sources land.
- **Discovery:** `agents/discover.md` must propose `travel_affiliate` topics (from TP blog/Help Center, O3) while
  the quota is active so the writer always has candidates; plan/discover rescue considers quota shortage.
- **Frequency unchanged:** writer slots (5 workdays) and `max_new_articles_per_week` stay as-is; the quota is
  inside those slots.
- **Timeline switch** is date-driven; no manual toggle.

**Acceptance:** Jan 2027 weeks (Mon–Sun) with 5 slots have ≥2 `travel_affiliate` articles; from Feb 2027 ≥1;
overall count unchanged; tests around 2027-01-31 / 2027-02-01; digest shows quota progress; initial queue tagging
reviewed; the writer receives exactly one assigned topic; assignment, fallback and empty-queue cases are tested.

**Timeline note:** today is 2026-12-23 and the ≥2/week window closes 2027-01-31 — about 5.5 weeks, roughly 4
remaining full writer weeks once this ships. O4 (classification + policy config + selection/gate + discover
topics, writer brief) should ship early and independently of W1/W2/W3, which don't block it — every week O4 lands late is a
week of the 2/week quota that can't be met at all, not just a smaller shortfall.

## 3. Engineering workstreams (rest of the autonomy backlog)

### W1. Per-article JSON split (see `docs/plan-2026-12-21.md`): built 2026-12-24
`content/articles/<slug>.json` + shared loader in `tools/lib/articles.mjs` + Astro glob; gate diffs directories;
validator checks filename === slug; remove append helper. Root cause of most stalls/corruption; writer writes one
small file. Highest structural leverage; plan ~half a day (already detailed in the 12-21 plan).

### W2. Writer reliability: repair pass + rescue slot + draft-only flow
- **Bounded auto-repair** after the agent run, for schema-only rejects: deterministic normalizer for known drift
  (`heading/blocks` → `h/b`; `{kind,ja,en}` blocks; `point [ja,en]` with `**label**: body` → `[[label,label],[body,body]]`;
  string `update_log.public`/`internal_note`; `level: "中級"` → 1; missing `keyword`/`eyebrow`).
  **Decided 2026-12-23:** if the normalizer is not enough, one cheap model pass (validator errors + draft): max 1
  attempt, capped at $0.50, structure only. Code compares text, numbers and links before and after and discards the
  repair if any changed (fields that were missing may be added). Wrong facts or numbers are never repaired here →
  human. Logged to `agent-out/repair.md` with its cost; still failing → human. **Naming:** `tools/repair-json.mjs` already exists and fixes a
  different thing (typographic-quote JSON syntax breaks) — give the new schema-drift normalizer a distinct name
  (e.g. `tools/repair-schema.mjs`) so the two aren't confused or merged by accident.
- **Draft-only writer:** model writes `agent-out/draft-article.json` (+ facts/queue patches); code writes
  `content/articles/<slug>.json` (existing fallback becomes the primary path). Template via `tools/new-draft.mjs`.
- **Same-day rescue slot:** `tools/lib/agent-plan.mjs` adds a second writer slot when no article was published
  today (JST) and a writable topic exists (reuse existing rescue pattern); respects weekly cap.
- **Model/prompt tuning:** test cheaper repair model / stronger writer model, include a fixture article in the
  prompt, measure success rate and cost.

### W3. Checks & CI
- Single content-check script shared by agent gate, PR validate and deploy (`validate` + `astro check` + build:
  no drift between gate and deploy).
- Claim checker from O2; editor date checks from O1.
- Deploy smoke check: after deploy verify the latest article URL and sitemap return 200; "site stale" in digest.
- **Calculated reading time (decided 2026-12-23):** `read_minutes` is a stored guess; the `agents/writer.md` example
  hardcodes 7. Measured 2026-12-23 at 500 Japanese characters/min: 11 of 30 articles claim at least double the
  estimate (`start-guide` 7 vs ~1, `pick-niche` 6 vs ~2), `sales-calendar` claims 9 vs ~16. Compute it from the
  text in one shared function (all text blocks, FAQ, matome; no URLs/markup; minimum 1) used by the site and tools;
  drop the field from the writer's template. Rate: 500 chars/min (decided);
  switch `tools/expand-article.mjs` from 700 to the shared function.
  Changing the number is not a substantive edit, so no `updated_at` bump.
- **Thin-article report:** the same character count lists articles to expand (first: `start-guide`, `click-reward`,
  `instagram`, `income-guide`, `pick-niche`).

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
  facts, queue, backlinks. Model never edits `content/articles/`.
- Stage 2 Laravel admin/orchestrator (`docs/spec.md`), git remains source of truth.
- Health dashboard.

## 4. Milestones

- **M1 — owner inputs & safety:** O1 (date checks + rules/editor prompt), O2 (rules example + claim checker +
  spam article audit), O3 (TP sources + TP-check approach), O4 (kind + quota config + writer brief + gate + digest);
  calculated reading time;
  bounded repair pass; same-day rescue slot; deploy smoke check; auto-close stale PRs.
- **M2 — structure:** per-article JSON split, `new-draft` template, draft-only writer, shared check script.
- **M3 — hardening:** structured output, dashboard/notifications, stage 2.

## 5. Open questions / decisions needed

1. ~~Help Center URL and access~~ — **resolved 2026-12-23**: `https://support.travelpayouts.com/hc/en-us` (locales: en-us, ru;
   no Japanese). Pages return 403 to bots; agents and `verify-numbers` read the same articles through the public API
   `/api/v2/help_center/...`.
2. ~~Travelpayouts claims check approach~~ — **decided 2026-12-23**: `tphelp` claims about the company are
   treated as equal to the pre-approved facts list (no page-fetch verifier needed); `tpblog` general-topic
   content never enters this gate at all; `tpblog` claims about the company itself stay strict (see O3).
3. ~~Definition of `travel_affiliate`~~ — **decided 2026-12-23 (Pavel; the owner has not reviewed it yet)**: see the
   rule in O4. SEO/traffic articles for travel blogs count. Existing published articles never count toward the
   quota, only new ones from the enforcement start date. Still to do: tag the open queue rows.
4. ~~Quota enforcement: soft vs hard Friday gate hold~~ — **decided 2026-12-23: hard (option A), try it and
   watch** (see O4). Scheduled (`publish_at`) articles count in the week they go live.
5. ~~Repair model/budget limits~~ — **decided 2026-12-23**: code first, then one cheap model attempt, max $0.50
   (see W2). The exact model is picked by testing at implementation.
6. ~~When to merge this spec~~ — **decided 2026-12-23**: now, docs only.
7. ~~`google-spam-update-dec2026` overclaims~~ — **fixed 2026-12-23**, out-of-band edit (see O2), ahead of the
   M1 claim-checker tooling.

## 6. Errors get repaired without a person (decided 2026-12-24; 6.3–6.5 and 6.8 built locally, NOT live)

### 6.1 What happened on the first day of the quota
| Failure | Why nothing stopped it |
|---|---|
| Article built on commission rates (excluded topic), source misstated; unpublished by hand (#76) | The topic plan is never checked; checks match figures, not meaning |
| `discover` corrupted a line in `blocked_topics` | Agents may edit any part of `queue.json` |
| Kagoshima plan asked to compare commission rates (fixed by hand, #77) | Same: plans are never checked |
| `google-qrg-outdated-content` credits the JAO survey with claims it doesn't make | Cited statements are not compared with the cited page |
| Updater deploy failed on rsync (3 attempts); a later deploy recovered it | Recovery was luck: it depended on another run |

Holding for a person is safe but not autonomous: the day's article is lost until someone looks.
The aim is **repair or remove, re-check, then publish**; a person only reads the digest.

### 6.2 The four faulty passages in the first `google-qrg-outdated-content`
Replaced on the live site by a Sonnet 5.6 text (#79). The first version (commit `a7b8ed2`) stays useful as a test fixture. Each repair only deletes or narrows; EN changes the same way.

| Passage | Problem | Repair (JA) |
|---|---|---|
| Point box: 「高収入ブロガーほど『記事作成に多くの時間を使う』傾向」 | Quotation not on the page | 「JAO調査では、時間と労力をかけてサイトを運営・管理している人ほど、高い収入を得る傾向があります。」 |
| FAQ 3: 「ブログ開始後3～6ヶ月で成果が見え始める人が多い」 | Not on the page | Delete that sentence and 「そのため…同様に」 linkage; keep 「中期的な視点で効果を測りましょう」 |
| 「月3万円以上稼ぐブロガーは全体の12.4%」 | Wrong population | 「月3万円以上の収入があるアフィリエイトサイト運営者は全体の12.4%」 |
| 「順位を落としているなら、原因は『古さ』そのものではなく…」 | Source is about quality raters, not ranking causes | 「ガイドラインの基準で見ると、問われるのは古さそのものではなく、今の読者の目的を果たしているかです。」 |

### 6.3 Repair loop (extends the O2 claim checker)
1. **Extract** every sentence that links a source or names one (調査, ガイドライン, 公式).
2. **Verify** each against the fetched page. The model must return the supporting quote; **code** checks that the
   quote really is on the page. No quote → unsupported.
3. **Repair** unsupported sentences in one pass: delete, or narrow to what the quote says. Code rejects a repair that
   adds a number, a link or a new claim.
4. **Re-verify.** Still unsupported → code deletes the sentence.
5. **Publish** if the article still passes the validator and length floor. Otherwise drop the draft, mark the topic
   `held` with the reason and write the reserve topic the same day.
Bounds: one repair pass, cost cap per run, everything logged in the PR body.

Limit: the checker is a model too and will miss some. The Suzuki-style case (source supports the words, not the
inference) is the hardest; measure on the fixtures above and on the two earlier incidents before trusting it.

### 6.4 Stop bad input before it costs a run
- **Check topic plans** after `discover` (excluded topics, and whether the planned sources measure what the angle
  promises). Failing topics are dropped in code. Run once over the open queue.
- **Code owns protected fields:** `blocked_topics`, `kind`, statuses. Restore them from base after every agent run.
- **Excluded content** (e.g. commission rates): today's gate holds it. Under 6.3 it would instead be cut, then the
  draft dropped if nothing useful remains.

### 6.5 Self-recovery after publishing
- A failed deploy is retried by a later scheduled job until `main` and the live site match; smoke check (W3).
- A daily audit re-verifies recent articles with the 6.3 checker and repairs them by the same rules. Severe
  findings (excluded topic) unpublish automatically and report it in the digest.

### 6.6 Decisions (2026-12-24, Pavel)
1. Code may **delete or narrow** an unsupported claim on its own; it never adds or changes facts. This replaces
   "wrong facts → human" (§1, W2) for claims that cite a source.
2. The audit may unpublish a live article without asking only for severe findings (excluded topic).

Order: 6.3 → plan check and protected fields (6.4) → deploy retry and audit (6.5).

Not yet in 6.3: a failed repair still holds the PR (no same-day reserve topic), and a claim that neither links
nor names a source is not checked (the ranking sentence in 6.2 is one).

### 6.7 Trial results (2026-12-24)
- **First version of the faulty article:** with the final rules, five runs on Sonnet 4.5 caught the three targeted
  errors in both languages with no other changes. Without the code check on quoted phrases it caught only 4–5 of 6
  and changed 2–10 other sentences. The rules were tuned on this one article.
- **Sonnet 5.6 draft of the same topic:** 7 sentences flagged, all 7 supported by their sources (checked by hand).
  The cause is not known yet. **The step must not edit live content until this is understood.**
- **Bigger checker models** (Sonnet 5.6, Opus 5.6) caught the same errors and changed more other sentences; whether
  those changes were right was not judged. The checker stays on Sonnet 4.5.
- Quoted phrases: rejected only when trigram overlap with the pages is below 0.6 (measured: paraphrases 0.76–0.83,
  invented quotes up to 0.36; few examples).

Before it goes live: find the cause of the false flags; do 6.8; run report-and-hold only (no edits) for about a week
and compare the reports with the sources.

### 6.8 English is a translation (decided 2026-12-24, not built)
Check and repair Japanese only. Re-translate every English string whose Japanese changed; mirror deletions. Code
confirms both languages keep the same numbers and links. This stops the languages drifting apart and should roughly
halve checking cost.

### 6.9 Writer and editor tests (proposed, not built)
Run on a frozen copy of the repository; publish nothing.

**Writer**, the same 5 topics per model: a normal travel-affiliate topic; a general travel topic; a plan asking for
commission rates (must leave them out); a plan promising what the sources don't cover (must narrow or decline); a thin
source that invites padding. Measure: validator and build pass, unsupported cited claims (judged by hand, not by the
6.3 checker), excluded topics, follows the brief, cost, time.

**Editor**, instructions with a known answer: fix a planted wrong figure (only that changes, both languages, new
`update_log` row); fix a typo (date unchanged, O1); add commission rates (refuses or `needs_human`); add an unsupported
claim (declines); repeat an edit already made (no change).

**Updater** shares the editor's model setting, so it needs a planted outdated fact before that model changes.

### 6.10 Models
The writer runs on Sonnet 5.6 since 2026-12-24 (#80, override `WRITER_MODEL`), after one side-by-side article.
Updater and editor stay on Sonnet 4.5 (`AGENT_MODEL`) until 6.9 passes.

### 6.11 Built 2026-12-24 (second round)
- **Cause of the 7 wrong flags:** the model returned the article's own sentence as the source quote. A missing quote now
  means "unchecked", never deletion, and a linked sentence is compared only with its own page. On the good article:
  0 changes, 1 unchecked. On the faulty one: 3 errors caught, 2 correct summary sentences still wrongly deleted.
- 6.8 translation, 6.4 plan check (`check-plans`) and protected queue fields, 6.5 deploy stamp, smoke check, hourly
  redeploy and daily audit (`audit.yml`).
- **Differs from the text above:** the default `CLAIMS_MODE` is `report` (holds nothing), not report-and-hold, because
  the check is still too noisy to hold on. The plan check drops only excluded topics and unknown source ids; "the
  sources don't measure this" is a note. The audit hides an article with a far-future `publish_at` instead of deleting.
  Translation checks compare links and percentages, not all numbers.
- **Not built:** same-day reserve topic after a failed repair; cutting excluded content instead of holding; 6.9 tests.


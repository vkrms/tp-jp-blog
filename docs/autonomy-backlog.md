# Autonomy backlog — done and intended

Planning spec for the remaining work (including the new owner inputs of 2026-12-23): `docs/spec-autonomy.md`.

Decision 2026-12-22: the pipeline is not autonomous enough — in the previous ~7 workdays the writer needed
manual rescue on 12-16 (stall → backfill), 12-17 (absolute-path permission → missed), 12-21 (wrong schema →
deploy broke → repair) and 12-22 (`point` blocks + a number error → gate reject → salvage). Only 12-18 went
through cleanly. We fixed the cheap high-leverage part ("now") and recorded the rest below as intention.

## Done 2026-12-22 (the "now" fixes)

1. **Pre-merge build check** — `.github/workflows/agent.yml`: when the gate decision is `merge`, the job now runs
   `npm ci`, `astro check` and `npm run build:prod` before merging/deploying (the same steps deploy runs).
   Previously a validate-green change could still break the production build (2026-12-21) and only fail after merge.
2. **Visibility** —
   - Writer with no changes (`gate: empty`) now fails the job with `::error::` instead of passing green
     (missed days on 12-16/12-17 looked successful). Other tasks may still legitimately have nothing to do.
   - Daily digest: `tools/digest.mjs` + `.github/workflows/digest.yml` (00:30 JST) — last 24h of runs, failures
     with job names, articles published, queue state, open PRs. Appends to the job summary and comments on the
     single **"Pipeline digest"** issue (created on first run).
3. **Prompt guardrails** — `agents/runtime.md`: explicitly forbids ad-hoc shell (`jq`, `sed`, `head`, `tail`,
   `mv`, `rm`, `echo`, `node -e`), reminds that only Edit/Write + the three allowed `node tools/...` commands are
   permitted; `needs_human` is **not** for the agent's own schema/format mistakes; repeated the `point`/`warn`/`diff`
   shape (`agents/writer.md` → «Схема статьи» now has a `point` example too; validator message names the shape).
4. **Deploy resilience** — `tools/deploy.sh`: `ConnectTimeout=20`, rsync retried 3 times with 20 s backoff
   (Hostinger SSH timed out at connect on 12-16, 12-19, 12-20 and killed whole deploys).
5. **Queue hygiene** —
   - `openTopics` no longer counts the `(next)` placeholder, so `discover_backlog_cap` really means 7 real topics.
   - `check-topic-overlap` now also compares new proposals with **already queued** open topics
     (`queued:<keyword>`), so cross-run duplicates like the two Korea-10M topics are caught; `prune-topics`
     drops only the new proposal (`newKeywords` in `agent-out/overlap.json`).

Earlier the same day: article-shape validation (`tools/lib/article-schema.mjs`), date-range comparison in
`verify-numbers`, `add-article` absolute-path permission and workflow draft fallback, schema skeleton in the
writer prompt.

## Intention — not done yet

### Next (small, high leverage)
- **Per-article JSON split** — `content/articles/<slug>.json` + loader (`docs/plan-2026-12-21.md`). Root cause of
  most stalls/corruption; writer writes one small file, no 10k-line JSON edits. Pair with a template
  (`tools/new-draft.mjs`) and a validate-draft step the agent can call.
- **Bounded auto-repair pass** for schema-only gate rejects: after the run, if validation fails on structure,
  do one repair pass (same/cheap model with validator errors + draft, or deterministic normalizer for known drift
  like `heading/blocks`, `kind`, `point [ja,en]` → `[[label,label],[body,body]]`). Never touch numbers; fall back
  to human only if still broken.
- **Same-day rescue writer slot**: if no article was published by ~17:00 JST, run the writer once more (the plan
  already has a discover rescue; extend it to writer). A reject currently costs the whole day.
- **Auto-close stale bot PRs**: nightly job closes/annotates `[needs human]` PRs that conflict with `main` and are
  superseded by later updater runs (PR #61 pattern).
- **Deploy smoke checks**: after deploy, verify the latest article URL and sitemap are live (not just homepage 200);
  include “site stale” in the digest.
- **Notification channel**: decide whether issue comments are enough or email/Slack is wanted for failures.

### Longer (architecture)
- **Schema-first generation**: model emits a constrained draft (JSON schema / tool call); code assembles blocks,
  facts, queue and backlinks and validates before anything touches `content/articles/`. Removes prompt-obedience risk.
- **Model never edits `content/articles/`**: only `draft-article.json` + facts/queue patches; code merges.
- **Shared content-check script** used by agent gate, PR validate and deploy (no drift between gate and deploy).
- **Health dashboard**: extend `/dev/reports` or use the digest for run outcomes, failures, cost and queue health.
- **Stage 2 (Laravel orchestrator/DB)** for admin UX, keeping git as source of truth for the static build.
- **Model/prompt tuning**: try cheaper/stronger models, smaller prompts, include a real fixture article as example.

Expectation: “autonomous” here does not mean zero human attention — with the above we aim for 5/5 writer days
without rescue, with a human only pulled in for fact/policy doubts and the weekly digest review.

## Intended: older breakages found during the article split (2026-12-24)

Not caused by the split (#83). Fix both in one separate branch; not urgent, neither affects the live site or the agents.

- **`tools/expand-article.mjs` does not start** (`SyntaxError`, line 176): unescaped backticks around `to` in the
  `timeline-gantt` part of the prompt end the template string early. Escape them.
- **Six Laravel tests fail** (`cd laravel && php artisan test`):
  - `ContentImportTest::test_seeds_settings_from_policy` expects 2 new articles a week; `policy.yaml` says 6.
  - `ExportApiTest::test_articles_match_the_stage1_files_minus_private_fields`: the export returns `icon: null` for
    articles without `icon`, and does not return `published_at` for articles that have it. Decide whether the export
    or the test is wrong.
  - Cause not looked into yet: `ArticlePublisherTest::test_save_version_creates_next_version_and_triggers_one_rebuild`,
    `ArticleValidatorTest::test_imported_content_is_clean_like_validate_mjs`, `::test_linking_a_source_clears_its_warning`,
    `::test_enforced_source_links_become_errors`.

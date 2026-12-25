# Launch plan: agentic writing and editing (target 2026-11-26)

Filament/Laravel is parked for the launch. It stays in the repo, untouched; `content:import` already reads the
files the agents will be editing, so stage 2 can pick up from the launch state later.

## Launch architecture ("stage 1.5")

Content stays in the repo (`content/*.json|yaml`), the site is built from files (as today). Agents run in GitHub
Actions and change content through pull requests; deterministic code decides what gets merged and deployed.

```
cron / manual run ─► GitHub Actions job
   1. pre-check (code): policy.paused? weekly limit reached? → stop
   2. agent run (Claude Code headless, prompts from agents/*.md, tools restricted, see below)
   3. gate (code, tools/agent-gate.mjs): allowed files only, validator green, limits, no slug changes,
      no date freshening, needs_human flag → decide merge / leave PR open
   4. PR with the agent's report as description (her "report in PR" model)
   5. merge if gate passed and publish_mode = auto
push to main ─► deploy.yml: npm ci → npm run check → build:prod → rsync to Hostinger
```

Why this and not the spec's Laravel orchestrator: the content owner's prompts (`agents/*.md`, `seo-ja.md`,
`topic-discovery.md`) are written for exactly this runtime (an agent with file, search and fetch tools in the repo),
the workflow templates exist, and nothing new has to be hosted. The spec's core rule — publishing is decided by code,
not by the model — is kept by the gate.

## Agent features at launch

| Feature | Trigger | What it does |
|---|---|---|
| **Writer** | daily random-hour slot (see schedule) + manual | Topic from `queue.json` (or topic discovery), one new article JA+EN per run, facts to `facts.yaml`, source links inline |
| **Updater** | daily random-hour slot (see schedule) + manual | Facts due for refresh, source links (first run: adds the 24 missing links to the 12 articles), expired sales → 終了 |
| **Editor** | manual only (`workflow_dispatch` with `slug` + free-text `instruction`) | Agentic edit of one article on request: "shorten the title", "add a FAQ about X", "update with source Y" |

The editor is the "agentic editing" feature without a UI: run from the GitHub Actions tab (or `gh workflow run`).

## Guardrails (code, not prompts)

- **Tool permissions** (Claude Code `--allowedTools`): `Read`, `Edit`, `Write` (content/ only, checked again by the gate),
  `WebSearch`, `WebFetch` **limited to registry domains** (`WebFetch(domain:…)` generated from `sources.json`),
  `Bash(node tools/validate.mjs)`. No other shell, no git, no network beyond that.
- **Gate** (`tools/agent-gate.mjs`, runs after the agent, before any commit):
  - only `content/articles.json`, `content/facts.yaml`, `content/sources.json`, `content/queue.json` changed;
  - `node tools/validate.mjs` exits 0;
  - new articles in the last 7 days ≤ `limits.max_new_articles_per_week`; changed articles ≤ `max_changed_articles_per_run`;
  - no slug renamed or article deleted;
  - `updated_at` changed only where `update_log` gained an entry (no date freshening);
  - report says `needs_human: true` or `injection_suspected: true` → PR stays open, no merge;
  - `policy.paused: true` → nothing runs.
- **Figure check** (`tools/verify-numbers.mjs`): after the agent, code fetches the cited source pages and a model compares every
  changed figure; a numeric mismatch holds the PR (equal values in other formats are discarded by code).
- **Topic overlap** (`tools/check-topic-overlap.mjs` → `tools/prune-topics.mjs`): a model checks new discover proposals against
  published articles. A flagged proposal is **removed from the queue** and the rest of the PR proceeds, so one duplicate costs
  one candidate instead of blocking the whole batch (2026-12-03: one duplicate held 3 good topics and starved the writer). If the
  check itself fails, the PR holds as before.
- **Emergency stop**: `paused: true` in `policy.yaml` (one-line commit). **Rollback**: `git revert` → deploy.

## Timeline (one working day)

| # | Block | Est. | Done when |
|---|---|---|---|
| 0 | Decisions + secrets (list below) | 0.5 h | agent can authenticate in CI |
| 1 | `deploy.yml`: build from files + rsync on push to main (replaces local `tools/deploy.sh` for agent merges) | 1 h | manual run deploys the current site unchanged |
| 2 | Writer/updater/editor workflows rewritten for the current repo (astro/ layout, gate, PR + merge) | 2 h | dry-run job produces a PR without merging |
| 3 | `tools/agent-gate.mjs` + tests on crafted diffs | 1.5 h | gate rejects each forbidden case |
| 4 | Prompt touch-ups (paths, report format with needs_human/injection flags, editor prompt) | 1 h | — |
| 5 | Test runs on a branch: updater (source links), writer (one article), editor (one title fix) | 2–3 h | output reviewed by a human, gate green |
| 6 | Go live: merge, deploy (also ships the EN-noindex change), enable cron | 0.5 h | site live, first scheduled run queued |

Blocks 1–4 can be built tonight/early; block 5 needs real model calls and a human reading Japanese output.

## Decided (2026-11-26)
- Agent auth: **the existing OpenRouter key** via its Anthropic-compatible endpoint. Verified locally with Claude Code
  2.1.332: plain prompt, WebSearch and registry-limited WebFetch all work (`ANTHROPIC_BASE_URL=https://openrouter.ai/api`).
- **Personal GitHub account** (`vkrms/tp-jp-blog`, public) runs Actions; Actions **deploys to Hostinger** via `tools/deploy.sh`.
- Rehearsal (local, same steps as CI): editor shortened the `ai-seo` title 39 → 23 chars, 2-line diff, date untouched,
  gate `merge`, ~$0.43 / 2 min.
- Rehearsal, writer (topic discovery, empty queue): new article `free-blog-vs-wordpress`, title 28 chars, JAO figures
  correct with inline source links, site builds (33 pages); ~$2.12 / 10.5 min, 45 turns. Misses: an unapproved claim about
  Travelpayouts (now held by the gate), no inbound links from existing articles, topic not recorded in the queue format
  (both added to `agents/runtime.md`). Expected model spend at the planned cadence: roughly **$40–55/month**
  (writer ~9 × $2.1 ≈ $19; editor ~20 × $0.43 ≈ $9; updater 4–5 runs, not measured yet, guessed $2–5 each), to be
  confirmed against the OpenRouter dashboard.

## Go-live checklist (you)
1. **Repo settings** → Actions → General → Workflow permissions: *Read and write*, and tick
   *Allow GitHub Actions to create and approve pull requests* (agent PRs need it).
2. **Secrets** (Settings → Secrets and variables → Actions, or `gh secret set`), values from your local `.env`:
   `OPENROUTER_KEY`, `DEPLOY_HOST`, `DEPLOY_PORT`, `DEPLOY_USER`, `DEPLOY_PATH`, and `DEPLOY_SSH_KEY` = the **private key
   file contents** (`gh secret set DEPLOY_SSH_KEY < ~/.ssh/<deploy key>`).
3. **Push** `main`.
4. **First deploy by hand**: Actions → *deploy* → Run workflow. Checks the secrets end to end and ships the EN-noindex change.
5. **Dry runs** (open a PR, never merge) and read the PRs:
   - *agent: edit* — e.g. `slug=ai-seo`, instruction "shorten the title to ≤32 chars";
   - *agent: update* — first run adds the missing source links. It touches 11 articles, which is more than
     `max_changed_articles_per_run: 10`, so expect **hold** (merge by hand after reading) or run it twice;
   - *agent: write* — one article; read the Japanese before trusting auto-merge.
6. Merge the PRs you approve (a manual merge to main triggers *deploy* by itself).
7. **Switch on the schedule**: repository variable `AGENTS_ENABLED=true`. The writer, the updater and discover get a slot
   **every day**. Each slot starts at a random hour inside Japan working hours (09:00-17:00 JST), chosen per day by
   `schedule.yml` + `tools/agent-plan.mjs`. discover's proposals with `score >= topic_discovery.min_score` are
   auto-approved (`topic_discovery.auto_approve: true`), so no human stands between discovery and writing; the queue
   is bounded by `topic_discovery.discover_backlog_cap`, and when it holds no writable topic at all the plan replaces
   the writer with discover (first hour of the window, then the writer's own slot), so an empty queue costs a
day rather than a cycle. Inputs from the content owner's keyword sheet are optional.
   GitHub cron cannot fire at a random time, so the workflow runs every hour in the window and only the hour that owns
   a slot starts an agent — a run GitHub delays past its hour is skipped for that day (trigger the workflow manually to
   catch up: it takes the whole plan for today). If two tasks land on the same hour they run as two separate agent runs,
   queued by the `agent-content` concurrency group. Preview with `npm run agent:plan`, or open `/dev/schedule/` while
   `npm run dev` is running.
   Optional variables: `AGENT_MODEL` (editor, default `anthropic/claude-sonnet-4.5`), `WRITER_MODEL`, `UPDATER_MODEL`,
   `DISCOVER_MODEL` (defaults in `.github/workflows/agent.yml`), `AGENT_SMALL_MODEL`.
8. Emergency stop at any time: `paused: true` in `content/policy.yaml` (or unset `AGENTS_ENABLED` for the schedule).

## Decisions needed before block 0 (original list; 1, 2 and 5 resolved above)

1. **Agent auth** — *resolved: option (c)*. Everything runs on the existing OpenRouter key: `OPENROUTER_KEY` secret,
   Claude Code pointed at OpenRouter's Anthropic-compatible endpoint (`ANTHROPIC_BASE_URL=https://openrouter.ai/api`).
   The Claude Team subscription (a) and a Claude Console org key (b) are not used.
2. **Secrets in GitHub** (repo is public; secrets are not exposed to forks): `DEPLOY_HOST/PORT/USER/PATH/SSH_KEY`, the agent auth secret. Set by you.
3. **Merge mode on day one**: auto-merge when the gate passes (owner's decision) — confirm it applies from the very first run, or keep the first 2–3 runs as open PRs.
4. **Topic discovery at launch**: on with WebSearch + registry-only WebFetch (my default), or off (queue only).
5. **Push/deploy approval**: workflows only exist once pushed; go-live needs your OK for push and the first deploy.

## Not in the launch (stays on the backlog)

Filament admin and Laravel hosting, editor AI buttons in the UI, MySQL content, weekly email digest
(report lives in PRs), Search Console integration, Basic Auth on `/en/`.

## Risks

- Japanese quality without a native check (accepted by the owner for the pilot) — mitigated by `seo-ja.md` §8 self-check and the human read in block 5.
- A bad article auto-publishes → `paused` + `git revert`; the weekly cap (`limits.max_new_articles_per_week: 5` per rolling 7 days) limits the blast radius.
- Claude Code CI runs are slower/longer than a single API call; job timeout 30 min.
- Prompt injection via fetched pages: fetch limited to registry domains, report flag blocks merge; no fetch log like the spec's (accepted for launch).

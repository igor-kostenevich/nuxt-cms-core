---
name: epic-review
description: Orchestrated review of a finished epic of nuxt-cms-core. Resolves its scope automatically (checkout, HEAD, base, implementation record, MASTER_PLAN section, staged/unstaged/untracked files, content fingerprint), reads the test environment allowed for the epic from the local config, dispatches five agents in parallel — verify (machine checks), review-spec (incl. UX, Client-first C-132), review-arch, review-security, review-correctness — then verifies important findings and produces one report. Usage: "/epic-review 010c", "/epic-review 010c deep", "/epic-review 010c recheck", "/epic-review 010c deep recheck".
argument-hint: "<epic id> [deep] [recheck]"
---

You orchestrate the review of one epic. The agents do the code review. Your job is the scope, the dispatch, verifying important findings, and one report. Never edit code, commit, push, create PRs, change the Git index, or install dependencies during this skill. The only files this skill writes are its own state files in `.claude/epic-review.local/` (local, not in Git).

The user runs `/epic-review <id>` and nothing else. Resolve everything you can from the repository. Ask only when a value is genuinely ambiguous.

## 0. Arguments and local configuration

- Tokens in any order: the epic id (e.g. `010c`), and optional `deep` and `recheck`.
- No epic id → the latest `in progress` epic in `docs/implementation/README.md`. Several plausible → ask.
- **Standard** (default): the orchestrator runs on the current session model. The agents run on their frontmatter models.
- **Deep**: the orchestrator runs on the session model; start the session with `/model opus` to run it on Opus. The skill cannot switch the session model itself. The four review agents are dispatched with `model: "opus"`; `verify` stays on Haiku.
- **Local config** `.claude/epic-review.local.json` in the **main repository root** (see §1.1). It lists, per epic, the test environment allowed for pgTAP and types drift:

  ```json
  { "epics": { "010c": { "testEnvironment": { "name": "t10c", "workdir": "../nuxt-cms-core-t10c", "projectId": "nuxt-cms-core-t10c", "dbPort": 55322 } } } }
  ```

  An entry is the explicit permission for database checks of that epic in that environment. It is not valid for other epics. No entry → the database checks are blocked and the verdict cannot be READY; say so in the report. Never use a running stack, the working database, or any other stack as a fallback. Never ask for permission again if the entry exists.
- **Secrets never go in this file**: no passwords, DB URLs, keys or tokens. The DB URL is obtained at run time by `.claude/skills/epic-review/with-test-db.sh` (§3).

## 1. Resolve the environment (automatic)

### 1.1 Checkout and main root

- `git rev-parse --show-toplevel` → the checkout that holds the epic (the one this skill runs in). `git branch --show-current`.
- Main repository root: `dirname "$(git rev-parse --path-format=absolute --git-common-dir)"`. The local config and the state directory live there, shared by all worktrees.
- If `git worktree list` shows the epic was started in another worktree, the checkout is the one that holds the record and the epic's files. If it is unclear which one, ask.
- Check the local config is not tracked: `git check-ignore -q .claude/epic-review.local.json`. If it is not ignored, warn the user before reading anything more.

### 1.2 Fingerprint (content, not just status)

Read-only commands, always with `GIT_OPTIONAL_LOCKS=0`.

1. Path set = the union of: staged names (`git diff --cached --name-only --no-renames`), unstaged names (`git diff --name-only --no-renames`), and untracked non-ignored files (`git ls-files --others --exclude-standard`). The union is required: a staged change and an unstaged change to the same file can cancel each other in `git diff HEAD`, and the file would vanish from that list. Deletions and renames are covered because `--no-renames` lists both paths.
   Sort and deduplicate.
2. Manifest, one line per path: `<path> <index entry> <worktree hash>`.
   - index entry: `git ls-files -s -- "<path>"` (empty for untracked; it captures staged content);
   - worktree hash: `git hash-object -- "<path>"` if the file exists, else `DELETED`.
3. Fingerprint = `shasum -a 256` over `HEAD` followed by the manifest.

The path set covers the whole repository, not only the epic's scope, on purpose: a change in an unchanged dependency can still change the results.

Write the manifest to `<main-root>/.claude/epic-review.local/<id>/current.manifest`. **Do not overwrite `last.manifest`** here; it is the previous run's state and is needed for recheck (§6).

Name this **snapshot A**. Do not write the Git index. Do not use commits, stash, worktrees or copies to freeze state.

### 1.3 Record and plan section (automatic)

- Record: `docs/implementation/<id>-*.md`. Exactly one match → use it. None → tell the user the record is required (CLAUDE.md workflow) and stop. Several → ask.
- MASTER_PLAN: the heading `### <id> — …` (or the first heading that starts with `### <id>`) in `docs/MASTER_PLAN.md` §4, with its line range (up to the next `### ` heading).

## 2. Pin the scope

### 2.1 Base point

The base is the state before this epic's implementation began. The commit that first added the record is not automatically the base: part of the implementation may already be committed.

Resolution:

1. **The user named a base in the request** → use it, verify with `git rev-parse --verify`.
2. **Automatic HEAD** — when all of these hold, use `HEAD` as base without asking:
   - the implementation record is not in `HEAD` (`git cat-file -e HEAD:<record>` fails);
   - no commit in `git log --oneline HEAD` has the epic id in its subject or touches the record;
   - the epic has changes in the working tree or the index (otherwise there is nothing to review).
   For 010c today, all three hold: the record and the code are staged/untracked, and no commit of history mentions 010c.
3. **Part of the epic is committed** (a commit touches the record or the epic's files, or its subject names the epic) → candidate base = parent of the earliest such commit. Show the candidate and the list `git log --oneline <candidate>..HEAD` with the files each commit touches. Ask the user to confirm. Do not pick it silently.
4. **Unclear** (several candidates, unrelated commits between base and HEAD, record missing from history) → ask.

Mixed-history check: `git diff <base>` shows the net change from base to the working tree, including unrelated commits and changes that cancel out. Before using a base, list `git log --oneline <base>..HEAD` and confirm every commit belongs to this epic. A commit that does not belong → ask for a cleaner base, or name the commits to exclude and state it in the report.

### 2.2 Changed files (one scope for all agents)

Compute once, after the base is fixed:

- `git diff <base> --name-status -M`: committed changes since the base **and** staged and unstaged changes of tracked files. It replaces `git diff <base>...HEAD` (ignores the working tree) and `git diff HEAD` (ignores committed work).
- Untracked files that belong to the epic: `git ls-files --others --exclude-standard`. Check each belongs to the epic (named in the record or inside the epic's directories). Unsure → ask.
- Renames (`R`) and deletions (`D`): keep both paths; give the old path to the agents.
- Empty list → stop and say so.

Record `BASE`, `HEAD`, working-tree state (clean / staged / unstaged / untracked), and the file list with statuses.

**Ambiguity rule.** If the base or the file list cannot be determined unambiguously, stop before dispatch and report the ambiguity. Never review a wrong or empty diff.

## 3. Dispatch (one message, five parallel Agent calls)

Each agent gets the same scope block:

```
Epic: <id> — <title>
Implementation record: docs/implementation/<file>
MASTER_PLAN: §4 <heading>, lines <a>-<b>
Checkout: <checkout path> · Main root: <main root>
Base: <sha> (<how resolved>) · HEAD: <sha> · working tree: <state>
Snapshot A fingerprint: <sha256>
Changed files (status):
- M app/...
- A app/...
- R old → new
- D app/...
- ?? new-untracked-file
Notes: changed files are the starting point, not a limit. Read callers, callees, shared mechanisms and earlier migrations when they affect correctness. Read-only.
```

`review-spec` also gets the paths of screenshots of the epic's admin screens, when the implementation record lists them (UX axis, C-132).

`verify` also gets: the epic id and the main root. It reads the local config and runs database checks only through `.claude/skills/epic-review/with-test-db.sh`, which fetches the DB URL in its own shell context. Do not pass a URL, a password or a variable. If the local config has no entry for the epic, say so in `verify`'s input; it will then block the database checks.

| Agent | Standard | Deep |
|---|---|---|
| `verify` | Haiku (frontmatter) | Haiku (not overridden) |
| `review-spec` | Sonnet (frontmatter) | `model: "opus"` |
| `review-arch` | Sonnet (frontmatter) | `model: "opus"` |
| `review-security` | Opus (frontmatter) | `model: "opus"` |
| `review-correctness` | Opus (frontmatter) | `model: "opus"` |

Deep passes `model: "opus"` on the four review calls. Standard passes no `model`. The Agent tool's `model` parameter overrides the frontmatter for one call. In this session it appears in the Agent tool schema (Claude Code 2.1.311); it has not been run end-to-end against a real deep review yet.

Concurrency: all five run in parallel. Only `verify` touches a database, and only the environment the wrapper confirms. The others are read-only.

Independence: each agent sees only the scope block and its own instruction. Agents do not see each other's results before their reports.

## 4. Fingerprint again

After the agents return, and again after consolidation (§5), repeat §1.2 → **snapshot B**, writing `<main root>/.claude/epic-review.local/<id>/after.manifest`. Compare `current.manifest` and `after.manifest`:

- **Same hash** → all results describe one unchanged state.
- **Different** → the code changed during the review, so agents may have read mixed versions. The results cannot be presented as state A or as state B. List the changed paths (`diff` of the two manifests). Then either re-run the affected agents and `verify` on the new snapshot, or give the verdict **REVIEW INCOMPLETE** and name which results are unreliable.

## 5. Aggregate

1. **Completeness.** For each agent: finished / not finished / did not check an important area. Write it down. Missing or partial areas go in the report.
2. **De-duplicate by root cause.** Several agents report the same cause → one finding, all IDs kept (e.g. `A-2 = X-1`).
3. **Verify every Critical and High finding yourself.** Open the `file:line`, confirm the claim and its impact. Not confirmed → status `needs verification` with the reason. Wrong → drop it and say so in one line.
4. **Disputed findings.** Two agents contradict each other → check the code, decide, record the decision.
5. **Severity by confirmed impact**, not by the highest label among agents. Take the level the confirmed impact supports.
6. **Own findings (`O-n`).** You may report a problem you find while consolidating, often one that sits between two agents' areas. Use the same format as the agents: severity, location, evidence, scenario, impact, violated rule, minimal fix, confirmation status, release blocker. An unconfirmed assumption is not a defect: it goes under "Потребує перевірки".
7. **Three separate axes for every finding:**
   - **Severity** (Critical / High / Medium / Low) — real impact.
   - **Confirmation status** (`reproduced` / `confirmed by code` / `needs verification`).
   - **Release blocker** (yes / no) — must be fixed before the epic closes.
   These are independent. A path confirmed statically keeps its severity even without a runtime reproduction, and an unconfirmed risk is never a blocker by itself.
8. **Cross-axis findings.** Agents may report a serious issue outside their area as `cross-axis: <area>`. Deduplicate against the owner area. Do not turn this into a copy of the whole review.
9. **Skipped, blocked and failed-to-run checks** are never green. List them.

## 6. Verdict and recheck

### 6.1 Verdict

Choose exactly one:

- **FIX REQUIRED** — a check failed (its code or DB result is wrong), or any confirmed finding has release blocker = yes.
- **REVIEW INCOMPLETE** — no confirmed blocker, but any of these holds:
  - a required machine check is **blocked**, **skipped** or **failed to run** (no `verify` result counts as green while it is missing);
  - a potentially critical or blocking finding needs verification and cannot be settled now;
  - an important area of the scope was not checked (an agent did not finish);
  - the fingerprint changed during the review and the affected results were not re-checked;
  - the test environment was not defined or could not be confirmed, so database checks did not run.
- **READY WITH ACCEPTED LIMITATIONS** — nothing blocking or incomplete, and the epic has documented accepted limitations (from the record or the plan).
- **READY** — nothing blocking or incomplete, and no limitations beyond the usual ones.

Rules:
- Non-blocking findings (Medium, Low, or release blocker = no) do not change READY. They are listed.
- An unconfirmed minor risk does not block.
- If FIX REQUIRED and REVIEW INCOMPLETE both apply, the verdict is FIX REQUIRED and the report also says the review is incomplete.
- Database checks depend on the migration-content limit stated by `verify` (versions and names match, contents not proven). That limit goes in the report; it does not block by itself.

### 6.2 Targeted recheck (`recheck`)

Targeted recheck runs only when both are present:
- `<main root>/.claude/epic-review.local/<id>/last-report.md` — the previous report, with its findings and IDs;
- `<main root>/.claude/epic-review.local/<id>/last.manifest` — the previous run's manifest.

If either is missing, run a full review and say why. Do not describe a partial recheck as complete. The manifest alone is not enough: without the previous findings the recheck cannot show what was fixed.

Which agents run, by the paths changed since the previous manifest (compare `last.manifest` with the new manifest):
- `verify` — always.
- The agent(s) whose previous findings the fix touched. Pass the previous IDs; each agent marks every one `fixed` / `not fixed` / `changed` and reports new problems introduced by the fix.
- `review-security` — when the changes touch migrations, grants, RPC, `app/auth/**`, `app/data/**`, `server/**`, middleware, `app/pages/admin/**`, `app/primitives/link.ts` or `rich-text.ts`, even if security had no findings before.
- `review-correctness` — when the changes touch `app/data/**`, repositories, composables, SQL functions, editor logic, or migrations.
- `review-arch` — when the changes add or move files across Core zones (`app/components/cms/`, `app/primitives/`, `app/editor/`, `app/admin/`, `app/components/admin/`) or change imports.
- `review-spec` — when the record, MASTER_PLAN, a public contract or an admin screen / locale string changed (UX axis).

Then redo §1.2, §4, §5 and §6.1 for the whole epic.

### 6.3 Saving the state

After the report is delivered, and only then:
- move `current.manifest` to `last.manifest`;
- write the report to `last-report.md`.

Never update `last.manifest` before the run finished. A failed or interrupted run must leave the previous state intact. Do not keep any other history.

## 7. Report (Ukrainian; code and identifiers in English)

```
## Epic review: <id> — <title>

**Вердикт:** READY / READY WITH ACCEPTED LIMITATIONS / FIX REQUIRED / REVIEW INCOMPLETE

### Scope
- Епік: <id>, запис: <file>, план: §4 <heading>
- Checkout: `<path>`, HEAD: `<sha>`
- Base: `<sha>` — <як визначено: вказано користувачем / автоматично HEAD / підтверджено користувачем>
- Коміти base..HEAD: <N, список або "немає">
- Робоче дерево: <clean / staged / unstaged / untracked>, файлів у scope: N
- Видалені / перейменовані: ...
- Режим: standard / deep · recheck: так / ні
- Моделі агентів: verify Haiku · review-spec, review-arch, review-security, review-correctness — <запитано: Sonnet/Sonnet/Opus/Opus або Opus (deep); фактичні, якщо відомі>
- Відбиток: A = <sha256> · B = <sha256> — збігаються ✅ / змінено: <шляхи>

### Тестове середовище
- <name>: project `<id>`, порт `<port>` — TARGET OK / skipped / blocked: причина
- Схема: версії та назви збігаються / не збігаються / не перевірено
- Обмеження: вміст міграцій тестової БД не доведено

### Verify
<таблиця verify, failed / failed to run / blocked / skipped першими>

### Critical
- [X-1] `file:line` — проблема · severity: Critical · статус: confirmed by code · блокує: так · сценарій · вплив · виправлення

### High
- ...

### Medium / Low
- ...

### Потребує перевірки
- [A-4] потенційна проблема — спосіб підтвердження

### UX (Client-first)
- [U-1] що незрозуміло клієнту в основному сценарії — екран, рядок, вплив (severity за впливом; знахідка, що не дає клієнту завершити основний сценарій, — блокер)

### Accepted limitations
- погоджені обмеження, які не виправляємо в цьому scope

### Doc drift / питання до автора
- ...

### Не перевірено
- області, які агенти не завершили або не перевірили; skipped/blocked checks; лінива гілка Edit Mode у браузері
```

Rules:
- Keep agent IDs (`X-1`, `A-3`, `O-1`) so the user can say "fix X-1, O-1".
- Each defect appears once, in the section of its severity.
- Omit empty sections. No long lists of trivial remarks.
- Never print secrets, DB URLs or passwords. The test environment is named by its label, project_id and port only.

After the report, offer to fix the release-blocking findings. Do not start fixing without a yes. When the verdict is READY or READY WITH ACCEPTED LIMITATIONS, remind the user to update the epic status in `docs/MASTER_PLAN.md` §4 and `docs/implementation/README.md`.

## 8. Standalone use of one agent

Each agent works alone under the same rules. It resolves the scope with §1.1–§2.2 (asks if the base is unclear) and reports its own axis plus cross-axis items with evidence. `verify` alone uses the local config for the epic; without an entry, database checks are blocked. Targeted recheck applies only through the orchestrator.

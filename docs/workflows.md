# Workflows

Pick the primary workflow per cycle. Adapted for a solo, greenfield browser-extension repo.

## `plan` — Spec Generation

Expand a short request into a design doc before building anything non-trivial.

1. Write `docs/design/{slug}.md`: user stories, high-level tech design (adapter/export shape,
   PDF approach, build tooling), phased feature list. No granular code.
2. Review with the user. Do not proceed until approved.
3. File GitHub queue issues from the approved spec, in dependency order.

Skip for trivial features.

## `code` — Implementation

The primary cycle for behavioral changes.

**Step 0: Branch** — never edit on `main`. `git checkout -b <type>/<slug>` (`feat/`, `fix/`, `refactor/`).

**Step 1: Scope check** — objective delegation triggers (see `docs/delegation.md`): first time
mapping a provider's live conversation DOM this session, or a target area spanning >5 files → spawn
`explorer` first. Else proceed.

**Step 2: Sprint Contract** — before writing code, define "done" in concrete, testable terms in
`tasks.md`. Template + criteria in `docs/eval-criteria.md`. Approach for this repo:
reference the target site DOM / existing adapter → implement → lint/build → load-unpacked manual check.

**Step 3: Implement** — the lead writes the change inline by default. Spawn `implementer` only when
the work is run in parallel/batch (`task-next --all`, worktree isolation) or spans >5 files, handing
it the Sprint Contract, in-scope file paths, and the lint/build command.

**Step 4: QA (mandatory)** — spawn `qa-verifier` after any implementation, whether the lead or
`implementer` wrote the change. Whoever implemented must not verify their own work. Verify against the Sprint Contract,
including a real load-unpacked run where relevant.

**Step 5: Feature-complete evaluation** — before a Web Store release, or when a feature ships new
user-visible UI, spawn `product-evaluator` against `docs/eval-criteria.md`.

**Step 6: Handoff** — hand the change to the review cycle. Do not bump the version in an ordinary
change: merging a new `package.json` version to `main` publishes a GitHub Release. Only the `release`
skill (`.claude/skills/release/SKILL.md`) bumps it.

**GitHub queue issues:** Label each issue `task-queue` and state the goal and concrete acceptance
criteria agreed before coding. Use GitHub issue dependencies for work that needs another issue to
land, and the `deferred` label with a reason for work waiting on evidence or access.

The active-sprint `tasks.md` schema: a `# Title`, `status: active`, and **Scope /
Acceptance criteria / Out of scope / Lint/test command** sections (one Sprint Contract at a time).
Keep each `*(blocked by: ...)*` or `*(deferred: ...)*` marker on its own checkbox line in `tasks.md`.

## `draft` — Documentation

Update `docs/`. Ground every claim in current code. Never touch production code. If a doc reveals a
missing constraint, file a GitHub queue issue.

## `constrain` — Structural Enforcement

Write the lint rule / structural test first and run it. If current code violates it, file a GitHub
queue issue for remediation. Update `docs/architecture.md`.

## `explore` — Research

State the question → inspect the live site DOM / prototype → report options and tradeoffs → do not
commit. Flows into `plan` or `code` if approved.

## Permitted side-effects

- During `code`: add a `[doc]`/`[constraint]` note to `tasks.md`; update docs after implementing.
- During `draft`: file a GitHub queue issue when a doc reveals missing behavior.
- Not permitted: writing production code during `draft`.

## Context anxiety

On long multi-feature builds, quality can degrade late (stub-implementing later items, premature
"done"). Countermeasure for this repo: decompose into one-adapter-or-one-format sprints with a
`qa-verifier` gate between them, rather than one giant session.

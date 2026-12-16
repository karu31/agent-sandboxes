# Git & Pull Request Workflow

## Branching
- Start every task from an up-to-date `origin/main` on a new, single-purpose branch (e.g., `feat/<slug>`, `fix/<slug>`).
- Never commit directly to `main`, and never reuse a branch after its PR has been squash-merged.

## Committing
- Commit freely during iteration (tests, lint fixes, checkpoints). Final PRs are **squash-merged**, so prioritize fast, reversible progress over curating intermediate commit history.
- Keep each PR focused on one logical change. If a task grows large, split it into **stacked PRs** rather than one monolithic branch.

## Syncing & Conflict Resolution
- To sync with `main`, run `git fetch origin && git rebase origin/main` rather than `git merge origin/main`.
- If a rebase produces conflicts:
  1. Resolve them without dropping upstream changes.
  2. Re-run the full lint and test suite to verify nothing broke during resolution.
  3. Push using `git push --force-with-lease` (never `--force`).
- If a rebase conflict is ambiguous or affects files outside your task scope, stop, abort the rebase (`git rebase --abort`), and flag it for human review.

## Pull Requests
- Write the PR title and description as the **final squash commit message** (concise summary of *what* changed and *why*, plus verification results).
- Do not merge your own PR unless explicitly instructed; leave it ready for CI and human review.

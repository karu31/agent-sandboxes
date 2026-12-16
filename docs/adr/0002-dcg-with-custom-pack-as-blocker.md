---
status: accepted
date: 2026-12-10
---

# Block destructive commands with dcg and a custom pack

## Context and Problem Statement

Agents run with `bypassPermissions`, so nothing asks before a command runs. A mistake can destroy uncommitted work, data or a remote branch. Which tool should stop destructive commands before they run?

The blocker has to cover seven groups:

1. Discarding local work
2. Dangerous `rm -rf` targets
3. Docker volume removal
4. Database resets
5. Force pushes without a lease
6. Remote branch deletion
7. Piping a download into a shell

It's an accident guard, not a security boundary: the agent has `sudo`. The boundaries are the microVM, the GitHub App's permissions and the repo rulesets.

## Decision Drivers

* All seven groups are covered.
* Routine commands still work, such as `rm -rf node_modules` and `git push --force-with-lease`.
* Commands that only mention a dangerous one in quoted text are allowed.
* The agent can't relax the rules by accident.
* There's little code of our own to maintain.

## Considered Options

* [dcg](https://github.com/Dicklesworthstone/destructive_command_guard) with a custom pack
* dcg with its built-in packs only
* A small hook of our own

## Decision Outcome

Chosen option: "dcg with a custom pack", because it covers all seven groups without a command parser of our own.

The setup:

* **Config:** `/etc/dcg/config.toml` turns on `containers.docker`, `containers.compose` and `database.postgresql`, and adds `/etc/dcg/packs/*.yaml` to `custom_paths`.
* **Custom pack:** rules `stash-drop`, `prisma-migrate-reset`, `prisma-force-reset`, `push-delete-flag`, `push-delete-refspec` and `guard-self-approval`.
* **`rm` exemptions:** `exempt_target_globs` on `core.filesystem:rm-rf-general`, for dependency and build directories.
* **Local branch deletion:** `core.git:branch-delete` and `core.git:branch-force-delete` only log, because worktree flows need them.
* **Self-heal off:** `self_heal_hook = false`. Otherwise dcg adds a duplicate hook to `~/.claude/settings.json` on every run.
* **Hook matcher:** `Bash|PowerShell|Monitor`, because Claude Code's `Monitor` tool also runs shell commands.
* **Pinned config:** the hook runs as `DCG_CONFIG=/etc/dcg/config.toml /usr/local/bin/dcg`. Otherwise a config in `~/.config/dcg/`, which the agent can write, would take priority.

### Consequences

* Good, because every group is covered, including inside `bash -c`.
* Good, because `guard-self-approval` stops the agent from running the `dcg allow-once <code>` that dcg's own message suggests.
* Neutral, because dcg denies through JSON (`permissionDecision: deny`) with exit code 0, so tests must check the decision, not only the exit code.
* Bad, because `rm -rf` on any other relative directory, such as `src/generated`, is denied too. Add globs as real needs appear.

### Confirmation

`test/blocker.test.js` runs the commands in `test/blocker-cases.tsv` against the blocker in a real sandbox. The first run, with dcg v0.18.1, passed all 110 cases: see [the results](../spikes/0003-sbx/dcg/results-v0.18.1.txt).

The pinned config was tested by hand: a user config that relaxed three rules worked without the pin and had no effect with it.

## Pros and Cons of the Options

### dcg with a custom pack

* Good, because the gaps in the built-in packs take only a few YAML rules and settings.
* Bad, because the binary has to be pinned and updated by hand.

### dcg with its built-in packs only

* Good, because there are no rules of our own to maintain.
* Bad, because it allows `git stash drop`, Prisma resets and remote branch deletion.
* Bad, because it denies `rm -rf` of `node_modules`, `dist` and `build`.

### A small hook of our own

This was the fallback if dcg couldn't express a rule.

* Good, because it could follow the seven groups exactly.
* Bad, because it would have to split commands, skip quoted text and look inside `bash -c`, which dcg already does.

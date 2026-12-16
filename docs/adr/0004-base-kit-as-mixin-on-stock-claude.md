---
status: accepted
date: 2026-12-10
---

# Build the `base` kit as a mixin on sbx's `claude` workload

## Context and Problem Statement

Every sandbox needs Claude Code, git and `gh`, plus our managed settings, command blocker and snapshot hook. An sbx kit is either a workload, which is a full agent image, or a mixin, which adds files to one. Which should `base` be?

## Decision Drivers

* There's little to build and keep up to date.
* Our files are owned by root and read-only for the agent.
* sbx's sign-in and GitHub proxy keep working.

## Considered Options

* A mixin on sbx's `claude` workload
* A workload kit of our own

## Decision Outcome

Chosen option: "A mixin on sbx's `claude` workload", because in sbx v0.56 that workload (`docker.io/sbx/claude`) already ships most of what `base` needs:

* Claude Code, git and `gh`
* The proxy setup for the Claude and GitHub secrets
* `bypassPermissions` as the default mode, and its own status and notification hooks

`base` only adds the managed settings (`/etc/claude-code/managed-settings.json`), dcg with its config and pack ([ADR-0002](0002-dcg-with-custom-pack-as-blocker.md)), the snapshot hook and the optional [Claude settings](../setup.md#your-claude-settings). `node-web` is a second mixin.

### Consequences

* Good, because sbx keeps the agent image up to date.
* Good, because kits build from a local directory without Docker Desktop.
* Neutral, because sbx's workload writes its own `~/.claude/CLAUDE.md` and status line, although `base` adds neither.
* Bad, because the Claude Code and `gh` versions are whatever sbx ships. Pin a tag of the workload if reproducible builds matter more than fresh ones.

### Confirmation

A [test mixin](../spikes/0003-sbx/hello-kit/hello-kit.yaml) was applied with `sbx create <name> claude --kit <dir>`. Its files were owned by root with the requested mode, and its startup hook ran as root. The in-sandbox suites and `selftest` check the real kits (see [Development](../development.md#tests)).

## Pros and Cons of the Options

### A mixin on sbx's `claude` workload

* Good, because it's a short descriptor and a small Dockerfile.
* Bad, because it depends on what sbx puts in its workload.

### A workload kit of our own

This was the first plan.

* Good, because we'd choose every version.
* Bad, because we'd rebuild and maintain an agent image that sbx already maintains.

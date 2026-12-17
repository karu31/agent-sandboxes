---
status: accepted
date: 2026-12-17
---

# Share tool versions across repos through a copied file and a PR

## Context and Problem Statement

Repos of the same stack pin the same tools, such as Godot and its linters, each in its own install script. Upgrading one means finding the new version and checksum again in every repo. How can repos share pinned versions with one place to change them?

## Decision Drivers

* A version is changed in one place.
* A new version can change renders and generated files, so each repo takes it only when its own CI passes.
* An old commit still builds with the versions it was made with.
* It works in a sandbox, whose token reaches only its own repo (ADR-0003).
* This repo is public, and which private repos share a toolchain isn't.

## Considered Options

* A copy in each repo, updated by PR
* Each repo reads the shared file when it installs its tools
* A git submodule
* Renovate with a shared preset

## Decision Outcome

Chosen option: "A copy in each repo, updated by PR", because it meets every driver.

The versions and the list of repos are in the owner's `.agent-sandboxes` directory, like the setup files. `sync-toolchain` opens a PR in each listed repo whose `toolchain.env` differs.

### Consequences

* Good, because a version that breaks one repo doesn't hold up the others.
* Good, because a repo takes part only once it has the file, so a PR never adds one that nothing reads.
* Bad, because the shared file has no history or review of its own. The PRs have both.
* Bad, because each repo's install script has to read the file first.

### Confirmation

`test/sync-toolchain.test.js` checks what the command does in each state a repo can be in, and that it refuses a file with anything a shell would run.

## Pros and Cons of the Options

### Each repo reads the shared file when it installs its tools

* Good, because there are no copies.
* Bad, because one change reaches every repo at once, before any CI has run.
* Bad, because old commits build with today's versions.
* Bad, because a sandbox's token can't read a private file in another repo.

### A git submodule

* Good, because each repo picks the commit it uses.
* Bad, because a sandbox's token can't fetch a private submodule.

### Renovate with a shared preset

* Good, because it also finds new versions.
* Bad, because a third party needs access to the repos.
* Bad, because each install script needs custom rules.

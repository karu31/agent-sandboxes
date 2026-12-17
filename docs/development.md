# Development

## Repo layout

| Path | What it holds |
| --- | --- |
| `bin/agent-sandboxes.js` | The host CLI's entry point (see the [CLI reference](cli.md)). |
| `lib/` | The CLI's modules: `lib/commands/` has one module per command; the rest is shared (sandbox creation, repo setup, sbx, GitHub App and owner API access, repo checks, workflow patches). |
| `kits/base/` | The `base` kit, applied to every sandbox: managed Claude Code settings, the destructive-command blocker (`dcg/`) and the work-tree snapshot hook (`snapshot/`). |
| `kits/node-web/` | The `node-web` stack kit (`--stack node-web`): mise, corepack, Playwright OS packages and its extra network destinations. |
| `kits/godot/` | The `godot` stack kit (`--stack godot`): a virtual display, software OpenGL and Vulkan, Godot's run-time libraries and its extra network destination. |
| `fixture/` | The fixture app (Vite React, Postgres, Vitest, Playwright), published as `karu31/sandbox-fixture`, which `selftest` checks the kits against. |
| `test/`, `test-support/` | `node --test` suites and their fakes (see [Tests](#tests)). |
| `docs/` | The setup guide, the repo requirements, and the CLI, kits and development references. |
| `docs/adr/` | Architecture decisions, in the [MADR](https://adr.github.io/madr/) format. |
| `docs/spikes/` | Artifacts of the sbx spike the ADRs rely on. |
| `AGENTS.md`, `docs/agents/` | Instructions for agents working on this repo (commits, git workflow, issue tracker, labels). |
| `.github/workflows/ci.yml` | CI: `node --test` on pull requests and pushes to `main`. |

## Tests

```
node --test
```

Tests spawn the CLI as a black box. Its external dependencies are injected through environment variables:

| Variable | Default | Purpose |
| --- | --- | --- |
| `AGENT_SANDBOXES_HOME` | `%USERPROFILE%\.agent-sandboxes` | Directory with the App config, private key, and the owner's setup files and toolchains |
| `AGENT_SANDBOXES_GITHUB_API` | `https://api.github.com` | GitHub REST API base URL |
| `AGENT_SANDBOXES_SBX` | `sbx` | `sbx` executable |

The owner's credentials for `check-repo`, `apply-workflow-patch` and `sync-toolchain` come from `GH_TOKEN`, so tests set it to a fake token, or put a fake `gh` first on `PATH`.

`test/apply-workflow-patch.test.js` serves the PR from the fake GitHub server with a `clone_url` on a local git smart-HTTP server (`git http-backend` over a temp bare repo, which answers 401 without the owner's token, like GitHub). It checks the commit pushed to the PR branch, the comment, that git and the API only got the owner's token and that it's never printed, and that each refusal (no or several patch blocks, paths outside `.github/workflows/`, a diff that doesn't apply or is already applied, a fork, a closed PR, a moved branch, a rejected push) exits 1 with the branch unchanged and no comment. It needs only git.

`test/check-repo.test.js` serves a repo that meets every requirement from the fake GitHub server, then breaks one requirement per test, and checks the report line, that warnings still exit 0, and that the check fails with exit 1 and no report when it can't run. `test/new-sandbox.test.js` uses the same compliant repo, and a fake `sbx` reply as the clone's Claude settings.

`test/sync-toolchain.test.js` keeps the repos' branches and PRs in memory behind the fake GitHub server, and checks each report line and that nothing is written when it shouldn't be.

`test/blocker.test.js` feeds each command in `test/blocker-cases.tsv` as a `PreToolUse` event to the blocker inside a real sandbox built from `kits/base`, and checks the decision (dcg denies through JSON `permissionDecision: deny` and exit 0). It needs sbx, so it runs only on the Windows host, from a clone on the Windows filesystem, when `AGENT_SANDBOXES_KIT_TESTS=1` is set; elsewhere, CI included, it's skipped. It creates and removes a `blocker-test-<pid>` sandbox and takes about a minute once the kit is cached:

```
set AGENT_SANDBOXES_KIT_TESTS=1
node --test test\blocker.test.js
```

`test/snapshot.test.js` feeds a `Stop` event to the snapshot hook script and runs it against throwaway git repos. It checks the refs it leaves, that working files and the index are byte-for-byte unchanged, pruning, the no-op cases, error logging and the restore command. These tests run on Linux, CI included, and need only `sh` and git. Its in-sandbox suite (same `AGENT_SANDBOXES_KIT_TESTS=1` gate, a `snapshot-test-<pid>` sandbox) checks the installed hook's owner and mode and runs the managed `Stop` command against a repo in the sandbox:

```
set AGENT_SANDBOXES_KIT_TESTS=1
node --test test\snapshot.test.js
```

`test/node-web.test.js` is an in-sandbox suite only (same gate, a `node-web-test-<pid>` sandbox, about 2.5 minutes). It checks that mise and its config are root-owned and read-only, that no Node or browsers ship with the kit, that every Playwright OS package is installed, that Node comes from `.nvmrc`, `.node-version` and `.tool-versions` with pnpm from `packageManager`, and that Docker Compose works.

```
set AGENT_SANDBOXES_KIT_TESTS=1
node --test test\node-web.test.js
```

`test/godot.test.js` is an in-sandbox suite only (same gate, a `godot-test-<pid>` sandbox). It checks that every OS package is installed, that no Godot ships with the kit, and that the official Godot build draws with software OpenGL on a virtual display.

```
set AGENT_SANDBOXES_KIT_TESTS=1
node --test test\godot.test.js
```

`test/setup.test.js` runs repo setup through `new-sandbox` and `setup` against the fake `sbx`: where the steps come from, their order, a failing step, retrying, invalid files and a missing sandbox.

`test/selftest.test.js` runs `selftest` against the fake `sbx`. For the real end-to-end run, use `selftest` itself.

The fixture app in `fixture/` has its own tests (Vitest and Playwright, run by its CI in `karu31/sandbox-fixture`). They're named `*.spec.js`, so this repo's `node --test` doesn't pick them up. To publish a fixture change, open a PR on `karu31/sandbox-fixture` with the new `fixture/` tree, check it with `selftest --ref <branch>`, and merge it once its CI is green.

`test-support/` holds the harness: a fake GitHub API server that records requests, a git smart-HTTP server for remote repos, a fake `sbx` that records its arguments and can reply per command, a throwaway App home with a test key, and a wrapper for the real `sbx` used by the in-sandbox suites.

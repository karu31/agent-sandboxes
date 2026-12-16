# Kits

Kits live in `kits/<name>/` as an sbx v3 kit: a `<name>.yaml` descriptor and a `<name>.dockerfile`. A stack kit can add `network-allow.txt`, the destinations it needs beyond `balanced`, which `new-sandbox --stack` applies.

- `base` (always applied): a mixin on the stock `claude` workload (ADR-0004), which already ships Claude Code, git, `gh`, the sbx credential proxy wiring, sudo for the `agent` user and `bypassPermissions` in the user settings. The kit adds `/etc/claude-code/managed-settings.json` (root-owned, mode `0444`) with `permissions.defaultMode: bypassPermissions`, so the agent can't switch the default mode back by editing its own settings. The same file registers the destructive-command blocker and the work-tree snapshot hook below. It adds no plugins (each repo chooses its own, see [Claude plugins](setup.md#claude-plugins)), global CLAUDE.md or statusline. The `~/.claude/CLAUDE.md` agent context and the status line hooks in `~/.claude/settings.json` come from the stock sbx workload.

- `node-web` (stack, `--stack node-web`): a mixin for Node web apps. It doesn't pin a Node version or ship browsers: each repo picks its own.
  - **Node:** [mise](https://mise.jdx.dev) (pinned, sha256-checked at build, `/usr/local/bin/mise`) reads the repo's `.nvmrc`, `.node-version` or `.tool-versions`. Run `mise install` in the repo once; the shims in `~/.local/share/mise/shims` are on `PATH` for `sbx exec`, Claude's Bash tool and SSH login shells (`/etc/profile.d/mise-path.sh`).
  - **Package manager:** a mise postinstall hook (`/usr/local/libexec/agent-sandboxes/corepack-enable`) enables corepack in every Node version mise installs, installing corepack from npm first on Node 25+, which no longer bundles it. So `pnpm` and `yarn` follow the repo's `packageManager`. `COREPACK_ENABLE_DOWNLOAD_PROMPT=0` lets corepack fetch it without asking.
  - **Playwright:** the OS packages its browsers need (`playwright-deps.txt`, the Debian 13 list `playwright install-deps` uses) are installed by a root install hook when the sandbox is created, which adds about 2 minutes to `sbx create`. Browsers come from the repo's own Playwright: `pnpm exec playwright install chromium`, without `--with-deps`.
  - **Docker Compose:** Docker Engine and Compose already ship with the stock `claude` workload, and the `agent` user is in the `docker` group. The blocker denies Docker volume removal, so use `docker compose down` without `-v` (the fixture keeps Postgres data in a tmpfs).
  - **Network:** `balanced` already allows the npm and Yarn registries, nodejs.org, mise, GitHub, Docker Hub, the Debian mirrors and `cdn.playwright.dev`. `network-allow.txt` adds Playwright's fallback download host, `playwright.download.prss.microsoft.com:443`.
  - mise's config (`/etc/mise/config.toml`), the binary and the hook are root-owned and read-only. To bump mise, change `MISE_VERSION` and `MISE_SHA256` (the sha256 of `mise-v<version>-linux-x64-musl` from the release's `SHASUMS256.txt`) in `kits/node-web/node-web.dockerfile`.

- `godot` (stack, `--stack godot`): a mixin for Godot 4 games. It ships no Godot, export templates or linters: each repo pins and installs its own, from GitHub releases.
  - **Drawing:** `xvfb-run` gives Godot a virtual display, and Mesa draws OpenGL and Vulkan on the CPU: there is no GPU. Mesa is Debian 13's, so pictures may differ slightly from ones made with another version.
  - **OS packages:** `godot-deps.txt` (also the ones Playwright's headless Chromium needs, to check web exports) is installed by a root install hook when the sandbox is created, which adds about 40 seconds to `sbx create`.
  - **Python tools:** `uv` already ships with the stock `claude` workload.
  - **Network:** `balanced` already allows GitHub and its release downloads, PyPI and `cdn.playwright.dev`. `network-allow.txt` adds `codeberg.org:443`, where GodotSteam is released.

## Destructive-command blocker

The `base` kit installs [dcg](https://github.com/Dicklesworthstone/destructive_command_guard) (destructive_command_guard) as a managed `PreToolUse` hook for the `Bash`, `PowerShell` and `Monitor` tools (ADR-0002). It's an accident guard, not a security boundary: the agent has `sudo`. The real boundaries are the microVM, the App's permissions and the repo rulesets.

- **What it blocks:** discarding local work (`git reset --hard`, `git checkout -- <path>`, `git restore` without `--staged`, `git clean -f`, `git stash drop`/`clear`), `rm -rf` of `/`, `~`, `$HOME`, `..`, the workspace, `.`, `*`, a bare variable or any other relative directory, Docker volume removal, database resets (Prisma, `DROP DATABASE`/`TABLE` through `psql`, `dropdb`), non-lease force pushes, remote branch deletion, piping `curl`/`wget` into a shell, and `dcg allow-once`/`allow`/`allowlist add`/`uninstall`.
- **What it allows:** `rm -rf` of dependency and build output (`node_modules`, `dist`, `build`, `.next`, `coverage`, `.turbo`, `out`) and of `/tmp`, `--force-with-lease`, local branch deletion, and commands that only mention these in quoted data (commit messages, `grep` patterns).
- **When it blocks:** Claude gets the rule and a reason, and is told to stop and ask the owner with the exact command instead of working around it. If you agree, run the command yourself in a terminal in the sandbox (`ssh <name>.sbx`), where no Claude hook applies.
- **Pinning:** the kit build downloads dcg v0.18.1 and fails unless its sha256 matches. `dcg`, `/etc/dcg/config.toml`, the custom pack `/etc/dcg/packs/sandbox-guard.yaml` and the managed settings are root-owned and read-only. The hook runs as `DCG_CONFIG=/etc/dcg/config.toml /usr/local/bin/dcg`, so a user-level dcg config can't relax it. `allowManagedHooksOnly` isn't set, so repo-level hooks still run.

To change the rules, edit `kits/base/dcg/` and add cases to `test/blocker-cases.tsv`. To bump dcg, change `DCG_VERSION` and `DCG_SHA256` in `kits/base/base.dockerfile` (the sha256 of the `dcg-x86_64-unknown-linux-musl.tar.xz` release asset).

## Work-tree snapshots

The `base` kit also installs `/usr/local/bin/snapshot-work-tree` (root-owned, mode `0555`) as a managed `Stop` hook, so it runs at the end of every Claude turn. It's the safety net for work lost to a command the blocker missed.

- **What it records:** if the repo Claude is working in has uncommitted changes to tracked files, staged or not, it saves them as a stash-style commit under `refs/snapshots/<UTC timestamp>` (for example `refs/snapshots/20261210T225302Z`). Untracked files aren't included, as with `git stash`.
- **What it doesn't touch:** working files, the index (`git stash create` runs on a private copy of it), `HEAD`, branches and the stash list.
- **When it does nothing:** on a clean tree, outside a git repo, and before the repo's first commit.
- **Pruning:** it keeps the newest 50 snapshots per repo and deletes older refs. Refs under `refs/snapshots/` are shared by all worktrees of a repo and aren't pushed.
- **Failures:** it never fails the turn. It always exits 0 with no output, and errors go to `~/.local/state/agent-sandboxes/snapshot-work-tree.log` in the sandbox.

To recover, list the snapshots, newest first, and look at one:

```
git for-each-ref --sort=-refname refs/snapshots/
git stash show -p refs/snapshots/20261210T225302Z
```

Then restore it, staged changes included, with one command:

```
git stash apply --index refs/snapshots/20261210T225302Z
```

Like `git stash apply`, it applies the snapshot's changes on top of the current tree and stops on conflicts. The blocker allows it, so the agent can run it too.

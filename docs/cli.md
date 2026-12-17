# Host CLI

A zero-dependency Node CLI (standard library only, Node 22+). Run it with the absolute path to its entry point:

```
node C:\path\to\agent-sandboxes\bin\agent-sandboxes.js <command> [args]
```

It never depends on the current working directory.

## `mint-token <owner/repo>`

Prints a GitHub App installation token that can reach only `<owner/repo>`. `sbx` runs this command to refresh each sandbox's `github` secret:

```
sbx secret set github --sandbox <name> --command '<absolute path to node> <absolute path to bin\agent-sandboxes.js> mint-token <owner/repo>'
```

`sbx` runs the command on the host from a fresh temporary directory, so both paths must be absolute and outside any writable sandbox mount (ADR-0003).

How it works:

1. Reads the App ID from `%USERPROFILE%\.agent-sandboxes\config.json` (`{ "appId": 123, "appSlug": "<your-app>", "botUserId": 456 }`) and the private key from `%USERPROFILE%\.agent-sandboxes\private-key.pem`.
2. Signs a short-lived RS256 App JWT with Node's built-in crypto.
3. Finds the App's installation for the repo (`GET /repos/<owner>/<repo>/installation`).
4. Requests an installation token restricted to that one repo (`POST /app/installations/<id>/access_tokens` with `repositories: [<repo>]`). The token expires after 1 hour.

Output: stdout carries the token and nothing else (no trailing newline), because `sbx` uses stdout as the secret. Errors go to stderr with a non-zero exit code. The private key and the JWT are never printed.

Common errors:

- `missing ...config.json` or `missing ...private-key.pem`: the App config isn't in the profile directory.
- `the GitHub App is not installed on <owner/repo>`: install the App on that repo first.

## `check-repo <owner/repo>`

Reports, per [repo requirement](repo-requirements.md), whether the repo is safe for an agent that merges on green CI:

```
node C:\path\to\agent-sandboxes\bin\agent-sandboxes.js check-repo karu31/agent-sandboxes
WARN default branch ruleset requires code-owner review and status checks: no active ruleset on main requires code-owner review
WARN .github/ is owned by @karu31 in CODEOWNERS: no CODEOWNERS file on main
PASS the GitHub App is not a ruleset bypass actor
PASS no repository secrets
PASS environment secrets are restricted to the default branch
WARN no self-hosted runners reachable from agent PRs: the repo can use self-hosted runners my-runner
3 of 6 requirements met
See docs/repo-requirements.md for why each requirement matters and how to meet it.
```

`docs/repo-requirements.md` lists each requirement, why it matters, how to meet it and exactly what `check-repo` looks at. It only reads the repo, and it only warns: the exit code is 0 whatever the result, and non-zero only when the check itself can't run (bad credentials, no access to the repo, an API or network error), with the error on stderr.

It runs as the owner, not as the App: reading rulesets' bypass actors, secrets and runners needs admin access to the repo. The token comes from `GH_TOKEN` or `GITHUB_TOKEN` if set, else from the owner's signed-in GitHub CLI (`gh auth token`, so `gh auth login` once on the host). It's only sent to the GitHub API, never printed. The App ID, to recognize the App among bypass actors, comes from `config.json` in the App config directory, as for `mint-token`.

## `new-sandbox <owner/repo> [--stack <kit>] [--memory <size>] [--cpus <n>]`

Checks the repo, creates its persistent sandbox and prints the SSH host to attach an IDE to:

```
node C:\path\to\agent-sandboxes\bin\agent-sandboxes.js new-sandbox karu31/sandbox-fixture
Checking karu31/sandbox-fixture against the repo requirements:
WARN default branch ruleset requires code-owner review and status checks: no active ruleset applies to main
...
Sandbox sandbox-fixture is ready, with karu31/sandbox-fixture cloned in /home/agent/workspace.
SSH host: sandbox-fixture.sbx
```

The sandbox is named after the repo (lowercase, other characters turned into `-`). Step by step:

1. Mints a token for the repo, as `mint-token` does, and discards it. If that fails, it stops with `mint-token`'s error and creates nothing. Then it runs `check-repo <owner/repo>` and prints its report. The report never blocks: unmet requirements are only shown, and if the check itself can't run, the error goes to stderr and creation goes on.
2. Checks the global sbx network policy (`sbx policy ls --json`). Local sbx policy is global, not per sandbox, so it runs `sbx policy init balanced` when no policy exists yet, and stops if the policy is another preset. With `--stack <kit>`, it also allows the destinations listed in `kits/<kit>/network-allow.txt` that the global policy doesn't allow yet (`sbx policy allow network <host:port>,...`).
3. Creates a mountless sandbox from the stock `claude` agent with the `base` kit, plus `kits/<kit>` when `--stack <kit>` is given: `sbx create --name <name> --skills=off [--memory <size>] [--cpus <n>] claude --kit <kits\base> [--kit <kits\<kit>>]`. There's no workspace path, and `--skills=off` opts out of the host skills folder sbx shares with every sandbox by default, so no host folder is mounted.
4. Sets a `github` secret scoped to that sandbox whose value comes from `mint-token <owner/repo>`, with absolute, quoted paths to `node` and this CLI (ADR-0003).
5. Sets git's `user.name` and `user.email` in the sandbox to the `<your-app>[bot]` App identity, and merges [your Claude settings](setup.md#your-claude-settings) (`kits/base/user-settings.json`, empty by default) into the sandbox's `~/.claude/settings.json`, keeping the stock hooks and status line.
6. Clones `https://github.com/<owner>/<repo>.git` into `/home/agent/workspace`.
7. Installs the Claude plugins the repo enables in `.claude/settings.json`, if any, because Claude doesn't install them itself: it registers the marketplaces (`CLAUDE_CODE_SYNC_PLUGIN_INSTALL=1 claude -p /usage`, which calls no model), then runs `claude plugin install <plugin>@<marketplace> --scope project` for each. A plugin that can't be installed is reported on stderr, and the sandbox is still ready. See [Claude plugins](setup.md#claude-plugins) for how to add, update and remove them.
8. Runs the repo's [setup steps](#setup-ownerrepo), if it has any, and adds `Setup finished: <steps>` to the output. If one fails, the sandbox is kept and the exit code is 1: fix the problem and run `setup <owner/repo>`.

`--memory` and `--cpus` limit what the sandbox can use, and are passed to `sbx create` as they are:

| Option | Value | Default (sbx's) |
| --- | --- | --- |
| `--memory <size>` | A size with a unit, in binary units: `512m`, `8g`. At least 512 MiB, at most the host's memory. | 50% of the host's memory, at most 32 GiB |
| `--cpus <n>` | A whole number, at most the host's CPUs. `0` means all of them. | All host CPUs |

A malformed value is rejected before anything else runs; sbx rejects one outside its limits before it creates the sandbox. Either way, no sandbox is left behind. The defaults apply to each sandbox separately, so several sandboxes can together be allowed more than the host has: see [Sizing sandboxes](setup.md#sizing-sandboxes) in the setup guide.

If step 4, 5 or 6 fails, remove the sandbox (`sbx stop <name>`, then `sbx rm <name>`) and run the command again. To rebuild a sandbox from the templates, do the same: `sbx stop <name>`, `sbx rm <name>`, then `new-sandbox`.

Requirements (the [setup guide](setup.md) walks through each):

- The GitHub App is installed on the repo. A missing installation fails at step 1, before anything is created.
- Run the CLI from a clone on the Windows filesystem (for example `C:\src\agent-sandboxes`). sbx builds kits from the kit directories, and builds from `\\wsl.localhost\...` paths fail with `failed to xattr ... input/output error`. The clone must stay in place: every sandbox's `github` secret runs `mint-token` from it.
- Claude auth needs nothing per sandbox (ADR-0001). Run `/login` once inside any sandbox: sbx keeps the OAuth login host-side as the global `anthropic` secret (`sbx secret ls` shows `(oauth configured)`), and every sandbox, including new ones, starts signed in.
- The owner's GitHub CLI is signed in on the host (`gh auth login`), for the repo check; without it, the check is skipped with an error and the sandbox is still created.
- Attaching over SSH (`ssh <name>.sbx`, or an IDE's remote SSH) relies on the sbx SSH integration in `~/.ssh/config` (`sbx setup ssh`).

## `setup <owner/repo>`

Runs the repo's setup steps in its existing sandbox, to get it ready to run its tests. `new-sandbox` already does this once after cloning; use `setup` to retry after a failure, after changing the steps, or to bring services back after a restart:

```
node C:\path\to\agent-sandboxes\bin\agent-sandboxes.js setup karu31/sandbox-fixture
Setup finished in sandbox-fixture: node, dependencies, browser, services
```

The steps come from the first of these files that exists:

1. The owner's, on the host: `%USERPROFILE%\.agent-sandboxes\setup\<owner>\<repo>.json`. For a repo that can't or shouldn't carry the file, or to replace its steps.
2. The repo's: `.agent-sandboxes/setup.json`, read from the sandbox's work tree as it is now, so you can try a change before committing it.

Both have the same format ([`fixture/.agent-sandboxes/setup.json`](../fixture/.agent-sandboxes/setup.json) is a full example for `node-web`):

```json
{
  "steps": [
    { "name": "dependencies", "run": "pnpm install --frozen-lockfile" },
    { "name": "services", "run": "docker compose up --detach --wait" }
  ]
}
```

- Each `run` is a bash script (`bash -eo pipefail -c`), run as the `agent` user in `/home/agent/workspace` inside the sandbox, never on the host. Each step gets its own shell, so `cd` and `export` don't carry over to the next one, and no input, so a step can't prompt.
- Steps run in order and stop at the first failure. The error names the step (`setup step "services" failed`), the exit code is 1 and the sandbox is kept.
- A rerun starts from the first step, so write steps that can run twice (`docker compose up`, not `docker run --name`).
- Don't put secrets in either file: the commands run where the agent can read them.

`setup` first checks that the sandbox's clone is `<owner/repo>`, because sandbox names leave out the owner. With neither file, `new-sandbox` stops after cloning, and `setup` fails and names both places. Step output goes to stderr.

## `selftest [--repo <owner/repo>] [--ref <branch>]`

Proves the kits end to end against the fixture app (`fixture/`, published as [`karu31/sandbox-fixture`](https://github.com/karu31/sandbox-fixture)).

Your GitHub App can't be installed on that repo, so fork it, install your App on the fork and pass it with `--repo`:

```
node C:\path\to\agent-sandboxes\bin\agent-sandboxes.js selftest --repo <you>/sandbox-fixture
PASS create sandbox
PASS install
PASS compose up
PASS vitest
PASS playwright
selftest passed
```

1. Creates the `sandbox-fixture-selftest` sandbox for the `--repo` repo (`karu31/sandbox-fixture` by default) with `base` + `node-web`, the same way `new-sandbox --stack node-web` does (policy, kits, scoped token, bot identity, clone). `--ref <branch>` then checks out that fixture branch, to test fixture changes before they're merged.
2. Runs each check in `/home/agent/workspace` with `sbx exec`:
   - `install`: `mise install`, `pnpm install --frozen-lockfile`, `pnpm exec playwright install chromium`;
   - `compose up`: `docker compose up --detach --wait` (Postgres);
   - `vitest`: `pnpm test` (needs `install` and `compose up`);
   - `playwright`: `pnpm e2e` (needs `install`).

   A check whose prerequisites failed is reported as `SKIP`.
3. Removes the sandbox (if it exists), whatever happened, then prints the summary on stdout. The exit code is 0 only when every check passed and the sandbox was removed. The sbx and check output goes to stderr.

It has the same requirements as `new-sandbox`, and takes about 3 minutes once the kits are cached (installing the Playwright OS packages at creation is most of it).

## `apply-workflow-patch <owner/repo> <pr>`

The owner's step in the [workflow-change protocol](repo-requirements.md#workflow-changes). The App can't push `.github/workflows/` changes, so an agent puts them in its PR body as a diff, in one fenced block opened with ```` ```diff workflow-patch ````. Read the diff in the PR, then:

```
node C:\path\to\agent-sandboxes\bin\agent-sandboxes.js apply-workflow-patch karu31/sandbox-fixture 4
Pushed 8e3adce... to agent/add-lint of karu31/sandbox-fixture with the workflow patch from #4, and commented on the PR.
```

Step by step:

1. Reads the PR as the owner. It must be open and its branch must be in the repo itself: PRs from forks are refused.
2. Extracts the diff from the PR body's one `diff workflow-patch` block, and refuses the whole patch if git reads any path in it outside `.github/workflows/` (renames out of it, `..`, other `.github/` files).
3. Clones the PR branch into a temporary directory, checks that it's still at the PR's head commit, and applies the diff with `git apply --index`.
4. Commits it as the owner (`ci: apply the workflow patch from #<pr>`, author and committer `<id>+<login>@users.noreply.github.com`), pushes it to the PR branch, and comments on the PR with the new commit. The push triggers CI on the new workflow, and the PR then goes through review and merge as usual. The temporary clone is deleted.

Errors, each with exit 1 and nothing pushed: no `diff workflow-patch` block (or more than one), a block that isn't a diff, paths outside `.github/workflows/`, a diff that doesn't apply to the branch (or is already applied), a PR from a fork, a closed PR, and a branch that moved while the command ran (run it again).

It uses the owner's credentials like `check-repo` (`GH_TOKEN`, `GITHUB_TOKEN`, else `gh auth token`), for both the API and git. The token needs the `workflow` scope, which `gh auth login` grants by default (`gh auth status` lists it). Git gets the token only through its environment, and any configured credential helper is switched off for these git commands, so it can't prompt or use another account. Host git and network access to GitHub are required.

## `sync-toolchain <name> [--dry-run]`

Keeps tool versions the same across several of your repos, with one place to change them (ADR-0005). A toolchain is two files in `%USERPROFILE%\.agent-sandboxes\toolchains\`:

- `<name>.env`: the versions. Only comments and plain `NAME=value` lines are accepted, because install scripts source the file.

  ```sh
  # Godot_v<version>-stable_linux.x86_64.zip
  GODOT_VERSION=4.8
  GODOT_SHA256=df6cc1aa1dab73ae61bfe9607a4cbcd8e9d8312f1c2792bc7234c2c3bb3b8893
  ```

- `<name>.repos.txt`: the repos that share them, one `<owner/repo>` per line.

Each of those repos has a copy of the versions at its root, `toolchain.env`, that its install script reads. The command opens a PR in every repo whose copy differs:

```
node C:\path\to\agent-sandboxes\bin\agent-sandboxes.js sync-toolchain godot
PR   acme/platformer: opened https://github.com/acme/platformer/pull/12 (GODOT_VERSION 4.7.2 -> 4.8)
OK   acme/puzzle: up to date
```

To change a version:

1. Change it and its SHA-256 in `<name>.env`. GitHub gives a release asset's digest: `gh api repos/<owner>/<repo>/releases/tags/<tag> --jq '.assets[] | .name + " " + .digest'`.
2. Run `sync-toolchain <name>`. `--dry-run` only says what it would do.
3. Merge each repo's PR when its CI passes. If the new version needs other changes in a repo, push them to the PR's branch, `chore/sync-<name>-toolchain`.

| Report | Meaning |
| --- | --- |
| `PR` | It opened a PR, or added a commit to the open one because the versions changed again. |
| `OPEN` | The open PR already has these versions. |
| `OK` | The repo's default branch already has them. |
| `SKIP` | The repo has no `toolchain.env` on its default branch, so it isn't taking part yet. |
| `FAIL` | Something went wrong in that repo. The others still get their PR, and the exit code is 1. One cause is a leftover `chore/sync-<name>-toolchain` branch without an open PR: delete it first. |

To add a repo, make its install script source `toolchain.env`, commit a copy of `<name>.env` as `toolchain.env` at its root, and add the repo to `<name>.repos.txt`. Pin a tool that only one repo uses in that repo instead. If agents shouldn't change the versions on their own, own `/toolchain.env` in the repo's CODEOWNERS.

It runs as the owner, with the same credentials as `check-repo`, and needs write access to each repo.

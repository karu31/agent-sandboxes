# Setup guide

How to set up agent-sandboxes on a Windows 11 machine from nothing, onboard a repo and work in its sandbox. The one-time setup is sections 1 to 6. Sections 7 to 10 are per repo or day to day.

Everything here runs on the **Windows host**, in PowerShell, unless a step says it runs inside a sandbox. The sandboxes don't need WSL or Docker Desktop. If you work from WSL, the same commands work through interop (`sbx.exe`, `node.exe`, `gh.exe`, `ssh.exe`), but the agent-sandboxes clone must still be on the Windows filesystem (section 4).

What you end up with:

- `sbx` (Docker Sandboxes) running one microVM per repo, on the `balanced` network policy.
- A private GitHub App whose tokens `sbx` injects into each sandbox, each token scoped to that sandbox's repo and valid for 1 hour.
- Your Claude subscription signed in once, for every sandbox, with the token kept on the host.
- The host CLI (`bin/agent-sandboxes.js`) to create sandboxes and check repos. The [CLI reference](cli.md) documents each command.

## 1. Windows prerequisites

1. **Windows Hypervisor Platform.** `sbx` runs each sandbox in a microVM through it. In an admin PowerShell:

   ```powershell
   Enable-WindowsOptionalFeature -Online -FeatureName HypervisorPlatform -All
   ```

   Then reboot. (Or tick **Windows Hypervisor Platform** in **Turn Windows features on or off**.)
2. **Tools**, with winget (a normal PowerShell is fine):

   ```powershell
   winget install --id OpenJS.NodeJS.LTS
   winget install --id GitHub.cli
   winget install --id Git.Git
   winget install --id Docker.sbx
   ```

   Open a new terminal so `PATH` picks them up, then check that each one answers: `node --version` (22 or later), `gh --version`, `git --version`, `sbx version`.

   Git is needed to clone this repo and by `apply-workflow-patch`. An SSH client ships with Windows (`ssh`, Windows OpenSSH), and is what you attach with in section 9.
3. **GitHub CLI as you.** `check-repo`, `new-sandbox` (which runs `check-repo`) and `apply-workflow-patch` act with your own GitHub account:

   ```powershell
   gh auth login
   gh auth status
   ```

   `gh auth status` must list the `workflow` scope among the token scopes (`gh auth login` grants it by default; if it's missing, `gh auth refresh -s workflow`). `apply-workflow-patch` needs it to push workflow files. These commands use `GH_TOKEN` or `GITHUB_TOKEN` instead when either is set.

## 2. sbx

1. **Sign in to Docker:** `sbx login`.
2. **Daemon:** `sbx` doesn't start its daemon on its own after a reboot. Start it after every reboot, before any other `sbx` command:

   ```powershell
   sbx daemon start
   sbx daemon status
   ```
3. **Network policy:** sandboxes need a global network policy, and local sbx policy is global, not per sandbox. Start from the `balanced` preset:

   ```powershell
   sbx policy init balanced
   ```

   `new-sandbox` runs this itself when no policy exists yet, and stops if the global policy is another preset (`sbx policy reset`, then `sbx policy init balanced`, fixes that). Stack kits may need a few destinations beyond `balanced`: `new-sandbox --stack <kit>` adds the ones listed in `kits/<kit>/network-allow.txt` as global allow rules (for `node-web`, `playwright.download.prss.microsoft.com:443`; for `godot`, `codeberg.org:443`). See them with `sbx policy ls`.
4. **SSH integration**, to attach an IDE or a terminal to a sandbox (section 9):

   ```powershell
   sbx setup ssh
   ```

   It adds a managed block to `%USERPROFILE%\.ssh\config` that includes sbx's own SSH config, so `ssh <name>.sbx` reaches the sandbox `<name>`. Only clients that read the Windows SSH config get it: Windows OpenSSH, and IDEs that use it. WSL's `ssh` reads `~/.ssh/config` in WSL, so from WSL use `ssh.exe`.

Don't use `sbx run` to create sandboxes for this setup: it mounts the current directory into the sandbox (from `C:\Windows\System32`, it mounts system32). `new-sandbox` creates mountless sandboxes.

## 3. The GitHub App

All sandboxes share one private GitHub App, so agent commits and PRs come from a bot (`<your-app>[bot]`) you can tell apart from yourself, and each sandbox gets a token for its own repo only. A machine-user account isn't used because fine-grained tokens can't reach repos as an outside collaborator.

1. On GitHub: **Settings > Developer settings > GitHub Apps > New GitHub App**.
2. Fill in:
   - **GitHub App name:** one of your own. App names are unique across GitHub. This guide writes it as `<your-app>`.
   - **Homepage URL:** any URL, for example this repo's.
   - **Webhook:** untick **Active**. The App needs no webhook and no events.
   - **Repository permissions**, exactly these, and nothing else:

     | Permission | Access |
     | --- | --- |
     | Contents | Read and write |
     | Pull requests | Read and write |
     | Issues | Read and write |
     | Checks | Read-only |
     | Actions | Read-only |
     | Commit statuses | Read-only |
     | Metadata | Read-only (mandatory) |

     In particular, no **Workflows**, **Administration**, **Secrets** or **Environments**, and no organization or account permissions. These permissions are the boundary [the repo requirements](repo-requirements.md) rely on: without Workflows, GitHub rejects any push from the App that changes `.github/workflows/`, which is what the [workflow-change protocol](repo-requirements.md#workflow-changes) builds on.
   - **Where can this GitHub App be installed?** **Only on this account**.
3. Create it, and note the **App ID** on its settings page.
4. On the same page, **Private keys > Generate a private key**. The browser downloads a `.pem` file: move it in the next section.

Note the App's slug too, the last part of its URL (`https://github.com/apps/<your-app>`), and its bot's user ID, which `gh api "users/<your-app>[bot]" --jq .id` prints. `new-sandbox` uses both to set git's identity in each sandbox to the bot (`<your-app>[bot]`, `<bot user ID>+<your-app>[bot]@users.noreply.github.com`).

## 4. Key, config and the CLI clone

1. **App key and config.** Create `%USERPROFILE%\.agent-sandboxes\` and put two files in it:
   - `private-key.pem`: the private key you downloaded, renamed.
   - `config.json`: the App ID and the bot's user ID, as numbers, and the App's slug (section 3):

     ```json
     { "appId": 123456, "appSlug": "<your-app>", "botUserId": 123456789 }
     ```

     Other fields (an `installationId`, for example) are ignored: the CLI finds the App's installation per repo.

   The key stays on the host, outside any repo and any sandbox: sbx runs `mint-token` on the host and only the short-lived token reaches the sandbox's proxy. Nothing else needs the key, so keep only this copy (and a backup somewhere safe, or generate a new key later and delete the old one on the App page).
2. **Clone this repo on the Windows filesystem**, and leave it there:

   ```powershell
   git clone https://github.com/karu31/agent-sandboxes.git C:\src\agent-sandboxes
   ```

   - It must be on a Windows drive (`C:\...`), not in WSL: sbx builds the kits from the clone's `kits\` directories, and builds from `\\wsl.localhost\...` paths fail with `failed to xattr ... input/output error`.
   - It must stay where it is: each sandbox's `github` secret runs `node C:\src\agent-sandboxes\bin\agent-sandboxes.js mint-token <owner/repo>` from it every time the token is refreshed. If you move it, recreate the sandboxes (section 10).

   Run the CLI with the absolute path to its entry point, from any directory. The rest of this guide shortens it to `agent-sandboxes`:

   ```powershell
   node C:\src\agent-sandboxes\bin\agent-sandboxes.js <command> [args]
   ```

   (A PowerShell function makes the short form real: `function agent-sandboxes { node C:\src\agent-sandboxes\bin\agent-sandboxes.js @args }` in your `$PROFILE`.)
3. **Check the key** once the App is installed on a repo (section 6): `agent-sandboxes mint-token <owner/repo> > $null` exits 0 with no output when the config, the key and the installation are right. Don't print the token itself.

## 5. Claude auth

Your Claude subscription signs in once, for every sandbox (ADR-0001):

1. Create a first sandbox (section 7), then start Claude in it: `ssh <name>.sbx`, then `claude` (or `sbx exec -it <name> claude`).
2. Run `/login` and sign in with your Claude account in the browser.
3. Check on the host: `sbx secret ls` shows the global `anthropic` secret as `(oauth configured)`.

sbx keeps the OAuth tokens on the host as that global secret and injects them through its proxy: inside the VM, `~/.claude/.credentials.json` only holds placeholders. Every sandbox, including ones created later, starts signed in, and the login survives sandbox restarts. If the session is ever revoked, `/login` in any one sandbox fixes it for all of them. `new-sandbox` does nothing for Claude auth.

Don't use `claude setup-token` with `sbx secret set anthropic`: sbx treats that secret as an API key, and every request fails with `401 invalid x-api-key`.

## 6. Installing the App on a repo

Each repo an agent works on needs the App installed on it, with access to that repo only:

1. Open the App's page (**Settings > Developer settings > GitHub Apps > <your-app> > Install App**, or `https://github.com/apps/<your-app>`), then **Configure** next to your account.
2. Under **Repository access**, keep **Only select repositories** and add the repo. Never pick **All repositories**.
3. Save.

The token for each sandbox is minted for its one repo anyway, but keeping the installation to the repos you've onboarded limits what a leaked App key could reach.

Before an agent merges anything there, make the repo meet the [repo requirements](repo-requirements.md): a ruleset on the default branch with code-owner review and required status checks, `.github/` owned by you in CODEOWNERS, the App not a bypass actor, no repository secrets, environment secrets restricted to the default branch, and no self-hosted runners reachable from agent PRs. `agent-sandboxes check-repo <owner/repo>` reports which ones the repo meets. Also add the [agent-instructions section](repo-requirements.md#what-a-target-repos-agent-instructions-should-say) on workflow changes to the repo's `AGENTS.md` or `CLAUDE.md`. These are changes to the repo itself: the templates never make them.

## 7. Onboarding a repo with `new-sandbox`

```powershell
agent-sandboxes new-sandbox <owner/repo> [--stack <kit>] [--memory <size>] [--cpus <n>]
```

For a Node web app, add `--stack node-web`. For a Godot 4 game, add `--stack godot`. Without `--stack`, the sandbox gets only the `base` kit. `--memory` and `--cpus` limit the sandbox's resources ([below](#sizing-sandboxes)). For example:

```
> agent-sandboxes new-sandbox karu31/sandbox-fixture
Checking karu31/sandbox-fixture against the repo requirements:
WARN default branch ruleset requires code-owner review and status checks: no active ruleset applies to main
WARN .github/ is owned by @karu31 in CODEOWNERS: no CODEOWNERS file on main
PASS the GitHub App is not a ruleset bypass actor
PASS no repository secrets
PASS environment secrets are restricted to the default branch
PASS no self-hosted runners reachable from agent PRs
4 of 6 requirements met
See docs/repo-requirements.md for why each requirement matters and how to meet it.

Sandbox sandbox-fixture is ready, with karu31/sandbox-fixture cloned in /home/agent/workspace.
SSH host: sandbox-fixture.sbx
```

In order, it:

1. Checks that the App can get a token for the repo, and stops with the reason if it can't. Then runs `check-repo` and prints the report, which only warns: it never stops the sandbox from being created.
2. Makes sure the global network policy is `balanced`, and adds the stack kit's extra destinations.
3. Creates a persistent, mountless sandbox named after the repo, from sbx's stock `claude` agent with the `base` kit (and the stack kit). No host folder is mounted, including the skills folder sbx shares by default (`sbx skills`).
4. Sets the sandbox's `github` secret to run `mint-token <owner/repo>` on the host, so `git` and `gh` in the sandbox get a token for that repo only, refreshed before it expires.
5. Sets git's identity in the sandbox to the App bot, and merges `kits/base/user-settings.json` into the sandbox's `~/.claude/settings.json` ([below](#your-claude-settings)).
6. Clones the repo into `/home/agent/workspace`.
7. Installs the Claude plugins the repo enables ([below](#claude-plugins)).
8. Runs the repo's setup steps, if any are defined (below).

The first run, and the first run after a kit changes, also builds the kits: sbx starts an `sbx-kit-builder` sandbox for that and caches the result, so it takes longer. Once the kits are cached, creating a sandbox takes about 15 seconds with `base` alone, and about 2 more minutes with `node-web`, which installs Playwright's OS packages, or about 40 more seconds with `godot`. Progress goes to stderr.

If it fails before the clone is done, it says the sandbox is incomplete: remove the sandbox (`sbx stop <name>`, then `sbx rm <name>`), fix the cause, and run it again. The common causes:

| Error | Fix |
| --- | --- |
| `the GitHub App is not installed on <owner/repo>` (no sandbox was created) | Install the App on the repo (section 6). |
| `missing ...config.json` or `missing ...private-key.pem` (no sandbox was created) | Section 4. |
| `failed to xattr ... input/output error` | Run the CLI from a clone on `C:\`, not from WSL (section 4). |
| `the global sbx network policy is not the balanced preset` | `sbx policy reset`, then `sbx policy init balanced`. |
| `check-repo could not run: no GitHub credentials for the owner` (the sandbox is still created) | `gh auth login` on Windows (section 1). |
| `could not install the Claude plugin ...` (the sandbox is still created) | Check the plugin and marketplace names in the repo's `.claude/settings.json`, then follow **Add** in [Claude plugins](#claude-plugins). |
| `sbx` can't connect to its daemon | `sbx daemon start`. |
| `invalid memory ...` or `cpus ... exceeds the number of available CPUs` from sbx (no sandbox was created) | Pick a value within the host's limits (below). |

### Sizing sandboxes

By default, sbx lets each sandbox use up to 50% of the host's memory (at most 32 GiB) and all host CPUs. That suits one sandbox at a time. The limits apply to each sandbox separately, so three running sandboxes may together use up to 150% of the host's memory. If you run several, set both options:

```powershell
agent-sandboxes new-sandbox <owner/repo> --memory 8g --cpus 4
```

- **`--memory <size>`** takes a size with a unit (`512m`, `8g`), from 512 MiB up to the host's memory. sbx warns above 75% of it.
- **`--cpus <n>`** takes a whole number up to the host's CPUs; `0` means all of them.

What to consider:

- **Memory first.** Keep the total of the sandboxes you run at the same time below the host's memory, leaving room for Windows, your IDE and WSL if you use it. On a 32 GiB machine, for example, two sandboxes at `8g` leave 16 GiB. CPUs can safely add up to more than the host has: busy sandboxes then only slow each other down.
- **Count everything that runs in the sandbox.** The limit covers Claude sessions, dev servers, browsers and the repo's Docker Compose services together. If it's too low, processes in the sandbox get killed for lack of memory.
- **Only running sandboxes count.** `sbx stop <name>` frees a sandbox's memory and CPUs and keeps its files.
- **The limits are set at creation.** To change them, recreate the sandbox (section 10). Recreating it without the options goes back to sbx's defaults.

### Setup steps

To have `new-sandbox` also install dependencies, download browsers and start services, so the repo's tests can run right away, define the repo's setup steps in one of:

- `.agent-sandboxes/setup.json` in the repo, on its default branch.
- `%USERPROFILE%\.agent-sandboxes\setup\<owner>\<repo>.json` on the host, which wins over the repo's file.

For a Node web app with a `compose.yaml`, in a sandbox created with `--stack node-web` (which brings `mise` and Playwright's OS packages):

```json
{
  "steps": [
    { "name": "node", "run": "mise install" },
    { "name": "dependencies", "run": "pnpm install --frozen-lockfile" },
    { "name": "browser", "run": "pnpm exec playwright install chromium" },
    { "name": "services", "run": "docker compose up --detach --wait" }
  ]
}
```

The steps run inside the sandbox, in order. If one fails, the error names it and the sandbox is kept: fix the problem (in the sandbox over SSH, or in the host file), then run `agent-sandboxes setup <owner/repo>`, which runs all the steps again. There's no need to recreate the sandbox, unless a step needs a stack kit it was created without. The [CLI reference](cli.md#setup-ownerrepo) has the details.

### Your Claude settings

`kits/base/user-settings.json` is empty by default. To start every new sandbox with your own Claude Code preferences, put them there, in the format of `~/.claude/settings.json`:

```json
{
  "theme": "dark",
  "permissions": { "deny": ["NotebookEdit"] }
}
```

They're added to the settings sbx ships, and win where both set the same key. Leave out `hooks` and `statusLine` to keep sbx's. Existing sandboxes don't change. The file is tracked by git, so don't commit your preferences to a public fork, and never put secrets in it.

### Claude plugins

The `base` kit ships no plugins. You choose them per repo, in the `.claude/settings.json` on its default branch, and `new-sandbox` installs them. For example, for the skills of `mattpocock-skills`:

```json
{
  "enabledPlugins": {
    "mattpocock-skills@claude-plugins-official": true
  }
}
```

The official marketplace (`claude-plugins-official`) needs nothing else. For any other, declare it in the same file:

```json
{
  "extraKnownMarketplaces": {
    "anthropic-agent-skills": { "source": { "source": "github", "repo": "anthropics/skills" } }
  },
  "enabledPlugins": {
    "example-skills@anthropic-agent-skills": true
  }
}
```

Plugins are downloaded inside the sandbox. Nothing is copied from your own Claude setup on the host, so a plugin you only enabled in your user settings isn't there. The marketplace and the plugin must be reachable from the sandbox: public, on a host the network policy allows.

A change to the settings reaches new sandboxes by itself. In a sandbox that already exists, get the change into the clone (`git pull`), run these in `~/workspace`, then restart Claude:

- **Add:** enable the plugin in the settings, then:

  ```sh
  CLAUDE_CODE_SYNC_PLUGIN_INSTALL=1 claude -p /usage   # registers the marketplaces
  claude plugin install <plugin>@<marketplace> --scope project
  ```

- **Update:** a new sandbox gets the marketplace's current version. In an existing one:

  ```sh
  claude plugin marketplace update <marketplace>
  claude plugin update <plugin>@<marketplace> --scope project
  ```

- **Remove:** delete the plugin from `enabledPlugins`. Once the clone has the change, the plugin is off in new Claude sessions, with nothing to run. (`claude plugin uninstall` also edits the repo's settings file.)

`claude plugin list` shows what's installed and whether it's on. A plugin can run hooks and commands as the agent, so only enable ones you trust. To keep the choice yours, own `/.claude/` in CODEOWNERS next to `/.github/` ([requirement 2](repo-requirements.md#2-github-is-owned-by-the-owner-in-codeowners)): otherwise an agent can merge a change to it.

## 8. Working in the sandbox

- **Claude:** in a terminal in the sandbox (`ssh <name>.sbx`), `cd ~/workspace` and run `claude`. Permission prompts are skipped (`bypassPermissions`, enforced by root-owned managed settings), so Claude doesn't stop to ask before running tools, except for `ask` rules a repo's own settings define.
- **Without SSH:** `sbx exec -it <name> claude` starts the same interactive session from the host, in `/home/agent/workspace`. `sbx exec <name> claude -p "<task>"` runs one task headless and prints the reply.
- **git and gh** work as the bot, with no token in the VM: the sbx proxy injects it. The agent can push branches, open PRs and merge them where the ruleset allows; it can't push `.github/workflows/` changes, change settings or read secrets.
- **Parallel work:** run several Claude sessions in separate git worktrees of the clone (`git worktree add ../<task> -b <branch>`), one per task, in the same sandbox.
- **What persists:** the sandbox keeps the clone, dependencies, Claude history and git state across `sbx stop` and restarts. `sbx ls` lists sandboxes; `sbx stop <name>` stops one; any `sbx exec` or `ssh` starts it again.
- **Idle stop:** sbx stops a sandbox within about a minute of its last connection closing, even if a `tmux` session or a background process is still running in it. To leave work running with nothing connected, run `sbx run --detach --name <name>` on the host, once per sandbox, before or while you work. `sbx ls` then shows `running (detached)`, and the sandbox keeps that setting after `sbx stop`. It also keeps using its memory until you stop it.
- **Safety nets** (both in the [`base` kit](kits.md)): a destructive-command blocker stops commands like `git reset --hard` or `rm -rf ~` and tells Claude to ask you with the exact command. If you agree, run it yourself in an SSH terminal, where no Claude hook applies. A work-tree snapshot after every Claude turn saves uncommitted changes under `refs/snapshots/`; `git stash apply --index refs/snapshots/<timestamp>` restores one.
- **Workflow changes** go through you: the agent puts the diff in its PR body and you run `agent-sandboxes apply-workflow-patch <owner/repo> <pr>` ([protocol](repo-requirements.md#workflow-changes)).

## 9. Attaching an IDE over SSH

`new-sandbox` prints the SSH host, `<name>.sbx`. With `sbx setup ssh` done (section 2):

- **Terminal:** `ssh <name>.sbx` (from WSL, `ssh.exe <name>.sbx`). You're the `agent` user; the repo is in `~/workspace`.
- **VS Code:** install the **Remote - SSH** extension, run **Remote-SSH: Connect to Host...**, pick or type `<name>.sbx`, and open the folder `/home/agent/workspace`. Other IDEs with remote SSH support (JetBrains Gateway, Zed, Cursor) connect the same way, as long as they use the Windows SSH config.

The connection starts the sandbox if it's stopped. You and the agent work on the same files: commit or stash before you let Claude loose on a tree you're editing.

### Orca

[Orca](https://orca.dev) runs agents in parallel, each in its own git worktree. On Windows it connects to the sandbox over SSH, with no WSL. Tested with Orca 1.4.310 and sbx v0.56.0.

**Connect, once per sandbox:**

1. Orca imports `Host` entries from your SSH config, but `sbx setup ssh` writes a `Match` rule, which it skips. Add an entry for the sandbox to `%USERPROFILE%\.ssh\config`, outside the block sbx manages:

   ```
   Host <name>.sbx
       HostName <name>.sbx
   ```

   sbx's rule still supplies the rest. Check it with `ssh <name>.sbx`.
2. Keep the sandbox running when Orca isn't connected (section 8):

   ```powershell
   sbx run --detach --name <name>
   ```
3. In Orca, click **Add project** (the **+** next to **Projects**), open the host menu (**Local Windows**) and click **Connect** next to `<name>.sbx`. If it isn't listed, restart Orca. The first connection takes up to a minute, because Orca installs its own server in the sandbox (`~/.orca-remote`).
4. With `<name>.sbx` as the host, choose **Browse folder...**, open `workspace`, and click **Add Git Project** for `/home/agent/workspace`. The project is named `workspace`, with the sandbox's name as a badge.

**Work:** create one worktree per task in that project and start Claude in it, as a chat or in a terminal. Orca puts the worktrees in `/home/agent/orca/workspaces/workspace/<task>`, inside the sandbox. Claude there is already signed in, and the managed settings, the blocker and the snapshot hook apply as in any other session. One sandbox is enough for several tasks.

**Closing Orca:**

- **Quit** leaves agents running, and Orca reattaches to them when you open it again. That relies on step 2: without it, sbx stops the sandbox soon after Orca disconnects, and the agents with it.
- **Quit Completely** ends Orca's terminal sessions and the agents in them. Orca warns that sessions on remote hosts may keep running, so don't count on either.
- `sbx stop` and a host restart end the agents running in the sandbox.

## 10. Recreating a sandbox

The sandbox is disposable: the kits and `new-sandbox` are the source of truth. To rebuild one, for example after pulling template changes into `C:\src\agent-sandboxes`:

1. **Push anything you want to keep.** Removing the sandbox deletes everything in it: unpushed branches and commits, uncommitted work, `refs/snapshots/`, installed dependencies and Claude's history for it.
2. Remove it, then create it again:

   ```powershell
   sbx stop <name>
   sbx rm <name>
   agent-sandboxes new-sandbox <owner/repo> [--stack <kit>] [--memory <size>] [--cpus <n>]
   ```

`sbx rm` refuses a running sandbox and asks you to confirm; `sbx rm --force <name>` skips both, for scripts. The sandbox's `github` secret goes with it, and `new-sandbox` sets a new one. Claude stays signed in (the login is global). After changing the kits, run `agent-sandboxes selftest --repo <you>/sandbox-fixture` ([your fork](cli.md#selftest---repo-ownerrepo---ref-branch)) to check them end to end against the fixture app before rebuilding the sandboxes you use.

## Keeping it running

- **After a reboot:** `sbx daemon start`, then bring services back (next point).
- **Services after a sandbox or host restart:** a stopped sandbox keeps its containers but doesn't run them, and a host reboot stops every sandbox. Docker itself starts again with the sandbox, on the next `sbx exec`, `ssh` or `setup`. What happens to the containers depends on the repo:
  - Services with `restart: unless-stopped` (or `always`) in the repo's `compose.yaml` start again on their own.
  - Others stay stopped (`docker ps -a` shows `Exited`). Run `agent-sandboxes setup <owner/repo>` on the host, which starts the sandbox and takes seconds when everything is already installed, or only the services command in the sandbox (`docker compose up --detach --wait`).
  - Services a step starts as plain background processes, not containers, never come back on their own: run `setup` again.

  Data in a volume survives the restart; data in a `tmpfs` (like the fixture's Postgres) doesn't, so migrations or seeds it needs belong in a setup step.
- **After moving the `C:\` clone or reinstalling Node:** each sandbox's `github` secret holds absolute paths to `node.exe` and the CLI, so recreate the sandboxes (section 10).
- **Rotating the App key:** generate a new key on the App page, replace `private-key.pem`, then delete the old key on the App page. Sandboxes pick up the change at their next token refresh.
- **A new machine:** sections 1 to 6 again (with the existing App: download a new private key instead of creating the App), then `new-sandbox` for each repo.

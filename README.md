# agent-sandboxes

Run Claude Code agents in [Docker Sandboxes](https://docs.docker.com/ai/sandboxes/) (`sbx`), one persistent microVM per repo. This repo holds the sandbox templates (kits) and a small CLI that creates the sandboxes from a Windows host.

Each sandbox has:

- **Its own clone** of the repo, with no host folder mounted.
- **A GitHub token for that repo only**, valid for 1 hour and refreshed by the host.
- **Claude Code signed in** after a one-time `/login` for all sandboxes, running without permission prompts.
- **Safety nets:** a blocker for destructive commands, and a snapshot of uncommitted changes after every Claude turn.
- **SSH access** for your terminal or IDE.

## Quick start

You need Windows 11, Node 22+, `sbx` and a GitHub App of your own. The [setup guide](docs/setup.md) covers all of it from scratch. Then:

```powershell
git clone https://github.com/karu31/agent-sandboxes.git C:\src\agent-sandboxes
node C:\src\agent-sandboxes\bin\agent-sandboxes.js new-sandbox <owner/repo> --stack node-web
ssh <repo>.sbx
```

Use `--stack godot` for a Godot 4 game, and leave out `--stack` for anything else.

## Commands

| Command | What it does |
| --- | --- |
| `new-sandbox <owner/repo>` | Creates the repo's sandbox, clones the repo and runs its setup steps. |
| `setup <owner/repo>` | Runs the repo's setup steps again in its sandbox. |
| `check-repo <owner/repo>` | Reports whether the repo is safe for an agent that merges on green CI. |
| `apply-workflow-patch <owner/repo> <pr>` | Applies a workflow change an agent proposed in a PR. |
| `sync-toolchain <name>` | Opens PRs that keep tool versions the same across your repos. |
| `mint-token <owner/repo>` | Prints a GitHub token for one repo. `sbx` runs it for you. |
| `selftest` | Tests the kits end to end in a temporary sandbox. |

## Documentation

- [Setup guide](docs/setup.md): set up a machine, add a repo, attach an IDE.
- [Repo requirements](docs/repo-requirements.md): what a repo needs before an agent may merge there.
- [CLI reference](docs/cli.md): every command, option and error.
- [Kits](docs/kits.md): what `base`, `node-web` and `godot` install, the blocker and the snapshots.
- [Development](docs/development.md): repo layout and tests.
- [Decisions](docs/adr/): why it works this way.

## License

[MIT](LICENSE)

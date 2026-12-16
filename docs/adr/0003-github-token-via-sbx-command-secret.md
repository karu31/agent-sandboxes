---
status: accepted
date: 2026-12-10
---

# Give each sandbox a GitHub App token through an sbx command secret

## Context and Problem Statement

The agent in a sandbox needs to clone, push and open PRs in one repo. The owner's own credentials would reach every repo the owner can. How should a sandbox get GitHub access that's limited to its repo?

## Decision Drivers

* The token reaches only the sandbox's repo.
* The real token stays out of the VM.
* The token is short-lived and refreshed without manual work.
* The agent can't change `.github/workflows/`.
* Commits and PRs can be told apart from the owner's.

## Considered Options

* A GitHub App token, minted on the host by an sbx command secret
* A machine-user account with a fine-grained personal access token

## Decision Outcome

Chosen option: "A GitHub App token, minted on the host by an sbx command secret", because it meets every driver, and a machine user's fine-grained token can't reach the owner's repos.

`new-sandbox` sets a `github` secret for that sandbox only:

```
sbx secret set github --sandbox <name> --command '<node> <agent-sandboxes.js> mint-token <owner/repo>'
```

sbx runs the command on the host when it needs a token, and its proxy adds the token to GitHub requests.

### Consequences

* Good, because `git` over HTTPS and `gh` work in the VM with no credential helper or URL rewrite. `GH_TOKEN` there is only a placeholder.
* Good, because GitHub rejects pushes that change workflow files, which the [workflow-change protocol](../repo-requirements.md#workflow-changes) relies on.
* Good, because sbx's default refresh of 55 minutes fits in the token's 1-hour life.
* Neutral, because `new-sandbox` has to set git's identity to `<your-app>[bot]` and `<bot user ID>+<your-app>[bot]@users.noreply.github.com`, so commits show the bot. PRs opened with `gh` already do.
* Bad, because sbx runs the command from a new temporary directory. The paths to `node` and the CLI must be absolute and outside any folder a sandbox can write to, and moving either one breaks the secret.
* Bad, because the command's output is the secret, so `mint-token` must print nothing but the token.

### Confirmation

Tested by hand with sbx v0.56:

* `git clone`, `git push`, `gh api`, `gh repo view` and `gh pr create` worked.
* The token listed one repo, and another repo returned 404.
* A push that changed `.github/workflows/` was rejected.
* sbx ran the command again once its cached token expired.

`test/mint-token.test.js` checks the token request and the command's output. `test/new-sandbox.test.js` checks the secret and the git identity.

## Pros and Cons of the Options

### A GitHub App token through an sbx command secret

* Good, because each token is limited to one repo and lasts 1 hour.
* Good, because the App has its own bot identity and permissions.
* Bad, because the owner has to create an App and keep its private key on the host.

### A machine-user account with a fine-grained token

* Good, because it needs no App and no code to mint tokens.
* Bad, because fine-grained tokens can't reach repos as an outside collaborator.

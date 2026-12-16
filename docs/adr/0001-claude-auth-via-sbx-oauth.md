---
status: accepted
date: 2026-12-10
---

# Sign in to Claude once with `/login` and keep the tokens on the host

## Context and Problem Statement

Claude Code in each sandbox needs the owner's Claude subscription. Sandboxes are created and removed often, and the agent in them can read anything in the VM. How should a sandbox get its Claude login?

## Decision Drivers

* The real tokens stay out of the VM.
* A new sandbox needs no login of its own.
* The login survives a sandbox stop and start.
* It works with a Claude subscription.

## Considered Options

* `/login` once in any sandbox, with the OAuth tokens held by sbx on the host
* A `claude setup-token` token stored as the `anthropic` secret of sbx

## Decision Outcome

Chosen option: "`/login` once in any sandbox", because it meets every driver, and the other option doesn't work with sbx.

sbx keeps the OAuth tokens on the host as the global `anthropic` secret, which `sbx secret ls` then shows as `(oauth configured)`. `new-sandbox` does nothing for Claude auth, and the [setup guide](../setup.md#5-claude-auth) documents the one-time `/login`.

### Consequences

* Good, because every new sandbox starts signed in.
* Good, because the VM only holds placeholder tokens, in `~/.claude/.credentials.json`.
* Good, because if the OAuth session is revoked, `/login` in any one sandbox fixes it for all of them.
* Bad, because the login is shared by all local sandboxes, so each can't have its own Claude account.

### Confirmation

Tested by hand with sbx v0.56: a new sandbox inherited the login, the login survived a stop and start, and the VM only had placeholder tokens.

## Pros and Cons of the Options

### `/login` once in any sandbox

* Good, because sbx supports it for subscriptions.
* Good, because the sbx proxy adds the real token outside the VM.
* Bad, because someone has to run it by hand once.

### A `claude setup-token` token as the `anthropic` secret

* Good, because it could be set on the host without opening a sandbox.
* Bad, because sbx treats that secret as an API key, so every request fails with `401 invalid x-api-key`.

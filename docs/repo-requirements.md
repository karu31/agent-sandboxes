# Repo requirements

An agent in a sandbox pushes branches, opens PRs and merges them once CI is green and the repo's ruleset allows it. These requirements are what make that safe. Each target repo meets them itself: the templates never change target repos.

`check-repo <owner/repo>` checks each requirement through the GitHub API with the owner's credentials, and `new-sandbox` runs it before creating a sandbox. Both only warn: you decide, per repo, which gaps you accept.

The boundaries the requirements rely on are the GitHub App's permissions: Contents, Pull requests and Issues write; Checks, Actions, Commit statuses and Metadata read; no Workflows, Administration, Secrets or Environments. So the agent can't push `.github/workflows/` changes, change settings or rulesets, read secrets, or approve as a code owner. Everything else it can do with the repo's contents, including pushing any branch or tag that no ruleset protects.

## 1. A ruleset on the default branch requires code-owner review and status checks

**Why:** this is what "merge on green CI" means. Required status checks keep the agent from merging red or unchecked code. Code-owner review keeps it from merging changes to the paths you own (requirement 2) without your approval, while it merges everything else on its own.

**How:** in a repository ruleset that targets the default branch, with enforcement **Active**, enable **Require a pull request before merging** with **Require review from Code Owners**, and **Require status checks to pass** with at least one check. Required approvals can stay at 0. Classic branch protection rules don't count.

**Checked:** the active rules for the default branch (`GET /repos/{owner}/{repo}/rules/branches/{branch}`) include a `pull_request` rule with `require_code_owner_review` and a `required_status_checks` rule with at least one check.

## 2. `.github/` is owned by the owner in CODEOWNERS

**Why:** `.github/` holds what runs with CI's privileges (workflows, actions, Dependabot config) and, often, CODEOWNERS itself. With code-owner review required, an agent PR touching it needs your approval. The App can't push workflow files anyway, but the rest of `.github/` isn't covered by that.

**How:** a CODEOWNERS file on the default branch (in `.github/`, the root or `docs/`) with a line such as `/.github/ @<you>`, and no later line that gives part of `.github/` to someone else or to no one. If CODEOWNERS isn't under `.github/`, own it too (`/CODEOWNERS @<you>`), or a PR could rewrite it.

**Checked:** with GitHub's rules (last matching line wins), every file under `.github/` on the default branch, the CODEOWNERS file, and two files an agent could add (`.github/new-file`, `.github/workflows/new-workflow.yml`) have the owner (the account `check-repo` runs as) among their code owners.

## 3. The GitHub App is not a ruleset bypass actor

**Why:** a bypass actor skips the ruleset, so the agent could merge without checks or review, or push straight to the default branch.

**How:** don't add the App (`<your-app>`) to the bypass list of any ruleset of the repo or its organization.

**Checked:** no ruleset of the repo, including those inherited from the organization, has a bypass actor of type `Integration` with the App's ID (from `config.json`). Reading bypass actors needs admin access to the repo.

## 4. No repository secrets

**Why:** workflows run on agent branches and PRs from the same repo, and they read repository secrets. An agent can't change workflow files, but it changes the code those workflows run (tests, build scripts, dependencies), so it can make CI print or send any secret the workflow passes in.

**How:** move secrets into environments that only the default branch can deploy to (requirement 5). Organization secrets shared with the repo count as repository secrets.

**Checked:** `GET /repos/{owner}/{repo}/actions/secrets` lists none, and, for organization repos, neither does `GET /repos/{owner}/{repo}/actions/organization-secrets`. Dependabot secrets aren't checked: only Dependabot's PRs get them.

## 5. Secrets only in environments restricted to the default branch

**Why:** an environment's secrets reach any job that runs from a branch allowed to deploy to it. Restricting it to the default branch means only reviewed, merged code reaches them.

**How:** in each environment with secrets, set **Deployment branches and tags** to **Selected branches and tags** with the default branch as the only rule. **Protected branches only** isn't enough to pass, because it allows every branch any rule protects, and tag rules aren't either, because the agent can push tags.

**Checked:** every environment with at least one secret has custom deployment branch policies, and all of them are the branch rule for the default branch's exact name. Environments without secrets are ignored.

## 6. No self-hosted runners reachable from agent PRs

**Why:** a self-hosted runner runs the agent's code on a machine outside the sandbox, often yours, which undoes the sandbox's isolation. Agent branches run the repo's existing workflows, so a runner any of them can target is in reach.

**How:** use GitHub-hosted runners for workflows that agent branches or PRs trigger, and don't register self-hosted runners for the repo, or move them somewhere the agent's code can't do harm.

**Checked:** no runner is registered on the repo (`GET /repos/{owner}/{repo}/actions/runners`) and, for organization repos, no runner group visible to the repo has runners. `check-repo` doesn't read the workflows to tell which jobs use which runner, so any runner the repo can use counts.

## Workflow changes

The App has no Workflows permission, so GitHub rejects any push from a sandbox that changes what's under `.github/workflows/` on the branch it updates, and the whole push fails with `refusing to allow a GitHub App to create or update workflow ... without workflows permission`. So nothing the agent writes runs with workflow privileges before you've read it. When a change needs a workflow change, the agent proposes it in the PR body and you apply it:

1. The agent pushes the rest of the change to its PR branch, without the workflow change.
2. It puts the workflow change in the PR body as a diff, in a fenced code block whose info string is `diff workflow-patch` (the format is below).
3. You read the diff in the PR and run `apply-workflow-patch <owner/repo> <pr>` (see the [CLI reference](cli.md#apply-workflow-patch-ownerrepo-pr)). It applies the diff to the PR branch, commits and pushes it with your own GitHub credentials, and comments on the PR.
4. CI runs on the new workflow, and the PR follows the normal path: requirement 2 makes the workflow change need your code-owner review, and requirement 1 gates the merge.

The patch format:

- Exactly one fenced block in the PR body opened with ```` ```diff workflow-patch ```` (the first word, `diff`, gives GitHub's diff highlighting). Other code blocks, `diff` blocks included, are ignored. If a line of the diff starts with three backticks, fence the block with four or more.
- Its content is a `git diff` of the work tree against the PR branch's head: unified, with `a/` and `b/` prefixes. New files, deletions and renames are fine.
- Every path must be under `.github/workflows/`. `apply-workflow-patch` refuses the whole patch otherwise, so put other `.github/` changes (actions, Dependabot config, CODEOWNERS) in ordinary commits.

### What a target repo's agent instructions should say

Put this section, as is, in the agent instructions of every repo where a sandboxed agent works (`AGENTS.md`, `CLAUDE.md` or similar):

`````markdown
## Workflow changes

You can't push changes under `.github/workflows/`: GitHub rejects any push that adds, changes or deletes a file there, and the whole push fails. Propose workflow changes in the PR body instead, and the owner applies them.

1. Make the workflow change in the work tree, then save it as a patch and take it back out:

   ```sh
   git add .github/workflows/
   git diff --cached -- .github/workflows/ > /tmp/workflow.patch
   git apply --reverse --index /tmp/workflow.patch
   ```

   If you already committed a workflow change, save the patch with `git diff <commit before it> -- .github/workflows/ > /tmp/workflow.patch` instead, then run `git apply --reverse --index /tmp/workflow.patch` and commit that, so the branch's `.github/workflows/` matches what you started from before you push.
2. Commit and push the rest of the change to the PR branch as usual.
3. In the PR body, add a `## Workflow patch` section with the content of `/tmp/workflow.patch` in exactly one fenced code block whose info string is `diff workflow-patch`:

   ````markdown
   ```diff workflow-patch
   diff --git a/.github/workflows/ci.yml b/.github/workflows/ci.yml
   ...
   ```
   ````

   Only paths under `.github/workflows/` may appear in it; anything else makes the owner's tool refuse the whole patch. If a line of the patch starts with three backticks, fence the block with four. Write the body to a file and use `gh pr create --body-file` or `gh pr edit --body-file`.
4. Say in the PR that it needs the owner to run `apply-workflow-patch`. Until then, CI runs the old workflows.
5. Once the owner has applied it (a commit `ci: apply the workflow patch from #<pr>` on your branch and a comment on the PR), run `git pull --ff-only` before you commit again, and keep that commit's change: GitHub rejects any push that changes what the branch has under `.github/workflows/`, so dropping it, or rebasing onto a `main` whose workflows have changed since, fails too. To change the workflow patch before it's applied, edit the block in the PR body. To change it afterwards, replace the block with a diff against the branch as it is now, and ask the owner to apply it again.
`````

## Note: Claude "ask" rules still prompt

Sandboxes run Claude Code with `bypassPermissions`, so tool calls don't ask for permission. Permission rules in `ask` (in a repo's `.claude/settings.json`, for example) still prompt, though, and a prompt stops an agent nobody is watching. If a repo's settings have `ask` rules, expect the agent to stop there; use `deny` for what it must never do. `check-repo` doesn't check this.

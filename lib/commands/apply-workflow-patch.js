// `apply-workflow-patch <owner/repo> <pr>`: applies the workflow patch an agent
// put in its PR body to the PR branch, commits and pushes it with the owner's
// credentials, and comments on the PR. The App can't push `.github/workflows/`
// changes; this is the owner's one step to approve them (docs/repo-requirements.md).
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { CliError } from '../errors.js';
import { git, gitOk, ownerGitEnv } from '../git.js';
import { ownerGitHub, ownerToken } from '../owner-github.js';
import { parseRepo } from '../repo.js';
import { extractWorkflowPatch, pathsOutsideWorkflows, WORKFLOWS_DIR } from '../workflow-patch.js';

const USAGE = 'usage: agent-sandboxes apply-workflow-patch <owner/repo> <pr>';

function parseArgs(args) {
  const target = args.length === 2 && parseRepo(args[0]);
  const number = /^[1-9][0-9]*$/.test(args[1] ?? '') ? Number(args[1]) : null;
  if (!target || !number) throw new CliError(USAGE);
  return { ...target, number };
}

export async function applyWorkflowPatch(args) {
  const { owner, repo, number } = parseArgs(args);
  const token = await ownerToken();
  const github = await ownerGitHub({ token, noAccess: 'apply-workflow-patch needs the owner\'s write access to the repo' });

  const pr = await github.get(`/repos/${owner}/${repo}/pulls/${number}`);
  if (pr.state !== 'open') throw new CliError(`#${number} is not an open PR (${pr.merged_at ? 'merged' : pr.state})`);
  const headRepo = pr.head.repo?.full_name;
  if (!headRepo || headRepo.toLowerCase() !== pr.base.repo.full_name.toLowerCase()) {
    throw new CliError(`#${number} is from a fork (${headRepo ?? 'deleted repository'}): only PRs from branches of ${owner}/${repo} are patched`);
  }
  const branch = pr.head.ref;
  const patch = extractWorkflowPatch(pr.body);

  const tmp = await mkdtemp(path.join(tmpdir(), 'agent-sandboxes-patch-'));
  try {
    const patchFile = path.join(tmp, 'workflow.patch');
    await writeFile(patchFile, patch);
    await refuseOutsideWorkflows(patchFile, tmp);

    const user = await github.get('/user');
    const sha = await commitPatch({ pr, branch, number, patchFile, tmp, token, user });

    try {
      await github.post(`/repos/${owner}/${repo}/issues/${number}/comments`, {
        body: `Applied the workflow patch from this PR's body to \`${branch}\` as ${sha}, with @${user.login}'s credentials (\`apply-workflow-patch\`). CI runs on the new workflow from here.`,
      });
    } catch (err) {
      if (!(err instanceof CliError)) throw err;
      throw new CliError(`pushed ${sha} to ${branch}, but commenting on #${number} failed: ${err.message}`);
    }
    process.stdout.write(`Pushed ${sha} to ${branch} of ${owner}/${repo} with the workflow patch from #${number}, and commented on the PR.\n`);
    return 0;
  } finally {
    await rm(tmp, { recursive: true, force: true, maxRetries: 5 });
  }
}

/** Refuses a patch that touches anything outside `.github/workflows/`, per git's own reading of it. */
async function refuseOutsideWorkflows(patchFile, cwd) {
  const res = await git(['apply', '--numstat', '-z', patchFile], { cwd });
  if (res.code !== 0) throw new CliError(`the workflow patch in the PR body is not a valid diff: ${res.stderr.trim()}`);
  // -z: "<added>\t<deleted>\t<path>\0", or for a rename or copy "<added>\t<deleted>\t\0<from>\0<to>\0".
  const paths = res.stdout.split('\0').map((field) => field.replace(/^[-\d]+\t[-\d]+\t/, '')).filter(Boolean);
  if (paths.length === 0) throw new CliError('the workflow patch in the PR body changes no files');
  refusePaths(paths);
}

function refusePaths(paths) {
  const outside = [...new Set(pathsOutsideWorkflows(paths))];
  if (outside.length > 0) {
    throw new CliError(`refusing the workflow patch: it touches paths outside ${WORKFLOWS_DIR}: ${outside.join(', ')}`);
  }
}

/** Clones the PR branch, applies and commits the patch, pushes it; returns the new commit. */
async function commitPatch({ pr, branch, number, patchFile, tmp, token, user }) {
  const env = ownerGitEnv(token);
  const name = user.name || user.login;
  const email = `${user.id}+${user.login}@users.noreply.github.com`;
  const identity = { GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email };
  const cwd = path.join(tmp, 'repo');

  await gitOk(`cloning ${branch}`, ['clone', '--quiet', '--no-tags', '--single-branch', '--depth=1', '--branch', branch, pr.head.repo.clone_url, cwd], { cwd: tmp, env });
  const head = (await gitOk('reading the branch head', ['rev-parse', 'HEAD'], { cwd })).trim();
  if (head !== pr.head.sha) {
    throw new CliError(`${branch} moved while reading #${number} (now ${head}, the PR said ${pr.head.sha}): run apply-workflow-patch again`);
  }

  const applied = await git(['apply', '--index', patchFile], { cwd });
  if (applied.code !== 0) {
    const reverse = await git(['apply', '--check', '--reverse', patchFile], { cwd });
    if (reverse.code === 0) throw new CliError(`the workflow patch is already applied on ${branch}`);
    throw new CliError(`the workflow patch doesn't apply to ${branch} at ${head}: ${applied.stderr.trim()}`);
  }
  // Belt and braces: what git staged must be under .github/workflows/ too.
  refusePaths((await gitOk('listing the staged changes', ['diff', '--cached', '--name-only', '--no-renames', '-z'], { cwd })).split('\0').filter(Boolean));

  const message = `ci: apply the workflow patch from #${number}\n\nApplied by the owner with apply-workflow-patch, from the diff in the PR body.\n`;
  await gitOk('committing the workflow patch', ['commit', '--quiet', '--no-verify', '-m', message], { cwd, env: identity });
  const sha = (await gitOk('reading the new commit', ['rev-parse', 'HEAD'], { cwd })).trim();
  await gitOk(`pushing to ${branch}`, ['push', '--quiet', 'origin', `HEAD:refs/heads/${branch}`], { cwd, env });
  return sha;
}

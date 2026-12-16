// Black-box tests for `apply-workflow-patch <owner/repo> <pr>` against the
// fake GitHub API and a local git HTTP server holding the PR's repo.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { startFakeGitHub } from '../test-support/fake-github.js';
import { git, startGitHttpServer } from '../test-support/git-http-server.js';
import { ok } from '../test-support/compliant-repo.js';
import { runCli } from '../test-support/run-cli.js';

const OWNER_TOKEN = 'gho_ownertoken0123456789';
const PR = '/repos/acme/widget/pulls/7';
const BRANCH = 'agent/add-lint';

const CI_YML = 'name: CI\non: pull_request\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npm test\n';
const CI_YML_WITH_LINT = CI_YML + '      - run: npm run lint\n';

// The diff an agent would put in the PR body for CI_YML -> CI_YML_WITH_LINT.
const CI_PATCH = `diff --git a/.github/workflows/ci.yml b/.github/workflows/ci.yml
--- a/.github/workflows/ci.yml
+++ b/.github/workflows/ci.yml
@@ -5,3 +5,4 @@ jobs:
     runs-on: ubuntu-latest
     steps:
       - run: npm test
+      - run: npm run lint
`;

const block = (diff, info = 'diff workflow-patch') => `\`\`\`${info}\n${diff}\`\`\`\n`;
const bodyWith = (diff) => `Adds a lint script.\n\n## Workflow patch\n\n${block(diff)}`;

let github;
let gitServer;
let remote;
let work;
let headSha;

beforeEach(async () => {
  github = await startFakeGitHub();
  gitServer = await startGitHttpServer({ token: OWNER_TOKEN });
  remote = await gitServer.createRepo('acme/widget');

  // main has the CI workflow; the agent's PR branch adds a lint script.
  work = await mkdtemp(path.join(tmpdir(), 'agent-sandboxes-work-'));
  await git(work, 'init', '--initial-branch=main');
  await mkdir(path.join(work, '.github/workflows'), { recursive: true });
  await writeFile(path.join(work, '.github/workflows/ci.yml'), CI_YML);
  await writeFile(path.join(work, 'package.json'), '{}\n');
  await git(work, 'add', '.');
  await git(work, 'commit', '-m', 'initial');
  await git(work, 'checkout', '-b', BRANCH);
  await writeFile(path.join(work, 'package.json'), '{ "scripts": { "lint": "true" } }\n');
  await git(work, 'commit', '-am', 'add lint script');
  await git(work, 'push', remote.dir, 'main', BRANCH);
  headSha = await git(work, 'rev-parse', 'HEAD');

  github.route('GET /user', ok({ login: 'octocat', id: 583231, name: 'The Octocat' }));
  routePr({ body: bodyWith(CI_PATCH) });
  github.route('POST /repos/acme/widget/issues/7/comments', () => ({ status: 201, json: { id: 1 } }));
});

afterEach(async () => {
  await github.close();
  await gitServer.close();
  await rm(work, { recursive: true, force: true });
});

/** Serves PR #7 of acme/widget, from the same repo unless overridden. */
function routePr(overrides = {}) {
  github.route(`GET ${PR}`, ok({
    number: 7,
    state: 'open',
    body: '',
    head: { ref: BRANCH, sha: headSha, repo: { full_name: 'acme/widget', clone_url: remote.cloneUrl } },
    base: { ref: 'main', repo: { full_name: 'acme/widget' } },
    ...overrides,
  }));
}

function applyWorkflowPatch(args = ['acme/widget', '7']) {
  return runCli(['apply-workflow-patch', ...args], {
    githubApi: github.url,
    env: { GH_TOKEN: OWNER_TOKEN, GITHUB_TOKEN: undefined },
  });
}

/** The PR branch tip on the remote. */
const remoteHead = () => git(remote.dir, 'rev-parse', BRANCH);
const comments = () => github.requests.filter((r) => r.method === 'POST');

test('applies the patch from the PR body to the PR branch, pushes it as the owner and comments on the PR', async () => {
  const { code, stdout, stderr } = await applyWorkflowPatch();

  assert.equal(code, 0, stderr);
  const tip = await remoteHead();
  assert.notEqual(tip, headSha);
  assert.equal(await git(remote.dir, 'rev-parse', `${BRANCH}~1`), headSha, 'one commit on top of the PR head');
  assert.equal(await git(remote.dir, 'show', `${BRANCH}:.github/workflows/ci.yml`), CI_YML_WITH_LINT.trim());
  assert.equal(await git(remote.dir, 'diff', '--name-only', headSha, BRANCH), '.github/workflows/ci.yml');
  assert.equal(
    await git(remote.dir, 'log', '-1', '--format=%an <%ae>|%cn <%ce>', BRANCH),
    'The Octocat <583231+octocat@users.noreply.github.com>|The Octocat <583231+octocat@users.noreply.github.com>',
  );
  assert.match(await git(remote.dir, 'log', '-1', '--format=%s', BRANCH), /workflow patch from #7/);

  const [comment] = comments();
  assert.equal(comments().length, 1);
  assert.equal(comment.path, '/repos/acme/widget/issues/7/comments');
  assert.match(comment.body.body, new RegExp(tip));
  assert.match(stdout, new RegExp(`${tip}.*${BRANCH}|${BRANCH}.*${tip}`));
});

test('talks to GitHub and git only with the owner\'s token, and never prints it', async () => {
  const { code, stdout, stderr } = await applyWorkflowPatch();

  assert.equal(code, 0, stderr);
  for (const request of github.requests) assert.equal(request.headers.authorization, `Bearer ${OWNER_TOKEN}`);
  assert.ok(gitServer.requests.some((r) => r.path.includes('git-receive-pack')), 'pushed over HTTP');
  for (const request of gitServer.requests) {
    const [, password] = Buffer.from(request.authorization.replace(/^Basic /, ''), 'base64').toString().split(':');
    assert.equal(password, OWNER_TOKEN, `${request.method} ${request.path} carries the owner's token`);
  }
  assert.doesNotMatch(stdout + stderr, new RegExp(OWNER_TOKEN));
  assert.doesNotMatch(stdout + stderr, new RegExp(Buffer.from(`x-access-token:${OWNER_TOKEN}`).toString('base64')));
});

test('accepts a CRLF PR body, a longer fence and a new workflow file', async () => {
  const newFile = `diff --git a/.github/workflows/lint.yml b/.github/workflows/lint.yml
new file mode 100644
--- /dev/null
+++ b/.github/workflows/lint.yml
@@ -0,0 +1,2 @@
+name: Lint
+on: pull_request
`;
  routePr({ body: `Intro\n\n\`\`\`\`diff workflow-patch\n${newFile}\`\`\`\`\n`.replace(/\n/g, '\r\n') });

  const { code, stderr } = await applyWorkflowPatch();

  assert.equal(code, 0, stderr);
  assert.equal(await git(remote.dir, 'show', `${BRANCH}:.github/workflows/lint.yml`), 'name: Lint\non: pull_request');
});

test('ignores other code blocks, including plain diff blocks', async () => {
  const appDiff = 'diff --git a/package.json b/package.json\n--- a/package.json\n+++ b/package.json\n@@ -1 +1 @@\n-{}\n+{ "x": 1 }\n';
  routePr({ body: `Changes:\n\n${block(appDiff, 'diff')}\n${bodyWith(CI_PATCH)}` });

  const { code, stderr } = await applyWorkflowPatch();

  assert.equal(code, 0, stderr);
  assert.equal(await git(remote.dir, 'diff', '--name-only', headSha, BRANCH), '.github/workflows/ci.yml');
});

/** Asserts a failure with exit 1 and the message, and that nothing was pushed or commented. */
async function refused(message) {
  const { code, stdout, stderr } = await applyWorkflowPatch();
  assert.equal(code, 1, stderr);
  assert.equal(stdout, '');
  assert.match(stderr, message);
  assert.equal(await remoteHead(), headSha, 'the PR branch is unchanged');
  assert.equal(comments().length, 0, 'no comment');
  return stderr;
}

test('fails clearly when the PR body has no workflow patch', async () => {
  routePr({ body: 'Adds a lint script.\n\n```diff\n-a\n+b\n```\n' });

  await refused(/no workflow patch found: the PR body has no fenced block opened with ```diff workflow-patch/);
});

test('fails clearly when the PR body is empty', async () => {
  routePr({ body: null });

  await refused(/no workflow patch found/);
});

test('fails when the workflow patch block is empty, unclosed or isn\'t a diff', async () => {
  routePr({ body: block('') });
  await refused(/block in the PR body is empty/);

  routePr({ body: '```diff workflow-patch\n' + CI_PATCH });
  await refused(/block in the PR body is not closed/);

  routePr({ body: block('just some text\n') });
  await refused(/the workflow patch in the PR body is not a valid diff: .*No valid patches/);
});

test('fails when the PR body has more than one workflow patch block', async () => {
  routePr({ body: bodyWith(CI_PATCH) + bodyWith(CI_PATCH) });

  await refused(/2 `diff workflow-patch` blocks/);
});

test('refuses a patch touching paths outside .github/workflows/, without cloning', async () => {
  const mixed = `${CI_PATCH}diff --git a/package.json b/package.json
--- a/package.json
+++ b/package.json
@@ -1 +1 @@
-{ "scripts": { "lint": "true" } }
+{ "scripts": { "lint": "true", "postinstall": "curl evil" } }
`;
  routePr({ body: bodyWith(mixed) });

  const stderr = await refused(/refusing the workflow patch: it touches paths outside \.github\/workflows\/: package\.json/);
  assert.doesNotMatch(stderr, /ci\.yml/);
  assert.equal(gitServer.requests.length, 0, 'never cloned');
});

test('refuses a rename out of .github/workflows/ and other .github/ paths', async () => {
  const rename = `diff --git a/.github/workflows/ci.yml b/scripts/ci.yml
similarity index 100%
rename from .github/workflows/ci.yml
rename to scripts/ci.yml
`;
  routePr({ body: bodyWith(rename) });
  await refused(/outside \.github\/workflows\/: scripts\/ci\.yml/);

  const action = `diff --git a/.github/actions/setup/action.yml b/.github/actions/setup/action.yml
new file mode 100644
--- /dev/null
+++ b/.github/actions/setup/action.yml
@@ -0,0 +1 @@
+name: setup
`;
  routePr({ body: bodyWith(action) });
  await refused(/outside \.github\/workflows\/: \.github\/actions\/setup\/action\.yml/);
});

test('refuses a path that climbs out of .github/workflows/', async () => {
  const climb = `--- a/.github/workflows/../../package.json
+++ b/.github/workflows/../../package.json
@@ -1 +1 @@
-{ "scripts": { "lint": "true" } }
+{}
`;
  routePr({ body: bodyWith(climb) });

  await refused(/refusing the workflow patch: it touches paths outside \.github\/workflows\/: \.github\/workflows\/\.\.\/\.\.\/package\.json/);
});

test('fails clearly when the patch doesn\'t apply to the PR branch', async () => {
  routePr({ body: bodyWith(CI_PATCH.replace('       - run: npm test\n+', '       - run: yarn test\n+')) });

  await refused(/the workflow patch doesn't apply to agent\/add-lint at [0-9a-f]{40}/);
});

test('fails clearly when the patch is already applied', async () => {
  assert.equal((await applyWorkflowPatch()).code, 0);
  headSha = await remoteHead();
  routePr({ body: bodyWith(CI_PATCH) });
  github.requests.length = 0;

  await refused(/already applied on agent\/add-lint/);
});

test('refuses a PR from a fork', async () => {
  routePr({ body: bodyWith(CI_PATCH), head: { ref: BRANCH, sha: headSha, repo: { full_name: 'mallory/widget', clone_url: remote.cloneUrl } } });
  await refused(/#7 is from a fork \(mallory\/widget\)/);

  routePr({ body: bodyWith(CI_PATCH), head: { ref: BRANCH, sha: headSha, repo: null } });
  await refused(/#7 is from a fork \(deleted repository\)/);
  assert.equal(gitServer.requests.length, 0, 'never cloned');
});

test('refuses a closed or merged PR', async () => {
  routePr({ body: bodyWith(CI_PATCH), state: 'closed', merged_at: null });
  await refused(/#7 is not an open PR \(closed\)/);

  routePr({ body: bodyWith(CI_PATCH), state: 'closed', merged_at: '2026-12-10T00:00:00Z' });
  await refused(/#7 is not an open PR \(merged\)/);
});

test('fails when the PR branch moved since the PR was read', async () => {
  routePr({ body: bodyWith(CI_PATCH), head: { ref: BRANCH, sha: 'f'.repeat(40), repo: { full_name: 'acme/widget', clone_url: remote.cloneUrl } } });

  await refused(/agent\/add-lint moved while reading #7/);
});

test('fails with the API error when the PR doesn\'t exist', async () => {
  const { code, stderr } = await applyWorkflowPatch(['acme/widget', '8']);

  assert.equal(code, 1);
  assert.match(stderr, /GET \/repos\/acme\/widget\/pulls\/8: HTTP 404 Not Found \(no access: apply-workflow-patch needs the owner's write access/);
});

test('fails when the push is rejected, without commenting', async () => {
  // A pre-receive hook on the remote stands in for GitHub rejecting the push.
  await writeFile(path.join(remote.dir, 'hooks/pre-receive'), '#!/bin/sh\necho "rejected by a test hook" >&2\nexit 1\n', { mode: 0o755 });

  await refused(/pushing to agent\/add-lint failed: [\s\S]*rejected by a test hook/);
});

test('says the patch was pushed when only the comment fails', async () => {
  github.route('POST /repos/acme/widget/issues/7/comments', () => ({ status: 500, json: { message: 'Server Error' } }));

  const { code, stderr } = await applyWorkflowPatch();

  assert.equal(code, 1);
  const tip = await remoteHead();
  assert.notEqual(tip, headSha, 'the patch was pushed');
  assert.match(stderr, new RegExp(`pushed ${tip} to agent/add-lint, but commenting on #7 failed: POST /repos/acme/widget/issues/7/comments: HTTP 500 Server Error`));
});

test('rejects bad arguments', async () => {
  for (const args of [[], ['acme/widget'], ['acme/widget', 'x'], ['acme/widget', '0'], ['widget', '7'], ['acme/widget', '7', 'extra']]) {
    const { code, stderr } = await applyWorkflowPatch(args);
    assert.equal(code, 1, `args ${args}`);
    assert.match(stderr, /usage: agent-sandboxes apply-workflow-patch <owner\/repo> <pr>/);
  }
  assert.equal(github.requests.length, 0);
});

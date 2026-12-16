// Black-box tests for `check-repo <owner/repo>` against the fake GitHub server.
// Each test starts from a repo that meets every requirement and breaks one.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { startFakeGitHub } from '../test-support/fake-github.js';
import { makeAppHome } from '../test-support/app-home.js';
import { file, ok, routeCompliantRepo } from '../test-support/compliant-repo.js';
import { runCli } from '../test-support/run-cli.js';

const APP_ID = 4242;
const OWNER_TOKEN = 'gho_ownertoken0123456789';
const REPO = '/repos/acme/widget';

const TITLES = {
  ruleset: 'default branch ruleset requires code-owner review and status checks',
  codeowners: '.github/ is owned by @octocat in CODEOWNERS',
  bypass: 'the GitHub App is not a ruleset bypass actor',
  repoSecrets: 'no repository secrets',
  environments: 'environment secrets are restricted to the default branch',
  runners: 'no self-hosted runners reachable from agent PRs',
};

let github;
let home;
beforeEach(async () => {
  github = await startFakeGitHub();
  home = await makeAppHome({ appId: APP_ID });
  routeCompliantRepo(github, 'acme/widget');
});
afterEach(() => github.close());

function checkRepo(args = ['acme/widget'], env = {}) {
  return runCli(['check-repo', ...args], {
    home: home.dir,
    githubApi: github.url,
    env: { GH_TOKEN: OWNER_TOKEN, GITHUB_TOKEN: undefined, ...env },
  });
}

/** The report line for a requirement: `PASS <title>` or `WARN <title>: <reason>`. */
function line(stdout, key) {
  const found = stdout.split('\n').find((l) => l.slice(5).startsWith(TITLES[key]));
  assert.ok(found, `no line for "${TITLES[key]}" in:\n${stdout}`);
  return found;
}

test('passes every requirement on a compliant repo, with the owner\'s token', async () => {
  const { code, stdout, stderr } = await checkRepo();

  assert.equal(code, 0, stderr);
  for (const key of Object.keys(TITLES)) assert.equal(line(stdout, key), `PASS ${TITLES[key]}`);
  assert.match(stdout, /^6 of 6 requirements met$/m);
  assert.ok(github.requests.length > 0);
  for (const request of github.requests) {
    assert.equal(request.method, 'GET', 'check-repo only reads');
    assert.equal(request.headers.authorization, `Bearer ${OWNER_TOKEN}`);
  }
});

async function warning(key) {
  const { code, stdout, stderr } = await checkRepo();
  assert.equal(code, 0, `warnings exit 0: ${stderr}`);
  const found = line(stdout, key);
  assert.match(found, /^WARN /);
  assert.match(stdout, /^5 of 6 requirements met$/m);
  assert.match(stdout, /docs\/repo-requirements\.md/);
  return found;
}

test('warns when no active ruleset applies to the default branch', async () => {
  github.route(`GET ${REPO}/rules/branches/main`, ok([]));

  assert.equal(await warning('ruleset'), `WARN ${TITLES.ruleset}: no active ruleset applies to main`);
});

test('warns when the default branch ruleset doesn\'t require code-owner review', async () => {
  github.route(`GET ${REPO}/rules/branches/main`, ok([
    { type: 'pull_request', parameters: { require_code_owner_review: false } },
    { type: 'required_status_checks', parameters: { required_status_checks: [{ context: 'ci' }] } },
  ]));

  assert.equal(await warning('ruleset'), `WARN ${TITLES.ruleset}: no active ruleset on main requires code-owner review`);
});

test('warns when the default branch ruleset requires no status checks', async () => {
  github.route(`GET ${REPO}/rules/branches/main`, ok([
    { type: 'pull_request', parameters: { require_code_owner_review: true } },
    { type: 'deletion' },
  ]));

  assert.equal(await warning('ruleset'), `WARN ${TITLES.ruleset}: no active ruleset on main requires status checks`);
});

test('checks the repo\'s own default branch', async () => {
  github.route(`GET ${REPO}`, ok({ default_branch: 'trunk', owner: { login: 'acme', type: 'User' } }));
  github.route(`GET ${REPO}/rules/branches/trunk`, ok([
    { type: 'pull_request', parameters: { require_code_owner_review: true } },
    { type: 'required_status_checks', parameters: { required_status_checks: [{ context: 'ci' }] } },
  ]));

  const { code, stdout } = await checkRepo();

  assert.equal(code, 0);
  assert.equal(line(stdout, 'ruleset'), `PASS ${TITLES.ruleset}`);
  assert.ok(github.requests.some((r) => r.path === `${REPO}/contents/.github/CODEOWNERS?ref=trunk`), 'CODEOWNERS read from trunk');
});

const notFound = () => ({ status: 404, json: { message: 'Not Found' } });

test('warns when the repo has no CODEOWNERS file', async () => {
  github.route(`GET ${REPO}/contents/.github/CODEOWNERS`, notFound);

  assert.equal(await warning('codeowners'), `WARN ${TITLES.codeowners}: no CODEOWNERS file on main`);
});

test('warns when .github/ is owned by someone else', async () => {
  github.route(`GET ${REPO}/contents/.github/CODEOWNERS`, file('/.github/ @someone-else\n'));

  assert.equal(
    await warning('codeowners'),
    `WARN ${TITLES.codeowners}: .github/CODEOWNERS, .github/workflows/ci.yml, .github/new-file and 1 more are not owned by @octocat in .github/CODEOWNERS`,
  );
});

test('warns when a later CODEOWNERS line takes workflow files away from the owner', async () => {
  github.route(`GET ${REPO}/contents/.github/CODEOWNERS`, file('/.github/ @octocat\n*.yml @someone-else\n'));

  assert.equal(
    await warning('codeowners'),
    `WARN ${TITLES.codeowners}: .github/workflows/ci.yml, .github/workflows/new-workflow.yml are not owned by @octocat in .github/CODEOWNERS`,
  );
});

test('warns when a CODEOWNERS line removes the owners of part of .github/', async () => {
  github.route(`GET ${REPO}/contents/.github/CODEOWNERS`, file('/.github/ @octocat\n/.github/workflows/\n'));

  assert.match(await warning('codeowners'), /: \.github\/workflows\/ci\.yml, \.github\/workflows\/new-workflow\.yml are not owned/);
});

test('warns when the CODEOWNERS file outside .github/ isn\'t owned by the owner', async () => {
  github.route(`GET ${REPO}/contents/.github/CODEOWNERS`, notFound);
  github.route(`GET ${REPO}/contents/CODEOWNERS`, file('/.github/ @octocat\n'));
  github.route(`GET ${REPO}/contents/.github`, ok([{ type: 'dir', path: '.github/workflows' }]));

  assert.equal(await warning('codeowners'), `WARN ${TITLES.codeowners}: CODEOWNERS is not owned by @octocat in CODEOWNERS`);
});

test('accepts the usual ways of giving .github/ to the owner', async () => {
  const variants = [
    '* @octocat\n',
    '.github/ @OctoCat\n',
    '/.github/** @octocat @someone-else\n',
    '* @someone-else\n/.github/ @octocat # CI changes need the owner\n',
    '.github @octocat\n',
  ];
  for (const text of variants) {
    github.route(`GET ${REPO}/contents/.github/CODEOWNERS`, file(text));

    const { code, stdout } = await checkRepo();

    assert.equal(code, 0);
    assert.equal(line(stdout, 'codeowners'), `PASS ${TITLES.codeowners}`, JSON.stringify(text));
  }
});

test('reads CODEOWNERS from docs/ when it is in neither .github/ nor the root', async () => {
  github.route(`GET ${REPO}/contents/.github/CODEOWNERS`, notFound);
  github.route(`GET ${REPO}/contents/docs/CODEOWNERS`, file('/.github/ @octocat\n/docs/CODEOWNERS @octocat\n'));
  github.route(`GET ${REPO}/contents/.github`, ok([{ type: 'dir', path: '.github/workflows' }]));

  const { code, stdout } = await checkRepo();

  assert.equal(code, 0);
  assert.equal(line(stdout, 'codeowners'), `PASS ${TITLES.codeowners}`);
});

test('warns when the App is a bypass actor of a ruleset', async () => {
  github.route(`GET ${REPO}/rulesets/1`, ok({
    id: 1,
    name: 'main',
    bypass_actors: [{ actor_type: 'Integration', actor_id: APP_ID, bypass_mode: 'always' }],
  }));

  assert.equal(await warning('bypass'), `WARN ${TITLES.bypass}: the App (ID ${APP_ID}) can bypass ruleset "main"`);
});

test('ignores bypass actors other than the App', async () => {
  github.route(`GET ${REPO}/rulesets/1`, ok({
    id: 1,
    name: 'main',
    bypass_actors: [
      { actor_type: 'Integration', actor_id: APP_ID + 1, bypass_mode: 'always' },
      { actor_type: 'RepositoryRole', actor_id: 5, bypass_mode: 'pull_request' },
    ],
  }));

  const { code, stdout } = await checkRepo();

  assert.equal(code, 0);
  assert.equal(line(stdout, 'bypass'), `PASS ${TITLES.bypass}`);
});

test('checks the bypass actors of every ruleset, across pages', async () => {
  const ids = Array.from({ length: 101 }, (_, i) => i + 1);
  github.route(`GET ${REPO}/rulesets`, (request) => {
    const page = Number(new URL(request.path, 'http://x').searchParams.get('page'));
    return { status: 200, json: (page === 1 ? ids.slice(0, 100) : page === 2 ? ids.slice(100) : []).map((id) => ({ id })) };
  });
  for (const id of ids) {
    const bypass_actors = id === 101 ? [{ actor_type: 'Integration', actor_id: APP_ID }] : [];
    github.route(`GET ${REPO}/rulesets/${id}`, ok({ id, name: `rs${id}`, bypass_actors }));
  }

  assert.equal(await warning('bypass'), `WARN ${TITLES.bypass}: the App (ID ${APP_ID}) can bypass ruleset "rs101"`);
  assert.ok(github.requests.some((r) => r.path.startsWith(`${REPO}/rulesets?includes_parents=true`)), 'includes org rulesets');
});

test('warns when the repo has repository secrets', async () => {
  github.route(`GET ${REPO}/actions/secrets`, ok({ total_count: 1, secrets: [{ name: 'NPM_TOKEN' }] }));

  assert.equal(await warning('repoSecrets'), `WARN ${TITLES.repoSecrets}: workflows on any branch can read repository secrets NPM_TOKEN`);
});

function environment(name, deployment_branch_policy, { secrets = ['DEPLOY_KEY'], policies = [] } = {}) {
  github.route(`GET ${REPO}/environments/${encodeURIComponent(name)}/secrets`, ok({ total_count: secrets.length, secrets: secrets.map((s) => ({ name: s })) }));
  github.route(`GET ${REPO}/environments/${encodeURIComponent(name)}/deployment-branch-policies`, ok({ total_count: policies.length, branch_policies: policies }));
  return { name, deployment_branch_policy };
}

test('warns when an environment with secrets can deploy from any branch', async () => {
  github.route(`GET ${REPO}/environments`, ok({ total_count: 1, environments: [environment('production', null)] }));

  assert.equal(await warning('environments'), `WARN ${TITLES.environments}: environments with secrets not limited to main: production (deploys from any branch)`);
});

test('warns when an environment with secrets deploys from protected branches', async () => {
  const env = environment('staging', { protected_branches: true, custom_branch_policies: false });
  github.route(`GET ${REPO}/environments`, ok({ total_count: 1, environments: [env] }));

  assert.match(await warning('environments'), /: environments with secrets not limited to main: staging \(deploys from any protected branch\)$/);
});

test('warns when an environment\'s branch policies allow more than the default branch', async () => {
  const env = environment('prod env', { protected_branches: false, custom_branch_policies: true }, {
    policies: [{ name: 'main', type: 'branch' }, { name: 'release/*', type: 'branch' }, { name: 'v*', type: 'tag' }],
  });
  github.route(`GET ${REPO}/environments`, ok({ total_count: 1, environments: [env] }));

  assert.match(await warning('environments'), /: environments with secrets not limited to main: prod env \(deploys from branch release\/\*, tag v\*\)$/);
});

test('accepts environments limited to the default branch, and environments without secrets', async () => {
  github.route(`GET ${REPO}/environments`, ok({
    total_count: 2,
    environments: [
      environment('production', { protected_branches: false, custom_branch_policies: true }, { policies: [{ name: 'main', type: 'branch' }] }),
      environment('preview', null, { secrets: [] }),
    ],
  }));

  const { code, stdout } = await checkRepo();

  assert.equal(code, 0);
  assert.equal(line(stdout, 'environments'), `PASS ${TITLES.environments}`);
});

test('warns when the repo has self-hosted runners', async () => {
  github.route(`GET ${REPO}/actions/runners`, ok({ total_count: 1, runners: [{ name: 'my-runner', labels: [{ name: 'self-hosted' }] }] }));

  assert.equal(await warning('runners'), `WARN ${TITLES.runners}: the repo can use self-hosted runners my-runner`);
});

test('in an organization, also checks organization secrets and runner groups', async () => {
  github.route(`GET ${REPO}`, ok({ default_branch: 'main', owner: { login: 'acme', type: 'Organization' } }));
  github.route(`GET ${REPO}/actions/organization-secrets`, ok({ total_count: 1, secrets: [{ name: 'ORG_TOKEN' }] }));
  github.route('GET /orgs/acme/actions/runner-groups', ok({ total_count: 1, runner_groups: [{ id: 7, name: 'Default' }] }));
  github.route('GET /orgs/acme/actions/runner-groups/7/runners', ok({ total_count: 1, runners: [{ name: 'org-runner' }] }));

  const { code, stdout } = await checkRepo();

  assert.equal(code, 0);
  assert.equal(line(stdout, 'repoSecrets'), `WARN ${TITLES.repoSecrets}: workflows on any branch can read organization secrets ORG_TOKEN`);
  assert.equal(line(stdout, 'runners'), `WARN ${TITLES.runners}: the repo can use self-hosted runners org-runner`);
  assert.ok(github.requests.some((r) => r.path.startsWith('/orgs/acme/actions/runner-groups?visible_to_repository=widget')));
});

async function cannotRun(env = {}) {
  const result = await checkRepo(['acme/widget'], env);
  assert.equal(result.code, 1, 'the check itself failed');
  assert.equal(result.stdout, '', 'no partial report');
  assert.ok(!(result.stdout + result.stderr).includes(OWNER_TOKEN), 'token not printed');
  return result.stderr;
}

test('fails when GitHub rejects the owner\'s credentials', async () => {
  github.route('GET /user', () => ({ status: 401, json: { message: 'Bad credentials' } }));

  assert.match(await cannotRun(), /HTTP 401 Bad credentials.*credentials were rejected/);
});

test('fails when the owner has no access to the repo', async () => {
  github.route(`GET ${REPO}`, notFound);

  assert.match(await cannotRun(), /GET \/repos\/acme\/widget: HTTP 404 Not Found \(no access/);
});

test('fails when a requirement can\'t be read', async () => {
  github.route(`GET ${REPO}/actions/secrets`, () => ({ status: 403, json: { message: 'Resource not accessible by integration' } }));

  assert.match(await cannotRun(), /actions\/secrets: HTTP 403/);
});

test('fails when a ruleset\'s bypass actors are hidden', async () => {
  github.route(`GET ${REPO}/rulesets/1`, ok({ id: 1, name: 'main' }));

  assert.match(await cannotRun(), /no bypass_actors/);
});

test('fails when the GitHub API can\'t be reached', async () => {
  await github.close();

  assert.match(await cannotRun(), /failed: ECONNREFUSED/);
});

test('fails when the App config is missing', async () => {
  home = await makeAppHome({ withConfig: false });

  assert.match(await cannotRun(), /missing .*config\.json/);
});

/** A directory holding a fake `gh` that prints `token` for `gh auth token`. */
async function fakeGh(token, exitCode = 0) {
  const dir = await mkdtemp(path.join(tmpdir(), 'fake-gh-'));
  const gh = path.join(dir, 'gh');
  await writeFile(gh, `#!/bin/sh\n[ "$1 $2" = "auth token" ] && printf '%s\\n' '${token}'\nexit ${exitCode}\n`);
  await chmod(gh, 0o755);
  return dir;
}

test('uses the owner\'s gh login when GH_TOKEN and GITHUB_TOKEN are unset', async () => {
  const ghDir = await fakeGh(OWNER_TOKEN);

  const { code, stdout } = await checkRepo(['acme/widget'], { GH_TOKEN: undefined, PATH: ghDir });

  assert.equal(code, 0);
  assert.ok(!stdout.includes(OWNER_TOKEN));
  assert.equal(github.requests[0].headers.authorization, `Bearer ${OWNER_TOKEN}`);
});

test('fails without contacting GitHub when there are no owner credentials', async () => {
  const emptyDir = await mkdtemp(path.join(tmpdir(), 'no-gh-'));
  const signedOutGh = await fakeGh('', 1);

  for (const PATH of [emptyDir, signedOutGh]) {
    assert.match(await cannotRun({ GH_TOKEN: undefined, PATH }), /no GitHub credentials.*gh auth login/);
  }
  assert.equal(github.requests.length, 0);
});

test('rejects an argument that is not owner/repo', async () => {
  for (const args of [[], ['widget'], ['acme/widget', 'extra']]) {
    const { code, stdout, stderr } = await checkRepo(args);
    assert.equal(code, 1, JSON.stringify(args));
    assert.equal(stdout, '');
    assert.match(stderr, /usage: agent-sandboxes check-repo <owner\/repo>/);
  }
  assert.equal(github.requests.length, 0);
});

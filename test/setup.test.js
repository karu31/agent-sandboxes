// Black-box tests for repo setup, run by `new-sandbox` and by `setup <owner/repo>`,
// against a fake sbx.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { makeFakeSbx } from '../test-support/fake-sbx.js';
import { runCli } from '../test-support/run-cli.js';
import { startFakeGitHub } from '../test-support/fake-github.js';
import { makeAppHome } from '../test-support/app-home.js';
import { routeAppToken, routeCompliantRepo } from '../test-support/compliant-repo.js';

const IN_WORKSPACE = ['exec', '-w', '/home/agent/workspace', 'widget'];
const READ_ORIGIN = 'exec -w /home/agent/workspace widget git remote';
const READ_REPO_SETUP = 'exec -w /home/agent/workspace widget sh -c [ ! -e .agent-sandboxes/setup.json ]';
const BALANCED_POLICY = JSON.stringify({
  rules: [
    { id: 'default-package-managers', scope: 'global', resource_type: 'network', decision: 'allow', resources: ['registry.npmjs.org:443'] },
    { id: 'default-deny-all', scope: 'global', resource_type: 'network', decision: 'deny', resources: ['**'] },
  ],
});
const SETUP = JSON.stringify({
  steps: [
    { name: 'install', run: 'npm ci && npm run build' },
    { name: 'services', run: 'docker compose up --detach --wait' },
  ],
});

let github;
let home;
beforeEach(async () => {
  github = await startFakeGitHub();
  home = await makeAppHome();
  routeCompliantRepo(github, 'acme/widget');
  routeAppToken(github, 'acme/widget');
});
afterEach(() => github.close());

/** @param {{ repoSetup?: string, replies?: object }} opts repoSetup: the setup file in the sandbox's clone */
function fakeSbx({ repoSetup = '', replies = {} } = {}) {
  return makeFakeSbx({
    replies: {
      'policy ls': { stdout: BALANCED_POLICY },
      ls: { stdout: JSON.stringify([{ name: 'widget' }]) },
      [READ_ORIGIN]: { stdout: 'https://github.com/acme/widget.git\n' },
      [READ_REPO_SETUP]: { stdout: repoSetup },
      ...replies,
    },
  });
}

function run(args, sbx) {
  return runCli(args, {
    sbx: sbx.path,
    home: home.dir,
    githubApi: github.url,
    env: { GH_TOKEN: 'gho_ownertoken', GITHUB_TOKEN: undefined },
  });
}

async function writeOwnerSetup(text) {
  await mkdir(path.join(home.dir, 'setup', 'acme'), { recursive: true });
  await writeFile(path.join(home.dir, 'setup', 'acme', 'widget.json'), text);
}

/** The shell commands of the setup steps run in the sandbox's workspace, in order. */
async function stepsRun(sbx) {
  const prefix = JSON.stringify([...IN_WORKSPACE, 'bash']);
  return (await sbx.calls())
    .filter((args) => JSON.stringify(args.slice(0, 5)) === prefix)
    .map((args) => args.at(-1));
}

test('new-sandbox runs the setup steps the repo defines, in the sandbox, after cloning', async () => {
  const sbx = await fakeSbx({ repoSetup: SETUP });

  const { code, stdout } = await run(['new-sandbox', 'acme/widget'], sbx);

  assert.equal(code, 0);
  assert.deepEqual(await stepsRun(sbx), ['npm ci && npm run build', 'docker compose up --detach --wait']);
  const calls = (await sbx.calls()).map((args) => args.join(' '));
  assert.ok(calls.findIndex((c) => c.includes('git clone')) < calls.findIndex((c) => c.includes('npm ci')));
  assert.match(stdout, /^Setup finished: install, services$/m);
  assert.match(stdout, /^SSH host: widget\.sbx$/m);
});

test('new-sandbox runs nothing more and reports no setup when none is defined', async () => {
  const sbx = await fakeSbx();

  const { code, stdout, stderr } = await run(['new-sandbox', 'acme/widget'], sbx);

  assert.equal(code, 0);
  assert.deepEqual(await stepsRun(sbx), []);
  assert.match(stdout, /Sandbox widget is ready, with acme\/widget cloned in \/home\/agent\/workspace\.\nSSH host: widget\.sbx\n$/);
  assert.doesNotMatch(stderr, /setup|setting up/i);
});

test('a failing step stops new-sandbox, which names it, keeps the sandbox and says how to retry', async () => {
  const sbx = await fakeSbx({
    repoSetup: SETUP,
    replies: { [`${IN_WORKSPACE.join(' ')} bash -eo pipefail -c npm ci`]: { exitCode: 7 } },
  });

  const { code, stdout, stderr } = await run(['new-sandbox', 'acme/widget'], sbx);

  assert.equal(code, 1);
  assert.match(stderr, /setup step "install" failed: .*exit code 7/);
  assert.match(stderr, /widget is kept.*`agent-sandboxes setup acme\/widget`/s);
  assert.match(stderr, /widget\.sbx/);
  assert.doesNotMatch(stderr, /sbx rm/);
  assert.doesNotMatch(stdout, /is ready|Setup finished/);
  assert.deepEqual(await stepsRun(sbx), ['npm ci && npm run build']);
  assert.ok(!(await sbx.calls()).some((args) => args[0] === 'rm' || args[0] === 'stop'));
});

test('setup runs the steps again in the existing sandbox, without creating or cloning anything', async () => {
  const sbx = await fakeSbx({ repoSetup: SETUP });

  const { code, stdout } = await run(['setup', 'acme/widget'], sbx);

  assert.equal(code, 0);
  assert.deepEqual(await stepsRun(sbx), ['npm ci && npm run build', 'docker compose up --detach --wait']);
  assert.ok((await sbx.calls()).every((args) => ['ls', 'exec'].includes(args[0]) && !args.includes('clone')));
  assert.equal(stdout, 'Setup finished in widget: install, services\n');
});

test('setup names the failing step and how to retry', async () => {
  const sbx = await fakeSbx({
    repoSetup: SETUP,
    replies: { [`${IN_WORKSPACE.join(' ')} bash -eo pipefail -c docker compose`]: { exitCode: 1 } },
  });

  const { code, stdout, stderr } = await run(['setup', 'acme/widget'], sbx);

  assert.equal(code, 1);
  assert.equal(stdout, '');
  assert.match(stderr, /setup step "services" failed/);
  assert.match(stderr, /widget is kept.*`agent-sandboxes setup acme\/widget`/s);
});

test('the owner\'s setup file for the repo wins over the repo\'s own', async () => {
  await writeOwnerSetup(`\uFEFF${JSON.stringify({ steps: [{ name: 'deps', run: 'make deps' }] })}`);

  for (const command of ['new-sandbox', 'setup']) {
    const sbx = await fakeSbx({ repoSetup: SETUP });
    const { code, stdout } = await run([command, 'acme/widget'], sbx);
    assert.equal(code, 0);
    assert.deepEqual(await stepsRun(sbx), ['make deps']);
    assert.match(stdout, /^Setup finished.*: deps$/m);
  }
});

test('an invalid owner setup file stops new-sandbox before it calls sbx', async () => {
  const invalid = [
    ['{', /widget\.json is not valid JSON/],
    ['null', /widget\.json has no "steps" list/],
    ['{"steps":[]}', /widget\.json has no "steps" list/],
    ['{"steps":[{"run":"true"}]}', /step 1 needs a one-line "name"/],
    ['{"steps":[{"name":"a\\u001b[2J","run":"true"}]}', /step 1 needs a one-line "name"/],
    ['{"steps":[{"name":"install"}]}', /step "install" needs a "run" command/],
  ];
  for (const [text, message] of invalid) {
    await writeOwnerSetup(text);
    const sbx = await fakeSbx();
    const { code, stderr } = await run(['new-sandbox', 'acme/widget'], sbx);
    assert.equal(code, 1, text);
    assert.match(stderr, message);
    assert.deepEqual(await sbx.calls(), []);
  }
});

test('an invalid setup file in the repo runs no step and keeps the sandbox', async () => {
  const sbx = await fakeSbx({ repoSetup: '{"steps": [' });

  const { code, stderr } = await run(['new-sandbox', 'acme/widget'], sbx);

  assert.equal(code, 1);
  assert.match(stderr, /\.agent-sandboxes\/setup\.json in the sandbox is not valid JSON/);
  assert.match(stderr, /widget is kept/);
  assert.deepEqual(await stepsRun(sbx), []);
});

test('setup fails when the repo has no setup, naming both places to define it', async () => {
  const sbx = await fakeSbx();

  const { code, stderr } = await run(['setup', 'acme/widget'], sbx);

  assert.equal(code, 1);
  assert.match(stderr, /no setup is defined for acme\/widget/);
  assert.ok(stderr.includes('.agent-sandboxes/setup.json'));
  assert.ok(stderr.includes(path.join(home.dir, 'setup', 'acme', 'widget.json')));
});

test('setup runs nothing when the repo has no sandbox, and points to new-sandbox', async () => {
  await writeOwnerSetup(SETUP);
  const sbx = await fakeSbx({ replies: { ls: { stdout: JSON.stringify([{ name: 'other' }]) } } });

  const { code, stderr } = await run(['setup', 'acme/widget'], sbx);

  assert.equal(code, 1);
  assert.match(stderr, /there is no sandbox widget.*new-sandbox acme\/widget/);
  assert.deepEqual(await sbx.calls(), [['ls', '--json']]);
});

test('setup runs nothing in a sandbox that holds another repo of the same name', async () => {
  await writeOwnerSetup(SETUP);
  for (const origin of ['https://github.com/other/widget.git\n', 'https://github.com/acme/widget-2.git\n']) {
    const sbx = await fakeSbx({ replies: { [READ_ORIGIN]: { stdout: origin } } });

    const { code, stderr } = await run(['setup', 'acme/widget'], sbx);

    assert.equal(code, 1);
    assert.ok(stderr.includes(`the sandbox widget holds a clone of "${origin.trim()}", not of acme/widget`), stderr);
    assert.deepEqual(await stepsRun(sbx), []);
  }
});

test('setup accepts the repo\'s SSH remote, in any case', async () => {
  const sbx = await fakeSbx({ repoSetup: SETUP, replies: { [READ_ORIGIN]: { stdout: 'git@github.com:Acme/Widget.git\n' } } });

  assert.equal((await run(['setup', 'acme/widget'], sbx)).code, 0);
});

test('setup runs nothing in a sandbox whose clone is missing, and says to recreate it', async () => {
  await writeOwnerSetup(SETUP);
  const sbx = await fakeSbx({ replies: { [READ_ORIGIN]: { exitCode: 128 } } });

  const { code, stderr } = await run(['setup', 'acme/widget'], sbx);

  assert.equal(code, 1);
  assert.match(stderr, /cannot read the clone in the sandbox widget: .*exit code 128.*recreate/s);
  assert.deepEqual(await stepsRun(sbx), []);
});

test('new-sandbox installs the repo\'s Claude plugins before its setup steps, so a failing step doesn\'t skip them', async () => {
  const sbx = await fakeSbx({
    repoSetup: SETUP,
    replies: {
      [`${IN_WORKSPACE.join(' ')} sh -c if [ -f .claude/settings.json ];`]: { stdout: '{"enabledPlugins":{"skills@official":true}}' },
      [`${IN_WORKSPACE.join(' ')} bash`]: { exitCode: 1 },
    },
  });

  const { code, stderr } = await run(['new-sandbox', 'acme/widget'], sbx);

  assert.equal(code, 1);
  assert.match(stderr, /setup step "install" failed/);
  const calls = (await sbx.calls()).map((args) => args.join(' '));
  const plugin = calls.findIndex((call) => call.includes('claude plugin install skills@official'));
  const step = calls.findIndex((call) => call.includes('npm ci'));
  assert.ok(plugin !== -1 && plugin < step, calls.join('\n'));
});

test('an empty setup file in the repo is an error, not a repo without setup', {
  skip: process.platform === 'win32' && 'needs sh',
}, async () => {
  const sbx = await fakeSbx();
  await run(['new-sandbox', 'acme/widget'], sbx);
  const script = (await sbx.calls()).find((args) => args.join(' ').startsWith(READ_REPO_SETUP)).at(-1);

  // Run the script new-sandbox sends to the sandbox against real directories.
  const clone = await mkdtemp(path.join(tmpdir(), 'setup-clone-'));
  const output = () => execFileSync('sh', ['-c', script], { cwd: clone, encoding: 'utf8' });
  assert.equal(output(), '');
  await mkdir(path.join(clone, '.agent-sandboxes'));
  await writeFile(path.join(clone, '.agent-sandboxes', 'setup.json'), '');

  const withEmptyFile = await fakeSbx({ repoSetup: output() });
  const { code, stderr } = await run(['new-sandbox', 'acme/widget'], withEmptyFile);
  assert.equal(code, 1);
  assert.match(stderr, /setup\.json in the sandbox is not valid JSON/);
});

test('setup rejects bad arguments before calling sbx', async () => {
  const sbx = await fakeSbx();

  for (const args of [[], ['widget'], ['acme/widget', 'extra']]) {
    const { code, stderr } = await run(['setup', ...args], sbx);
    assert.equal(code, 1);
    assert.match(stderr, /usage: agent-sandboxes setup <owner\/repo>/);
  }
  assert.deepEqual(await sbx.calls(), []);
});

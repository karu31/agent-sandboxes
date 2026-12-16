// Black-box tests for `selftest` against a fake sbx.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { makeFakeSbx } from '../test-support/fake-sbx.js';
import { makeAppHome } from '../test-support/app-home.js';
import { runCli } from '../test-support/run-cli.js';

const repoFile = (rel) => fileURLToPath(new URL(`../${rel}`, import.meta.url));
const home = await makeAppHome();
const CLI = repoFile('bin/agent-sandboxes.js');
const SANDBOX = 'sandbox-fixture-selftest';
const IN_WORKSPACE = ['exec', '-w', '/home/agent/workspace', SANDBOX];

// The balanced preset, which doesn't allow the node-web kit's extra host.
const BALANCED_POLICY = JSON.stringify({
  rules: [
    { id: 'default-package-managers', scope: 'global', resource_type: 'network', decision: 'allow', resources: ['registry.npmjs.org:443'] },
    { id: 'default-deny-all', scope: 'global', resource_type: 'network', decision: 'deny', resources: ['**'] },
  ],
});

// `sbx ls --json` once the selftest sandbox exists.
const SANDBOX_LISTED = JSON.stringify([{ name: 'other-sandbox' }, { name: SANDBOX }]);

function fakeSbx(replies = {}) {
  return makeFakeSbx({ replies: { 'policy ls': { stdout: BALANCED_POLICY }, 'ls --json': { stdout: SANDBOX_LISTED }, ...replies } });
}

const summaryLines = (stdout) => stdout.split('\n').filter((line) => /^(PASS|FAIL|SKIP) /.test(line));

test('builds a base + node-web sandbox from the fixture, runs every check in it, reports and removes it', async () => {
  const sbx = await fakeSbx();

  const { code, stdout } = await runCli(['selftest'], { sbx: sbx.path, home: home.dir });

  assert.equal(code, 0);
  const calls = await sbx.calls();
  // Merging the Claude user settings is covered in new-sandbox.test.js.
  calls.splice(calls.findIndex((args) => args.join(' ').startsWith(`exec ${SANDBOX} sh -c `)), 1);
  assert.deepEqual(calls, [
    ['policy', 'ls', '--json'],
    ['policy', 'allow', 'network', 'playwright.download.prss.microsoft.com:443'],
    ['create', '--name', SANDBOX, '--skills=off', 'claude', '--kit', repoFile('kits/base'), '--kit', repoFile('kits/node-web')],
    ['secret', 'set', 'github', '--sandbox', SANDBOX, '--command', `"${process.execPath}" "${CLI}" mint-token karu31/sandbox-fixture`],
    ['exec', SANDBOX, 'git', 'config', '--global', 'user.name', 'my-agents[bot]'],
    ['exec', SANDBOX, 'git', 'config', '--global', 'user.email', '987654+my-agents[bot]@users.noreply.github.com'],
    [...IN_WORKSPACE, 'git', 'clone', 'https://github.com/karu31/sandbox-fixture.git', '.'],
    [...IN_WORKSPACE, 'mise', 'install'],
    [...IN_WORKSPACE, 'pnpm', 'install', '--frozen-lockfile'],
    [...IN_WORKSPACE, 'pnpm', 'exec', 'playwright', 'install', 'chromium'],
    [...IN_WORKSPACE, 'docker', 'compose', 'up', '--detach', '--wait'],
    [...IN_WORKSPACE, 'pnpm', 'test'],
    [...IN_WORKSPACE, 'pnpm', 'e2e'],
    ['ls', '--json'],
    ['rm', '-f', SANDBOX],
  ]);
  assert.deepEqual(summaryLines(stdout), [
    'PASS create sandbox',
    'PASS install',
    'PASS compose up',
    'PASS vitest',
    'PASS playwright',
  ]);
  assert.match(stdout, /^selftest passed$/m);
});

test('reports a failing check, skips the checks that need it, still runs the others and removes the sandbox', async () => {
  const sbx = await fakeSbx({ [`exec -w /home/agent/workspace ${SANDBOX} docker compose up`]: { exitCode: 1 } });

  const { code, stdout } = await runCli(['selftest'], { sbx: sbx.path, home: home.dir });

  assert.equal(code, 1);
  assert.deepEqual(summaryLines(stdout), [
    'PASS create sandbox',
    'PASS install',
    'FAIL compose up',
    'SKIP vitest',
    'PASS playwright',
  ]);
  assert.match(stdout, /^selftest failed: 2 of 5 checks did not pass$/m);
  const calls = await sbx.calls();
  assert.equal(calls.some((args) => args.includes('test')), false, 'vitest must not run without Postgres');
  assert.ok(calls.some((args) => args.at(-1) === 'e2e'));
  assert.deepEqual(calls.at(-1), ['rm', '-f', SANDBOX]);
});

test('skips every check when the sandbox cannot be set up, and removes what was created', async () => {
  const sbx = await fakeSbx({ 'exec -w /home/agent/workspace': { exitCode: 1 } });

  const { code, stdout, stderr } = await runCli(['selftest'], { sbx: sbx.path, home: home.dir });

  assert.equal(code, 1);
  assert.deepEqual(summaryLines(stdout), [
    'FAIL create sandbox',
    'SKIP install',
    'SKIP compose up',
    'SKIP vitest',
    'SKIP playwright',
  ]);
  assert.match(stderr, /the sandbox sandbox-fixture-selftest is incomplete/);
  const calls = await sbx.calls();
  assert.deepEqual(calls.slice(-3), [
    [...IN_WORKSPACE, 'git', 'clone', 'https://github.com/karu31/sandbox-fixture.git', '.'],
    ['ls', '--json'],
    ['rm', '-f', SANDBOX],
  ]);
});

test('does not try to remove a sandbox that was never created', async () => {
  const sbx = await fakeSbx({ create: { exitCode: 1 }, 'ls --json': { stdout: JSON.stringify([{ name: 'other-sandbox' }]) } });

  const { code, stdout } = await runCli(['selftest'], { sbx: sbx.path, home: home.dir });

  assert.equal(code, 1);
  assert.match(stdout, /^FAIL create sandbox$/m);
  assert.deepEqual((await sbx.calls()).at(-1), ['ls', '--json']);
});

test('fails and says how to clean up when the sandbox cannot be removed', async () => {
  const sbx = await fakeSbx({ rm: { exitCode: 1 } });

  const { code, stdout, stderr } = await runCli(['selftest'], { sbx: sbx.path, home: home.dir });

  assert.equal(code, 1);
  assert.deepEqual(summaryLines(stdout).map((line) => line.split(' ')[0]), ['PASS', 'PASS', 'PASS', 'PASS', 'PASS']);
  assert.match(stdout, /^sandbox sandbox-fixture-selftest was not removed$/m);
  assert.match(stderr, /sbx rm -f sandbox-fixture-selftest/);
});

test('with --ref, checks out that fixture branch before running the checks', async () => {
  const sbx = await fakeSbx();

  const { code } = await runCli(['selftest', '--ref', 'feat/fixture-app'], { sbx: sbx.path, home: home.dir });

  assert.equal(code, 0);
  const calls = await sbx.calls();
  const clone = calls.findIndex((args) => args.includes('clone'));
  assert.deepEqual(calls.slice(clone + 1, clone + 3), [
    [...IN_WORKSPACE, 'git', 'checkout', 'feat/fixture-app'],
    [...IN_WORKSPACE, 'mise', 'install'],
  ]);
});

test('with --repo, uses that copy of the fixture for the token and the clone', async () => {
  for (const args of [['--repo', 'acme/my-fixture', '--ref', 'next'], ['--ref', 'next', '--repo', 'acme/my-fixture']]) {
    const sbx = await fakeSbx();

    const { code } = await runCli(['selftest', ...args], { sbx: sbx.path, home: home.dir });

    assert.equal(code, 0);
    const calls = await sbx.calls();
    assert.match(calls.find((call) => call[0] === 'secret').at(-1), / mint-token acme\/my-fixture$/);
    const clone = calls.findIndex((call) => call.includes('clone'));
    assert.deepEqual(calls.slice(clone, clone + 2), [
      [...IN_WORKSPACE, 'git', 'clone', 'https://github.com/acme/my-fixture.git', '.'],
      [...IN_WORKSPACE, 'git', 'checkout', 'next'],
    ]);
    assert.deepEqual(calls.at(-1), ['rm', '-f', SANDBOX]);
  }
});

test('rejects bad arguments before calling sbx', async () => {
  const sbx = await fakeSbx();

  for (const args of [['acme/widget'], ['--ref'], ['--ref', '-b'], ['--ref', 'main', 'extra'], ['--ref', 'a', '--ref', 'b'], ['--repo'], ['--repo', 'widget']]) {
    const { code, stdout, stderr } = await runCli(['selftest', ...args], { sbx: sbx.path, home: home.dir });
    assert.equal(code, 1, `exit code for ${JSON.stringify(args)}`);
    assert.equal(stdout, '');
    assert.match(stderr, /usage: agent-sandboxes selftest \[--repo <owner\/repo>\] \[--ref <branch>\]/);
  }
  assert.deepEqual(await sbx.calls(), []);
});

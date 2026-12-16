// Black-box tests for `new-sandbox <owner/repo> [options]` against a fake sbx.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { makeFakeSbx } from '../test-support/fake-sbx.js';
import { runCli } from '../test-support/run-cli.js';
import { startFakeGitHub } from '../test-support/fake-github.js';
import { makeAppHome } from '../test-support/app-home.js';
import { APP_TOKEN, ok, routeAppToken, routeCompliantRepo } from '../test-support/compliant-repo.js';

const repoFile = (rel) => fileURLToPath(new URL(`../${rel}`, import.meta.url));
const CLI = repoFile('bin/agent-sandboxes.js');
const BASE_KIT = repoFile('kits/base');

// What `sbx policy ls --json` reports once `sbx policy init balanced` has run.
const BALANCED_POLICY = JSON.stringify({
  rules: [
    { id: 'default-ai-services', scope: 'global', resource_type: 'network', decision: 'allow', resources: ['api.anthropic.com:443'] },
    { id: 'default-package-managers', scope: 'global', resource_type: 'network', decision: 'allow', resources: ['registry.npmjs.org:443'] },
    { id: 'default-fs-read-allow-all', scope: 'global', resource_type: 'filesystem:read', decision: 'allow', resources: ['**'] },
    { id: 'default-deny-all', scope: 'global', resource_type: 'network', decision: 'deny', resources: ['**'] },
  ],
});

function fakeSbx(replies = {}) {
  return makeFakeSbx({ replies: { 'policy ls': { stdout: BALANCED_POLICY }, ...replies } });
}

// new-sandbox runs check-repo first, so every test gets a fake GitHub where
// acme/widget meets the repo requirements, and owner credentials for it.
let github;
let home;
beforeEach(async () => {
  github = await startFakeGitHub();
  home = await makeAppHome();
  routeCompliantRepo(github, 'acme/widget');
  routeAppToken(github, 'acme/widget');
});
afterEach(() => github.close());

// How new-sandbox reads the clone's Claude settings, and what it runs to install plugins.
const IN_WORKSPACE = ['exec', '-w', '/home/agent/workspace', 'widget'];
const READ_SETTINGS = [...IN_WORKSPACE, 'sh', '-c', 'if [ -f .claude/settings.json ]; then cat .claude/settings.json; fi'];
// The last call: new-sandbox looks for the repo's setup steps (setup.test.js).
const READ_SETUP = [...IN_WORKSPACE, 'sh', '-c', '[ ! -e .agent-sandboxes/setup.json ] || { cat .agent-sandboxes/setup.json && echo; }'];
const REGISTER_MARKETPLACES = [...IN_WORKSPACE, 'env', 'CLAUDE_CODE_SYNC_PLUGIN_INSTALL=1', 'claude', '-p', '/usage'];
const installPlugin = (id) => [...IN_WORKSPACE, 'claude', 'plugin', 'install', id, '--scope', 'project'];

/** A fake sbx whose sandbox has a clone with this .claude/settings.json. */
function fakeSbxWithSettings(settings, replies = {}) {
  return fakeSbx({ [READ_SETTINGS.join(' ')]: { stdout: settings }, ...replies });
}

async function callsAfterClone(sbx) {
  const calls = await sbx.calls();
  return calls.slice(calls.findIndex((args) => args.includes('clone')) + 1);
}

function newSandbox(args, sbx) {
  return runCli(['new-sandbox', ...args], {
    sbx: sbx.path,
    home: home.dir,
    githubApi: github.url,
    env: { GH_TOKEN: 'gho_ownertoken', GITHUB_TOKEN: undefined },
  });
}

test('creates a mountless sandbox with the base kit, scoped token, bot identity and a clone, then prints the SSH host', async () => {
  const sbx = await fakeSbx();

  const { code, stdout } = await newSandbox(['acme/widget'], sbx);

  assert.equal(code, 0);
  const calls = await sbx.calls();
  // The last call looks for the repo's setup file in the clone: there's none.
  assert.match(calls.pop().join(' '), /^exec -w \/home\/agent\/workspace widget sh -c .*\.agent-sandboxes\/setup\.json/);
  const [mergeSettings] = calls.splice(calls.findIndex((args) => args.join(' ').startsWith('exec widget sh -c ')), 1);
  assert.match(mergeSettings.at(-1), /claude-user-settings\.json/);
  assert.deepEqual(calls, [
    ['policy', 'ls', '--json'],
    ['create', '--name', 'widget', '--skills=off', 'claude', '--kit', BASE_KIT],
    ['secret', 'set', 'github', '--sandbox', 'widget', '--command', `"${process.execPath}" "${CLI}" mint-token acme/widget`],
    ['exec', 'widget', 'git', 'config', '--global', 'user.name', 'my-agents[bot]'],
    ['exec', 'widget', 'git', 'config', '--global', 'user.email', '987654+my-agents[bot]@users.noreply.github.com'],
    ['exec', '-w', '/home/agent/workspace', 'widget', 'git', 'clone', 'https://github.com/acme/widget.git', '.'],
    READ_SETTINGS,
  ]);
  assert.match(stdout, /^SSH host: widget\.sbx$/m);
});

test('merges the base kit\'s user settings into the sandbox\'s, keeping the ones already there', async (t) => {
  const sbx = await fakeSbx();
  await newSandbox(['acme/widget'], sbx);
  const script = (await sbx.calls()).find((args) => args.join(' ').startsWith('exec widget sh -c ')).at(-1);
  const dir = await mkdtemp(path.join(tmpdir(), 'user-settings-'));
  t.after(() => rm(dir, { recursive: true }));
  const file = path.join(dir, '.claude/settings.json');
  const stock = {
    hooks: { Stop: [{ hooks: [{ type: 'command', command: 'stock-hook' }] }] },
    statusLine: { type: 'command', command: 'stock-status' },
    permissions: { defaultMode: 'bypassPermissions' },
  };
  await mkdir(path.dirname(file));
  await writeFile(file, JSON.stringify(stock));

  // Run the script here, reading example settings instead of the image's file.
  const kit = { theme: 'dark', permissions: { deny: ['NotebookEdit'] } };
  const kitFile = path.join(dir, 'user-settings.json');
  await writeFile(kitFile, JSON.stringify(kit));
  const local = script.replace('/usr/local/share/agent-sandboxes/claude-user-settings.json', `'${kitFile}'`);
  await promisify(execFile)('sh', ['-c', local], { env: { ...process.env, HOME: dir } });

  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), {
    ...stock, ...kit, permissions: { ...stock.permissions, ...kit.permissions },
  });
});

test('stops before calling sbx when the App config has no bot identity', async () => {
  for (const [options, message] of [
    [{ appSlug: '' }, /config\.json has no valid appSlug/],
    [{ appSlug: 'My Agents' }, /config\.json has no valid appSlug/],
    [{ botUserId: null }, /config\.json has no numeric botUserId/],
  ]) {
    home = await makeAppHome(options);
    const sbx = await fakeSbx();

    const { code, stderr } = await newSandbox(['acme/widget'], sbx);

    assert.equal(code, 1);
    assert.match(stderr, message);
    assert.deepEqual(await sbx.calls(), []);
  }
});

test('installs the Claude plugins the repo enables, after registering their marketplaces', async () => {
  const sbx = await fakeSbxWithSettings(JSON.stringify({
    enabledPlugins: { 'skills@official': true, 'unwanted@official': false, 'tools@acme': true },
  }));

  const { code, stdout } = await newSandbox(['acme/widget'], sbx);

  assert.equal(code, 0);
  assert.deepEqual(await callsAfterClone(sbx), [
    READ_SETTINGS,
    REGISTER_MARKETPLACES,
    installPlugin('skills@official'),
    installPlugin('tools@acme'),
    READ_SETUP,
  ]);
  assert.match(stdout, /^Claude plugins: skills@official, tools@acme$/m);
});

test('installs no plugins when the repo\'s Claude settings enable none', async () => {
  const sbx = await fakeSbxWithSettings(JSON.stringify({ permissions: {}, enabledPlugins: { 'skills@official': false } }));

  const { code, stdout } = await newSandbox(['acme/widget'], sbx);

  assert.equal(code, 0);
  assert.deepEqual(await callsAfterClone(sbx), [READ_SETTINGS, READ_SETUP]);
  assert.doesNotMatch(stdout, /Claude plugins/);
});

test('warns about a plugin that can\'t be installed, installs the others and still prints the SSH host', async () => {
  const sbx = await fakeSbxWithSettings(JSON.stringify({ enabledPlugins: { 'typo@official': true, 'skills@official': true } }), {
    [installPlugin('typo@official').join(' ')]: { exitCode: 1 },
  });

  const { code, stdout, stderr } = await newSandbox(['acme/widget'], sbx);

  assert.equal(code, 0);
  assert.match(stderr, /could not install the Claude plugin typo@official/);
  assert.match(stdout, /^Claude plugins: skills@official$/m);
  assert.match(stdout, /^SSH host: widget\.sbx$/m);
});

test('never passes sbx a plugin name from the repo that could be read as an option', async () => {
  const sbx = await fakeSbxWithSettings(JSON.stringify({ enabledPlugins: { '--yes@official': true } }));

  const { code, stderr } = await newSandbox(['acme/widget'], sbx);

  assert.equal(code, 0);
  assert.match(stderr, /"--yes@official" is not a plugin@marketplace name/);
  assert.deepEqual(await callsAfterClone(sbx), [READ_SETTINGS, READ_SETUP]);
});

test('warns and still prints the SSH host when the repo\'s Claude settings aren\'t valid JSON', async () => {
  const sbx = await fakeSbxWithSettings('{ oops');

  const { code, stdout, stderr } = await newSandbox(['acme/widget'], sbx);

  assert.equal(code, 0);
  assert.match(stderr, /\.claude\/settings\.json is not valid JSON/);
  assert.match(stdout, /^SSH host: widget\.sbx$/m);
});

test('adds the stack kit after base when --stack names a kit in kits/', async (t) => {
  const stack = `test-stack-${process.pid}`;
  await mkdir(repoFile(`kits/${stack}`));
  t.after(() => rm(repoFile(`kits/${stack}`), { recursive: true }));
  await writeFile(repoFile(`kits/${stack}/${stack}.yaml`), 'kind: mixin\n');
  const sbx = await fakeSbx();

  const { code } = await newSandbox(['acme/widget', '--stack', stack], sbx);

  assert.equal(code, 0);
  const create = (await sbx.calls()).find((args) => args[0] === 'create');
  assert.deepEqual(create, ['create', '--name', 'widget', '--skills=off', 'claude', '--kit', BASE_KIT, '--kit', repoFile(`kits/${stack}`)]);
});

test('passes --memory and --cpus to sbx create', async () => {
  const cases = [
    [['--memory', '8g', '--cpus', '4'], ['--memory', '8g', '--cpus', '4']],
    [['--cpus', '2'], ['--cpus', '2']],
    [['--memory', '1.5GiB'], ['--memory', '1.5GiB']],
  ];
  for (const [options, passed] of cases) {
    const sbx = await fakeSbx();

    const { code, stdout } = await newSandbox(['acme/widget', ...options], sbx);

    assert.equal(code, 0);
    const create = (await sbx.calls()).find((args) => args[0] === 'create');
    assert.deepEqual(create, ['create', '--name', 'widget', '--skills=off', ...passed, 'claude', '--kit', BASE_KIT]);
    assert.match(stdout, /^SSH host: widget\.sbx$/m);
  }
});

test('combines --stack with the resource options, in any order', async () => {
  const sbx = await fakeSbx();

  const { code } = await newSandbox(['acme/widget', '--cpus', '4', '--stack', 'node-web', '--memory', '8g'], sbx);

  assert.equal(code, 0);
  const create = (await sbx.calls()).find((args) => args[0] === 'create');
  assert.deepEqual(create, [
    'create', '--name', 'widget', '--skills=off', '--memory', '8g', '--cpus', '4', 'claude', '--kit', BASE_KIT, '--kit', repoFile('kits/node-web'),
  ]);
});

test('rejects a malformed --memory or --cpus, naming the value, before calling sbx', async () => {
  const sbx = await fakeSbx();
  const badValues = [
    ...['lots', '8', '8x', '-1g', ''].map((value) => ['--memory', value]),
    ...['four', '1.5', '-1', '010', ''].map((value) => ['--cpus', value]),
  ];

  for (const [option, value] of badValues) {
    const { code, stdout, stderr } = await newSandbox(['acme/widget', option, value], sbx);
    assert.equal(code, 1, `exit code for ${option} ${JSON.stringify(value)}`);
    assert.equal(stdout, '');
    assert.ok(stderr.includes(`invalid ${option} "${value}"`), stderr);
  }
  assert.deepEqual(await sbx.calls(), []);
  assert.equal(github.requests.length, 0);
});

test('stops when sbx create refuses the sandbox, e.g. more memory than the host has', async () => {
  const sbx = await fakeSbx({ create: { exitCode: 1 } });

  const { code, stdout, stderr } = await newSandbox(['acme/widget', '--memory', '900g'], sbx);

  assert.equal(code, 1);
  assert.doesNotMatch(stdout, /SSH host/);
  assert.match(stderr, /sbx create widget failed/);
  assert.doesNotMatch(stderr, /incomplete/);
  assert.deepEqual((await sbx.calls()).map((args) => args[0]), ['policy', 'create']);
});

test('allows the node-web kit\'s extra network destinations in the global policy before creating the sandbox', async () => {
  const sbx = await fakeSbx();

  const { code } = await newSandbox(['acme/widget', '--stack', 'node-web'], sbx);

  assert.equal(code, 0);
  assert.deepEqual((await sbx.calls()).slice(0, 3), [
    ['policy', 'ls', '--json'],
    ['policy', 'allow', 'network', 'playwright.download.prss.microsoft.com:443'],
    ['create', '--name', 'widget', '--skills=off', 'claude', '--kit', BASE_KIT, '--kit', repoFile('kits/node-web')],
  ]);
});

test('leaves the global policy alone when it already allows the stack kit\'s destinations', async () => {
  const policy = JSON.parse(BALANCED_POLICY);
  policy.rules.splice(2, 0, {
    id: 'f00d', scope: 'global', resource_type: 'network', decision: 'allow', resources: ['playwright.download.prss.microsoft.com:443'],
  });
  const sbx = await fakeSbx({ 'policy ls': { stdout: JSON.stringify(policy) } });

  const { code } = await newSandbox(['acme/widget', '--stack', 'node-web'], sbx);

  assert.equal(code, 0);
  assert.deepEqual((await sbx.calls()).slice(0, 2).map((args) => args[0] + ' ' + args[1]), ['policy ls', 'create --name']);
});

test('rejects an unknown stack kit before calling sbx', async () => {
  const sbx = await fakeSbx();

  const { code, stdout, stderr } = await newSandbox(['acme/widget', '--stack', 'no-such-kit'], sbx);

  assert.equal(code, 1);
  assert.equal(stdout, '');
  assert.match(stderr, /unknown stack kit: no-such-kit/);
  assert.deepEqual(await sbx.calls(), []);
});

test('initializes the balanced network policy when sbx has no global policy yet', async () => {
  const sbx = await fakeSbx({ 'policy ls': { stdout: JSON.stringify({ rules: [] }) } });

  const { code } = await newSandbox(['acme/widget'], sbx);

  assert.equal(code, 0);
  const calls = await sbx.calls();
  assert.deepEqual(calls.slice(0, 3).map((args) => args.slice(0, 3)), [
    ['policy', 'ls', '--json'],
    ['policy', 'init', 'balanced'],
    ['create', '--name', 'widget'],
  ]);
});

test('refuses to create a sandbox when the global network policy is not balanced', async () => {
  const allowAll = JSON.stringify({
    rules: [{ id: 'default-allow-all', scope: 'global', resource_type: 'network', decision: 'allow', resources: ['**'] }],
  });
  const sbx = await fakeSbx({ 'policy ls': { stdout: allowAll } });

  const { code, stdout, stderr } = await newSandbox(['acme/widget'], sbx);

  assert.equal(code, 1);
  assert.doesNotMatch(stdout, /SSH host/);
  assert.match(stderr, /not the balanced preset/);
  assert.deepEqual(await sbx.calls(), [['policy', 'ls', '--json']]);
});

test('names the sandbox after the repo in lowercase with sbx-safe characters', async () => {
  routeAppToken(github, 'Acme/My_Widget.js');
  const sbx = await fakeSbx();

  const { code, stdout } = await newSandbox(['Acme/My_Widget.js'], sbx);

  assert.equal(code, 0);
  const create = (await sbx.calls()).find((args) => args[0] === 'create');
  assert.deepEqual(create.slice(0, 3), ['create', '--name', 'my-widget-js']);
  assert.match(stdout, /^SSH host: my-widget-js\.sbx$/m);
});

test('stops at the first failing sbx call and prints no SSH host', async () => {
  const sbx = await fakeSbx({ 'secret set': { exitCode: 1 } });

  const { code, stdout, stderr } = await newSandbox(['acme/widget'], sbx);

  assert.equal(code, 1);
  assert.doesNotMatch(stdout, /SSH host/);
  assert.match(stderr, /sbx secret set failed/);
  assert.match(stderr, /sbx rm widget/);
  assert.deepEqual((await sbx.calls()).map((args) => args[0]), ['policy', 'create', 'secret']);
});

test('rejects bad arguments before calling sbx', async () => {
  const sbx = await fakeSbx();
  const badArgs = [
    [],
    ['widget'],
    ['acme/widget', 'extra'],
    ['acme/widget', '--stack'],
    ['acme/widget', '--stack', 'base'],
    ['acme/widget', '--stack', '../kits/base'],
    ['acme/widget', '--memory'],
    ['acme/widget', '--memory', '8g', '--cpus'],
    ['acme/widget', '--cpus', '2', '--cpus', '4'],
    ['acme/widget', '--disk', '10g'],
  ];

  for (const args of badArgs) {
    const { code, stdout } = await newSandbox(args, sbx);
    assert.equal(code, 1, `exit code for ${JSON.stringify(args)}`);
    assert.equal(stdout, '');
  }
  assert.deepEqual(await sbx.calls(), []);
  assert.equal(github.requests.length, 0);
});

test('stops before calling sbx, with the reason, when it can\'t mint a token for the repo', async () => {
  const notInstalled = () => ({ status: 404, json: { message: 'Not Found' } });
  const cases = [
    [{}, notInstalled, /the GitHub App is not installed on acme\/widget/],
    [{ withConfig: false }, ok({ id: 777 }), /config\.json/],
    [{ withKey: false }, ok({ id: 777 }), /private-key\.pem/],
  ];
  for (const [homeOptions, installation, reason] of cases) {
    home = await makeAppHome(homeOptions);
    github.route('GET /repos/acme/widget/installation', installation);
    const sbx = await fakeSbx();

    const { code, stdout, stderr } = await newSandbox(['acme/widget'], sbx);

    assert.equal(code, 1);
    assert.match(stderr, reason);
    assert.doesNotMatch(stderr, /incomplete/);
    assert.doesNotMatch(stdout, /SSH host/);
    assert.deepEqual(await sbx.calls(), []);
  }
});

test('never prints the token it mints to check the App', async () => {
  const sbx = await fakeSbx();

  const { code, stdout, stderr } = await newSandbox(['acme/widget'], sbx);

  assert.equal(code, 0);
  assert.ok(github.requests.some((request) => request.method === 'POST' && request.path === '/app/installations/777/access_tokens'));
  assert.ok(!(stdout + stderr + JSON.stringify(await sbx.calls())).includes(APP_TOKEN));
});

test('checks the repo against the repo requirements before creating the sandbox', async () => {
  // A failing first sbx call stops new-sandbox, so a report proves the check ran first.
  const sbx = await fakeSbx({ 'policy ls': { exitCode: 1 } });

  const { code, stdout } = await newSandbox(['acme/widget'], sbx);

  assert.equal(code, 1);
  assert.match(stdout, /^Checking acme\/widget against the repo requirements:\nPASS default branch ruleset/);
  assert.match(stdout, /^6 of 6 requirements met$/m);
  assert.ok(github.requests.some((r) => r.path === '/repos/acme/widget'));
});

test('shows unmet requirements and still creates the sandbox', async () => {
  github.route('GET /repos/acme/widget/actions/secrets', () => ({ status: 200, json: { total_count: 1, secrets: [{ name: 'NPM_TOKEN' }] } }));
  const sbx = await fakeSbx();

  const { code, stdout } = await newSandbox(['acme/widget'], sbx);

  assert.equal(code, 0);
  assert.match(stdout, /^WARN no repository secrets: workflows on any branch can read repository secrets NPM_TOKEN$/m);
  assert.match(stdout, /^5 of 6 requirements met$/m);
  assert.ok((await sbx.calls()).some((args) => args[0] === 'create'));
  assert.match(stdout, /^SSH host: widget\.sbx$/m);
});

test('creates the sandbox even when the repo check can\'t run', async () => {
  github.route('GET /user', () => ({ status: 401, json: { message: 'Bad credentials' } }));
  const sbx = await fakeSbx();

  const { code, stdout, stderr } = await newSandbox(['acme/widget'], sbx);

  assert.equal(code, 0);
  assert.match(stderr, /check-repo could not run: GET \/user: HTTP 401 Bad credentials/);
  assert.match(stderr, /creating the sandbox anyway/);
  assert.ok((await sbx.calls()).some((args) => args[0] === 'create'));
  assert.match(stdout, /^SSH host: widget\.sbx$/m);
});

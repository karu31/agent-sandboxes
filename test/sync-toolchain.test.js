// Black-box tests for `sync-toolchain <name>`: the toolchain is in a throwaway
// owner directory, and the fake GitHub API holds each repo's branches,
// toolchain.env and PRs in memory.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ok } from '../test-support/compliant-repo.js';
import { startFakeGitHub } from '../test-support/fake-github.js';
import { runCli } from '../test-support/run-cli.js';

const OWNER_TOKEN = 'gho_ownertoken0123456789';
const BRANCH = 'chore/sync-godot-toolchain';
const A = 'a'.repeat(64);
const B = 'b'.repeat(64);
const OLD = `# shared\nGODOT_VERSION=4.7.2\nGODOT_SHA256=${A}\n`;
const NEW = `# shared\nGODOT_VERSION=4.8\nGODOT_SHA256=${B}\n`;

let github;
let home;

beforeEach(async () => {
  github = await startFakeGitHub();
  home = await mkdtemp(path.join(tmpdir(), 'agent-sandboxes-home-'));
  await mkdir(path.join(home, 'toolchains'));
  await writeToolchain(NEW);
  await writeRepos('acme/widget\n');
});
afterEach(async () => {
  await github.close();
  await rm(home, { recursive: true, force: true });
});

const writeToolchain = (text) => writeFile(path.join(home, 'toolchains/godot.env'), text);
const writeRepos = (text) => writeFile(path.join(home, 'toolchains/godot.repos.txt'), text);

/**
 * Serves a repo. `branches` maps a branch to its toolchain.env (null: no such file).
 * Writes the CLI makes change the returned state.
 */
function routeRepo(fullName, { base = 'main', branches, pr = null }) {
  const state = { branches: { ...branches }, pr };
  const repo = `/repos/${fullName}`;
  const missing = { status: 404, json: { message: 'Not Found' } };
  const shaOf = (text) => `sha-${Buffer.from(text).toString('hex').slice(-16)}`;
  const prJson = () => ({ number: 5, html_url: `https://github.test/${fullName}/pull/5` });

  github.route(`GET ${repo}`, ok({ default_branch: base }));
  github.route(`GET ${repo}/contents/toolchain.env`, (req) => {
    const text = state.branches[new URL(req.path, 'http://x').searchParams.get('ref')];
    return text == null ? missing : { status: 200, json: { type: 'file', encoding: 'base64', content: Buffer.from(text).toString('base64'), sha: shaOf(text) } };
  });
  github.route(`PUT ${repo}/contents/toolchain.env`, ({ body }) => {
    const before = state.branches[body.branch];
    if (before === undefined) return missing;
    if (before !== null && body.sha !== shaOf(before)) return { status: 409, json: { message: 'sha mismatch' } };
    state.branches[body.branch] = Buffer.from(body.content, 'base64').toString();
    return { status: 200, json: {} };
  });
  for (const branch of [base, BRANCH]) {
    github.route(`GET ${repo}/git/ref/heads/${branch}`, () => (branch in state.branches ? { status: 200, json: { object: { sha: `tip-of-${branch}` } } } : missing));
  }
  github.route(`POST ${repo}/git/refs`, ({ body }) => {
    assert.equal(body.sha, `tip-of-${base}`);
    state.branches[body.ref.replace('refs/heads/', '')] = state.branches[base];
    return { status: 201, json: {} };
  });
  github.route(`GET ${repo}/pulls`, (req) => {
    const query = new URL(req.path, 'http://x').searchParams;
    assert.equal(query.get('state'), 'open');
    assert.equal(query.get('head'), `${fullName.split('/')[0]}:${BRANCH}`);
    assert.equal(query.get('base'), base);
    return { status: 200, json: state.pr ? [prJson()] : [] };
  });
  github.route(`POST ${repo}/pulls`, ({ body }) => {
    state.pr = body;
    return { status: 201, json: prJson() };
  });
  github.route(`PATCH ${repo}/pulls/5`, ({ body }) => {
    state.pr = { ...state.pr, ...body };
    return { status: 200, json: prJson() };
  });
  return state;
}

const sync = (args = ['godot']) => runCli(['sync-toolchain', ...args], {
  home,
  githubApi: github.url,
  env: { GH_TOKEN: OWNER_TOKEN, GITHUB_TOKEN: undefined },
});
const writes = () => github.requests.filter((r) => r.method !== 'GET');

test('opens a PR that replaces toolchain.env on a new branch, and leaves the default branch alone', async () => {
  const repo = routeRepo('acme/widget', { base: 'trunk', branches: { trunk: OLD } });

  const { code, stdout, stderr } = await sync();

  assert.equal(code, 0, stderr);
  assert.equal(stdout, 'PR   acme/widget: opened https://github.test/acme/widget/pull/5 (GODOT_VERSION 4.7.2 -> 4.8)\n');
  assert.deepEqual(repo.branches, { trunk: OLD, [BRANCH]: NEW });
  assert.equal(repo.pr.base, 'trunk');
  assert.equal(repo.pr.head, BRANCH);
  assert.equal(repo.pr.title, 'chore: sync the godot toolchain');
  assert.match(repo.pr.body, /- `GODOT_VERSION 4\.7\.2 -> 4\.8`\n- `GODOT_SHA256 a+ -> b+`/);
});

test('uses only the owner\'s token and never prints it', async () => {
  routeRepo('acme/widget', { branches: { main: OLD } });

  const { stdout, stderr } = await sync();

  for (const request of github.requests) assert.equal(request.headers.authorization, `Bearer ${OWNER_TOKEN}`);
  assert.doesNotMatch(stdout + stderr, new RegExp(OWNER_TOKEN));
});

test('does nothing in a repo that is up to date, or has no toolchain.env', async () => {
  await writeRepos('# the repos\nacme/widget\n\nacme/gadget # not yet\n');
  routeRepo('acme/widget', { branches: { main: NEW } });
  routeRepo('acme/gadget', { branches: { main: null } });

  const { code, stdout } = await sync();

  assert.equal(code, 0);
  assert.match(stdout, /^OK {3}acme\/widget: up to date\nSKIP acme\/gadget: no toolchain\.env on main/);
  assert.equal(writes().length, 0);
});

test('leaves an open PR that already proposes these versions as it is', async () => {
  routeRepo('acme/widget', { branches: { main: OLD, [BRANCH]: NEW }, pr: { body: 'mine' } });

  const { code, stdout } = await sync();

  assert.equal(code, 0);
  assert.match(stdout, /^OPEN acme\/widget: https:\S+\/pull\/5 already proposes it/);
  assert.equal(writes().length, 0);
});

test('updates an open PR with a commit on its branch when the versions moved again', async () => {
  const older = OLD.replace('4.7.2', '4.7.3');
  const repo = routeRepo('acme/widget', { branches: { main: OLD, [BRANCH]: older }, pr: { body: 'old' } });

  const { code, stdout, stderr } = await sync();

  assert.equal(code, 0, stderr);
  assert.match(stdout, /^PR {3}acme\/widget: updated https:\S+\/pull\/5 \(GODOT_VERSION 4\.7\.2 -> 4\.8\)/);
  assert.equal(repo.branches[BRANCH], NEW);
  assert.match(repo.pr.body, /4\.7\.2 -> 4\.8/);
  assert.deepEqual(writes().map((r) => r.method), ['PUT', 'PATCH'], 'no new branch or PR');
});

test('never reuses a leftover branch without an open PR', async () => {
  routeRepo('acme/widget', { branches: { main: OLD, [BRANCH]: OLD } });

  const { code, stdout } = await sync();

  assert.equal(code, 1);
  assert.match(stdout, /^FAIL acme\/widget: the branch chore\/sync-godot-toolchain exists without an open PR: delete it/);
  assert.equal(writes().length, 0);
});

test('carries on with the other repos when one fails, and exits 1', async () => {
  await writeRepos('acme/gone\nacme/widget\n');
  const repo = routeRepo('acme/widget', { branches: { main: OLD } });

  const { code, stdout } = await sync();

  assert.equal(code, 1);
  assert.match(stdout, /^FAIL acme\/gone: GET \/repos\/acme\/gone: HTTP 404 .*write access/);
  assert.equal(repo.branches[BRANCH], NEW);
});

test('--dry-run says what it would do and writes nothing', async () => {
  await writeRepos('acme/widget\nacme/gadget\n');
  routeRepo('acme/widget', { branches: { main: OLD } });
  routeRepo('acme/gadget', { branches: { main: OLD, [BRANCH]: OLD }, pr: { body: '' } });

  const { code, stdout } = await sync(['godot', '--dry-run']);

  assert.equal(code, 0);
  assert.match(stdout, /WOULD OPEN A PR acme\/widget: GODOT_VERSION 4\.7\.2 -> 4\.8\nWOULD UPDATE acme\/gadget:/);
  assert.equal(writes().length, 0);
});

test('refuses a shared file a shell could run something from, before touching any repo', async () => {
  routeRepo('acme/widget', { branches: { main: OLD } });
  for (const [line, message] of [
    ['GODOT_VERSION=$(id)', /expected a comment or NAME=value/],
    ['GODOT_VERSION=4.8; id', /expected a comment or NAME=value/],
    ['GODOT_VERSION="4.8"', /expected a comment or NAME=value/],
    ['GODOT_SHA256=abc', /is not a SHA-256/],
    ['X=1\nX=2', /X is set twice/],
    ['# nothing', /has no versions/],
  ]) {
    await writeToolchain(`${line}\n`);
    const { code, stderr } = await sync();
    assert.equal(code, 1, line);
    assert.match(stderr, message);
  }
  assert.equal(github.requests.length, 0);
});

test('refuses a repo list that is empty or has something else in it', async () => {
  await writeRepos('# none yet\n');
  assert.match((await sync()).stderr, /godot\.repos\.txt lists no repos/);

  await writeRepos('acme/widget\nwidget\n');
  assert.match((await sync()).stderr, /godot\.repos\.txt:2: not an <owner\/repo>: widget/);
  assert.equal(github.requests.length, 0);
});

test('gives the repos LF endings and no BOM, whatever editor the owner used', async () => {
  await writeToolchain(`\uFEFF${NEW.replaceAll('\n', '\r\n').trimEnd()}`);
  await writeRepos('acme/widget\r\n');
  const repo = routeRepo('acme/widget', { branches: { main: OLD } });

  const { code, stderr } = await sync();

  assert.equal(code, 0, stderr);
  assert.equal(repo.branches[BRANCH], NEW);
});

test('fails clearly for an unknown toolchain, and rejects bad arguments', async () => {
  const { code, stderr } = await sync(['nope']);
  assert.equal(code, 1);
  assert.match(stderr, /missing .*toolchains.nope\.env/);

  for (const args of [[], ['--dry-run'], ['a', 'b'], ['../x'], ['godot', '--force']]) {
    const res = await sync(args);
    assert.equal(res.code, 1, `args ${args}`);
    assert.match(res.stderr, /usage: agent-sandboxes sync-toolchain <name> \[--dry-run\]/);
  }
});

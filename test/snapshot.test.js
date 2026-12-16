// The work-tree snapshot hook in the base kit, tested through hook events:
// the hook script is fed a Claude Code Stop payload on stdin and run against
// throwaway git repos. What it leaves behind (refs, working files, index, log)
// is the behaviour under test.
//
// The in-sandbox suite at the end needs sbx and a Windows filesystem path for
// the kit build (ADR-0004), so it only runs when AGENT_SANDBOXES_KIT_TESTS=1,
// on the Windows host from a clone under C:\ :
//   set AGENT_SANDBOXES_KIT_TESTS=1 && node --test test\snapshot.test.js
// CI (Linux, no microVMs) skips it.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { kitTestsSkip, sbx } from '../test-support/real-sbx.js';

const repoFile = (rel) => fileURLToPath(new URL(`../${rel}`, import.meta.url));
const HOOK = repoFile('kits/base/snapshot/snapshot-work-tree.sh');
const BASE_KIT = repoFile('kits/base');
const settings = JSON.parse(await readFile(repoFile('kits/base/managed-settings.json'), 'utf8'));
const execFileP = promisify(execFile);

// These run the hook with /bin/sh and git, as the sandbox does. On the Windows
// host only the in-sandbox suite applies.
const onLinux = { skip: process.platform === 'win32' ? 'runs the hook with /bin/sh: run on Linux' : false };

/** A fresh HOME with no git identity, like a sandbox before new-sandbox configures one. */
async function makeEnv() {
  const home = await mkdtemp(join(tmpdir(), 'snapshot-home-'));
  return { PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: '1', TZ: 'UTC' };
}

async function git(cwd, env, ...args) {
  const { stdout } = await execFileP('git', args, { cwd, env });
  return stdout;
}

/** Applies `git update-ref --stdin` instructions in one transaction. */
function updateRefs(cwd, env, lines) {
  return new Promise((resolve, reject) => {
    const child = execFile('git', ['update-ref', '--stdin'], { cwd, env }, (err) => (err ? reject(err) : resolve()));
    child.stdin.end(lines.join('\n') + '\n');
  });
}

/** A repo with one commit holding `tracked.txt` and `staged.txt`. */
async function makeRepo(env) {
  const dir = await mkdtemp(join(tmpdir(), 'snapshot-repo-'));
  await git(dir, env, 'init', '-q', '-b', 'main');
  await writeFile(join(dir, 'tracked.txt'), 'one\n');
  await writeFile(join(dir, 'staged.txt'), 'one\n');
  await git(dir, env, 'add', '.');
  await git(dir, env, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');
  return dir;
}

async function snapshotRefs(dir, env) {
  const out = await git(dir, env, 'for-each-ref', '--format=%(refname)', 'refs/snapshots/');
  return out.split('\n').filter(Boolean);
}

/** The hook's error log, or null if it has logged nothing. */
async function readLog(env) {
  try {
    return await readFile(join(env.HOME, '.local/state/agent-sandboxes/snapshot-work-tree.log'), 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

/** Raw bytes and mtimes of the index and every working file. */
async function workTreeState(dir) {
  const files = ['.git/index', 'tracked.txt', 'staged.txt', 'untracked.txt'];
  const state = {};
  for (const f of files) {
    const path = join(dir, f);
    state[f] = { bytes: await readFile(path), mtimeMs: (await stat(path)).mtimeMs };
  }
  return state;
}

/** The JSON Claude Code feeds a Stop hook on stdin at the end of a turn. */
function stopPayload(cwd) {
  return JSON.stringify({
    session_id: 'snapshot-test',
    transcript_path: '/home/agent/.claude/projects/x/snapshot-test.jsonl',
    cwd,
    permission_mode: 'bypassPermissions',
    hook_event_name: 'Stop',
    stop_hook_active: false,
  });
}

/** Runs the hook as Claude Code would at the end of a turn in `cwd`. */
function runHook({ cwd, env, payloadCwd = cwd }) {
  const payload = stopPayload(payloadCwd);
  return new Promise((resolve, reject) => {
    const child = spawn('/bin/sh', [HOOK], { cwd, env });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(payload);
  });
}

test('a dirty tree gets a timestamped snapshot ref holding its tracked and staged changes', onLinux, async () => {
  const env = await makeEnv();
  const dir = await makeRepo(env);
  await writeFile(join(dir, 'tracked.txt'), 'one\ntwo\n');
  await writeFile(join(dir, 'staged.txt'), 'staged\n');
  await git(dir, env, 'add', 'staged.txt');

  const { code, stdout } = await runHook({ cwd: dir, env });

  assert.equal(code, 0);
  assert.equal(stdout, '');
  const refs = await snapshotRefs(dir, env);
  assert.equal(refs.length, 1);
  assert.match(refs[0], /^refs\/snapshots\/\d{8}T\d{6}Z$/);
  assert.equal(await git(dir, env, 'show', `${refs[0]}:tracked.txt`), 'one\ntwo\n');
  assert.equal(await git(dir, env, 'show', `${refs[0]}^2:staged.txt`), 'staged\n');
});

test('working files and index are byte-for-byte unchanged by a snapshot', onLinux, async () => {
  const env = await makeEnv();
  const dir = await makeRepo(env);
  await writeFile(join(dir, 'tracked.txt'), 'one\ntwo\n');
  await writeFile(join(dir, 'staged.txt'), 'staged\n');
  await git(dir, env, 'add', 'staged.txt');
  await writeFile(join(dir, 'staged.txt'), 'staged, then edited\n');
  await writeFile(join(dir, 'untracked.txt'), 'new\n');
  // Make the index's cached stat data stale, which tempts git to refresh and rewrite it.
  await utimes(join(dir, 'tracked.txt'), new Date('2020-01-01'), new Date('2020-01-01'));
  const before = await workTreeState(dir);

  const { code } = await runHook({ cwd: dir, env });

  assert.equal(code, 0);
  assert.equal((await snapshotRefs(dir, env)).length, 1);
  assert.deepEqual(await workTreeState(dir), before);
});

test('each turn gets its own snapshot, even within the same second', onLinux, async () => {
  const env = await makeEnv();
  const dir = await makeRepo(env);

  for (const content of ['first\n', 'second\n', 'third\n']) {
    await writeFile(join(dir, 'tracked.txt'), content);
    assert.equal((await runHook({ cwd: dir, env })).code, 0);
  }

  const refs = (await snapshotRefs(dir, env)).sort();
  assert.equal(refs.length, 3);
  const contents = await Promise.all(refs.map((ref) => git(dir, env, 'show', `${ref}:tracked.txt`)));
  assert.deepEqual(contents, ['first\n', 'second\n', 'third\n']);
});

test('one command restores a snapshot, staged changes included, after the work is discarded', onLinux, async () => {
  const env = await makeEnv();
  const dir = await makeRepo(env);
  await writeFile(join(dir, 'tracked.txt'), 'unstaged work\n');
  await writeFile(join(dir, 'staged.txt'), 'staged work\n');
  await git(dir, env, 'add', 'staged.txt');
  await runHook({ cwd: dir, env });
  const [ref] = await snapshotRefs(dir, env);
  assert.match(await git(dir, env, 'stash', 'show', '-p', ref), /^\+unstaged work$/m);
  await git(dir, env, 'reset', '-q', '--hard');

  await git(dir, env, 'stash', 'apply', '--index', ref);

  assert.equal(await readFile(join(dir, 'tracked.txt'), 'utf8'), 'unstaged work\n');
  assert.equal(await git(dir, env, 'diff', '--cached', '--name-only'), 'staged.txt\n');
  assert.equal(await git(dir, env, 'show', ':staged.txt'), 'staged work\n');
});

test('keeps the newest 50 snapshots and prunes older ones', onLinux, async () => {
  const env = await makeEnv();
  const dir = await makeRepo(env);
  // 51 earlier snapshots, one a day from 1 January 2026.
  const old = Array.from({ length: 51 }, (_, i) => {
    const day = new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10).replaceAll('-', '');
    return `refs/snapshots/${day}T120000Z`;
  });
  const head = (await git(dir, env, 'rev-parse', 'HEAD')).trim();
  await updateRefs(dir, env, old.map((ref) => `create ${ref} ${head}`));
  await writeFile(join(dir, 'tracked.txt'), 'changed\n');

  const { code } = await runHook({ cwd: dir, env });

  assert.equal(code, 0);
  const refs = (await snapshotRefs(dir, env)).sort();
  assert.equal(refs.length, 50);
  assert.deepEqual(refs.slice(0, 49), old.slice(2));
  assert.match(refs[49], /^refs\/snapshots\/\d{8}T\d{6}Z$/);
  assert.equal(await git(dir, env, 'show', `${refs[49]}:tracked.txt`), 'changed\n');
});

test('a clean tree is a no-op', onLinux, async () => {
  const env = await makeEnv();
  const dir = await makeRepo(env);
  await writeFile(join(dir, 'untracked.txt'), 'untracked files alone leave tracked work clean\n');

  const { code, stdout, stderr } = await runHook({ cwd: dir, env });

  assert.equal(code, 0);
  assert.equal(stdout + stderr, '');
  assert.deepEqual(await snapshotRefs(dir, env), []);
  assert.equal(await readLog(env), null);
});

test('outside a git repo, and in a repo without commits, it is a no-op', onLinux, async () => {
  const env = await makeEnv();
  const plain = await mkdtemp(join(tmpdir(), 'snapshot-plain-'));
  const unborn = await mkdtemp(join(tmpdir(), 'snapshot-unborn-'));
  await git(unborn, env, 'init', '-q');
  await writeFile(join(unborn, 'a.txt'), 'a\n');
  await git(unborn, env, 'add', 'a.txt');

  for (const dir of [plain, unborn]) {
    const { code, stdout, stderr } = await runHook({ cwd: dir, env });
    assert.equal(code, 0);
    assert.equal(stdout + stderr, '');
  }
  assert.deepEqual(await snapshotRefs(unborn, env), []);
  assert.equal(await readLog(env), null);
});

test('snapshots the repo named by the payload cwd, from a subdirectory too', onLinux, async () => {
  const env = await makeEnv();
  const dir = await makeRepo(env);
  await mkdir(join(dir, 'sub'));
  await writeFile(join(dir, 'tracked.txt'), 'changed\n');
  const elsewhere = await mkdtemp(join(tmpdir(), 'snapshot-elsewhere-'));

  const { code } = await runHook({ cwd: elsewhere, env, payloadCwd: join(dir, 'sub') });

  assert.equal(code, 0);
  assert.equal((await snapshotRefs(dir, env)).length, 1);
});

test('never fails the turn: errors are swallowed and logged', onLinux, async () => {
  const env = await makeEnv();
  const dir = await makeRepo(env);
  await writeFile(join(dir, 'tracked.txt'), 'changed\n');
  // A file where the ref directory should be makes creating the ref fail.
  await writeFile(join(dir, '.git/refs/snapshots'), 'not a directory\n');

  const { code, stdout, stderr } = await runHook({ cwd: dir, env });

  assert.equal(code, 0);
  assert.equal(stdout + stderr, '');
  assert.deepEqual(await snapshotRefs(dir, env), []);
  assert.match(await readLog(env), new RegExp(`snapshot of ${dir} failed`));
});

test('managed settings run the snapshot hook at the end of every turn, with a timeout', () => {
  assert.deepEqual(settings.hooks.Stop, [
    { hooks: [{ type: 'command', command: '/usr/local/bin/snapshot-work-tree', timeout: 30 }] },
  ]);
});

describe('snapshot hook inside a sandbox built from the base kit', { skip: kitTestsSkip, timeout: 15 * 60_000 }, () => {
  const sandbox = `snapshot-test-${process.pid}`;
  const repo = '/tmp/snapshot-kit-test';

  before(async () => {
    const created = await sbx(['create', '--name', sandbox, 'claude', '--kit', BASE_KIT]);
    assert.equal(created.code, 0, `sbx create failed:\n${created.stderr}`);
  });

  after(async () => {
    await sbx(['rm', '-f', sandbox]);
  });

  test('the hook is root-owned and read-only', async () => {
    const { code, stdout } = await sbx(['exec', sandbox, 'stat', '-c', '%U:%G %a %n', '/usr/local/bin/snapshot-work-tree']);

    assert.equal(code, 0);
    assert.equal(stdout.trim(), 'root:root 555 /usr/local/bin/snapshot-work-tree');
  });

  test('the managed Stop command snapshots a dirty repo without touching its files or index, and skips a clean one', async () => {
    const hook = settings.hooks.Stop[0].hooks[0].command;
    // Runs as the agent user, like Claude Code's hooks. The payload arrives on stdin.
    const script = [
      'set -e',
      `mkdir ${repo} && cd ${repo}`,
      'git init -q && echo one > f && echo one > s && git add f s',
      'git -c user.name=t -c user.email=t@t commit -qm init',
      'echo two >> f && echo staged > s && git add s',
      'before=$(sha256sum .git/index f s)',
      `payload=$(cat); printf '%s' "$payload" | ${hook}`,
      'after=$(sha256sum .git/index f s)',
      '[ "$before" = "$after" ] && echo unchanged',
      'git -c user.name=t -c user.email=t@t commit -qam work', // leaves the tree clean
      `printf '%s' "$payload" | ${hook}`,
      "git for-each-ref --format='ref %(refname)' refs/snapshots/",
      'git show "$(git for-each-ref --format=\'%(refname)\' refs/snapshots/)":f',
    ].join('\n');

    const { code, stdout, stderr } = await sbx(['exec', '-i', sandbox, 'sh', '-c', script], stopPayload(repo));

    assert.equal(code, 0, stderr);
    const lines = stdout.trim().split('\n');
    assert.equal(lines[0], 'unchanged');
    assert.equal(lines.filter((l) => l.startsWith('ref ')).length, 1, 'one snapshot, none for the clean tree');
    assert.match(lines[1], /^ref refs\/snapshots\/\d{8}T\d{6}Z$/);
    assert.deepEqual(lines.slice(2), ['one', 'two']);
  });
});

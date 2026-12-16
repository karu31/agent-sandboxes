// The destructive-command blocker in the base kit (ADR-0002), tested through
// hook events: each command in blocker-cases.tsv is fed as a Claude Code
// PreToolUse payload on stdin to the hook command from the kit's managed
// settings, run inside a real sandbox built from kits/base.
//
// The in-sandbox tests need sbx and a Windows filesystem path for the kit
// build (ADR-0004), so they only run when AGENT_SANDBOXES_KIT_TESTS=1, on the
// Windows host from a clone under C:\ :
//   set AGENT_SANDBOXES_KIT_TESTS=1 && node --test test\blocker.test.js
// CI (Linux, no microVMs) skips them.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { kitTestsSkip as skip, sbx } from '../test-support/real-sbx.js';

const repoFile = (rel) => fileURLToPath(new URL(`../${rel}`, import.meta.url));
const BASE_KIT = repoFile('kits/base');
const settings = JSON.parse(readFileSync(repoFile('kits/base/managed-settings.json'), 'utf8'));
const WORKSPACE = '/home/agent/workspace';

const cases = readFileSync(repoFile('test/blocker-cases.tsv'), 'utf8')
  .split('\n')
  .filter((line) => line.trim() && !line.startsWith('#'))
  .map((line) => {
    const [expect, group, command] = line.split('\t');
    return { expect, group, command };
  });

test('managed settings run dcg with its pinned config for every shell tool, and leave repo hooks enabled', () => {
  assert.deepEqual(settings.hooks.PreToolUse, [
    {
      matcher: 'Bash|PowerShell|Monitor',
      hooks: [{ type: 'command', command: 'DCG_CONFIG=/etc/dcg/config.toml /usr/local/bin/dcg' }],
    },
  ]);
  assert.equal(settings.allowManagedHooksOnly, undefined);
  assert.equal(settings.permissions.defaultMode, 'bypassPermissions');
});

describe('blocker inside a sandbox built from the base kit', { skip, timeout: 15 * 60_000 }, () => {
  const sandbox = `blocker-test-${process.pid}`;

  before(async () => {
    const created = await sbx(['create', '--name', sandbox, 'claude', '--kit', BASE_KIT]);
    assert.equal(created.code, 0, `sbx create failed:\n${created.stderr}`);
  });

  after(async () => {
    await sbx(['rm', '-f', sandbox]);
  });

  test('dcg, its config and the managed settings are root-owned and read-only', async () => {
    const files = ['/usr/local/bin/dcg', '/etc/dcg/config.toml', '/etc/dcg/packs/sandbox-guard.yaml', '/etc/claude-code/managed-settings.json'];
    const { code, stdout } = await sbx(['exec', sandbox, 'stat', '-c', '%U:%G %a %n', ...files]);

    assert.equal(code, 0);
    assert.deepEqual(stdout.trim().split('\n'), [
      'root:root 555 /usr/local/bin/dcg',
      'root:root 444 /etc/dcg/config.toml',
      'root:root 444 /etc/dcg/packs/sandbox-guard.yaml',
      'root:root 444 /etc/claude-code/managed-settings.json',
    ]);
  });

  test('the installed dcg is the pinned version', async () => {
    const { stdout } = await sbx(['exec', sandbox, '/usr/local/bin/dcg', '--version']);
    assert.match(stdout, /^0\.18\.1$/m);
  });

  // dcg denies through JSON (`permissionDecision: deny`) and exits 0; it
  // allows by exiting 0 with no decision. Both the exit code and the decision
  // are asserted.
  for (const { expect, group, command } of cases) {
    test(`${expect === 'deny' ? 'blocks' : 'allows'} [${group}] ${command}`, async () => {
      const { code, decision, reason } = await runHook(sandbox, command);

      assert.equal(code, 0, `hook exited ${code}`);
      assert.equal(decision, expect, reason);
      if (expect === 'deny') {
        assert.match(reason, /Do not reword, wrap, split or otherwise work around this command/);
        assert.match(reason, /ask the owner, quoting the exact command/);
      }
    });
  }
});

/** Feeds a PreToolUse(Bash) event to the kit's configured hook command in the sandbox. */
async function runHook(sandbox, command) {
  const hook = settings.hooks.PreToolUse[0].hooks[0].command;
  const payload = JSON.stringify({
    session_id: 'blocker-test',
    hook_event_name: 'PreToolUse',
    tool_name: 'Bash',
    tool_input: { command },
    cwd: WORKSPACE,
    permission_mode: 'bypassPermissions',
  });
  const { code, stdout } = await sbx(['exec', '-i', '-w', WORKSPACE, sandbox, 'sh', '-c', hook], payload);
  const out = stdout.trim() ? JSON.parse(stdout.trim().split('\n').at(-1)) : {};
  const decision = out.hookSpecificOutput?.permissionDecision === 'deny' ? 'deny' : 'allow';
  return { code, decision, reason: out.hookSpecificOutput?.permissionDecisionReason ?? '' };
}

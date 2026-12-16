// Checks the test harness itself, which later command tests rely on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { makeFakeSbx } from '../test-support/fake-sbx.js';

const run = promisify(execFile);

test('fake sbx records the arguments of each call and replies as configured', async () => {
  const sbx = await makeFakeSbx({ stdout: 'ok' });

  const first = await run(sbx.path, ['create', '--name', 'a b', 'claude']);
  await run(sbx.path, ['secret', 'set', 'github', '--command', 'node "C:\\x.js" o/r']);

  assert.equal(first.stdout, 'ok');
  assert.deepEqual(await sbx.calls(), [
    ['create', '--name', 'a b', 'claude'],
    ['secret', 'set', 'github', '--command', 'node "C:\\x.js" o/r'],
  ]);
});

test('fake sbx can fail with a given exit code', async () => {
  const sbx = await makeFakeSbx({ exitCode: 3 });

  await assert.rejects(run(sbx.path, ['ls']), { code: 3 });
  assert.deepEqual(await sbx.calls(), [['ls']]);
});

test('fake sbx can reply per command prefix', async () => {
  const sbx = await makeFakeSbx({
    stdout: 'default',
    replies: { 'policy ls': { stdout: '{"rules":[]}' }, 'exec box false': { exitCode: 1 } },
  });

  assert.equal((await run(sbx.path, ['policy', 'ls', '--json'])).stdout, '{"rules":[]}');
  assert.equal((await run(sbx.path, ['policy', 'lsx'])).stdout, 'default');
  await assert.rejects(run(sbx.path, ['exec', 'box', 'false']), { code: 1 });
});

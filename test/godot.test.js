// The godot stack kit, checked inside a real sandbox built from kits/base and
// kits/godot. Like the other in-kit suites, it needs sbx and a Windows
// filesystem path for the kit build, so it only runs when
// AGENT_SANDBOXES_KIT_TESTS=1, on the Windows host from a clone under C:\ :
//   set AGENT_SANDBOXES_KIT_TESTS=1 && node --test test\godot.test.js
// CI (Linux, no microVMs) skips it.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { kitTestsSkip as skip, sbx } from '../test-support/real-sbx.js';

const repoFile = (rel) => fileURLToPath(new URL(`../${rel}`, import.meta.url));
// Any Godot 4 will do: the kit pins none.
const GODOT = '4.8-stable';

describe('godot kit inside a sandbox', { skip, timeout: 10 * 60_000 }, () => {
  const sandbox = `godot-test-${process.pid}`;
  const sh = (script) => sbx(['exec', sandbox, 'bash', '-c', script]);

  before(async () => {
    const created = await sbx(['create', '--name', sandbox, '--skills=off', 'claude', '--kit', repoFile('kits/base'), '--kit', repoFile('kits/godot')]);
    assert.equal(created.code, 0, `sbx create failed:\n${created.stderr}`);
  });

  after(async () => {
    await sbx(['rm', '-f', sandbox]);
  });

  test('the package list is root-owned and read-only, and every package is installed', async () => {
    const list = '/usr/local/share/agent-sandboxes/godot-deps.txt';
    const { stdout } = await sh(`stat -c '%U:%G %a' ${list}`);
    assert.equal(stdout.trim(), 'root:root 444');

    const { code, stderr } = await sh(`grep -v '^#' ${list} | xargs dpkg-query -W >/dev/null`);
    assert.equal(code, 0, stderr);
  });

  test('ships no Godot, and has uv for the Python tools', async () => {
    const { stdout } = await sh('command -v godot || echo no-godot; command -v uvx');

    assert.deepEqual(stdout.trim().split('\n'), ['no-godot', '/usr/bin/uvx']);
  });

  test('the official Godot build draws with software OpenGL on a virtual display', async () => {
    const asset = `Godot_v${GODOT}_linux.x86_64`;
    const { code, stdout, stderr } = await sh(
      `cd "$(mktemp -d)" && curl -fsSLO https://github.com/godotengine/godot/releases/download/${GODOT}/${asset}.zip && unzip -q ${asset}.zip ` +
        "&& touch project.godot && printf 'extends SceneTree\\nfunc _init():\\n\\tquit()\\n' > quit.gd " +
        `&& xvfb-run -a ./${asset} --path . --rendering-driver opengl3 --audio-driver Dummy -s quit.gd 2>&1`,
    );

    assert.equal(code, 0, stdout + stderr);
    assert.match(stdout, /^OpenGL API \d.*llvmpipe/m);
  });
});

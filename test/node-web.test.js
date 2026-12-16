// The node-web stack kit, checked inside a real sandbox built from kits/base
// and kits/node-web. Like the other in-kit suites, it needs sbx and a Windows
// filesystem path for the kit build, so it only runs when
// AGENT_SANDBOXES_KIT_TESTS=1, on the Windows host from a clone under C:\ :
//   set AGENT_SANDBOXES_KIT_TESTS=1 && node --test test\node-web.test.js
// CI (Linux, no microVMs) skips it. `selftest` covers the fixture end to end.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { kitTestsSkip as skip, sbx } from '../test-support/real-sbx.js';

const repoFile = (rel) => fileURLToPath(new URL(`../${rel}`, import.meta.url));

describe('node-web kit inside a sandbox', { skip, timeout: 20 * 60_000 }, () => {
  const sandbox = `node-web-test-${process.pid}`;
  const sh = (script) => sbx(['exec', sandbox, 'bash', '-c', script]);

  before(async () => {
    const created = await sbx(['create', '--name', sandbox, 'claude', '--kit', repoFile('kits/base'), '--kit', repoFile('kits/node-web')]);
    assert.equal(created.code, 0, `sbx create failed:\n${created.stderr}`);
  });

  after(async () => {
    await sbx(['rm', '-f', sandbox]);
  });

  test('mise and its config are root-owned and read-only', async () => {
    const files = ['/usr/local/bin/mise', '/etc/mise/config.toml', '/usr/local/libexec/agent-sandboxes/corepack-enable'];
    const { stdout } = await sbx(['exec', sandbox, 'stat', '-c', '%U:%G %a %n', ...files]);

    assert.deepEqual(stdout.trim().split('\n'), [
      'root:root 555 /usr/local/bin/mise',
      'root:root 444 /etc/mise/config.toml',
      'root:root 555 /usr/local/libexec/agent-sandboxes/corepack-enable',
    ]);
  });

  test('ships no Node version and no Playwright browsers', async () => {
    const { stdout } = await sh('mise ls --installed node 2>/dev/null | wc -l; ls ~/.cache/ms-playwright 2>/dev/null | wc -l; command -v node || echo no-node');

    assert.deepEqual(stdout.trim().split('\n'), ['0', '0', 'no-node']);
  });

  test('every Playwright OS package is installed', async () => {
    const { code, stderr } = await sh("grep -v '^#' /usr/local/share/agent-sandboxes/playwright-deps.txt | xargs dpkg-query -W >/dev/null");

    assert.equal(code, 0, stderr);
  });

  for (const [file, content, major] of [
    ['.nvmrc', '22', 'v22.'],
    ['.node-version', '24', 'v24.'],
    ['.tool-versions', 'nodejs 26', 'v26.'],
  ]) {
    test(`installs the Node version from ${file}, with corepack running the packageManager's pnpm`, async () => {
      const dir = `/tmp/repo${file}`;
      const { code, stdout, stderr } = await sh(
        `mkdir -p ${dir} && cd ${dir} && echo '${content}' > ${file} && echo '{"packageManager":"pnpm@10.20.0"}' > package.json ` +
          '&& mise install >/dev/null 2>&1 && node --version && pnpm --version',
      );

      assert.equal(code, 0, stderr);
      const [node, pnpm] = stdout.trim().split('\n');
      assert.ok(node.startsWith(major), `node ${node} from ${file}`);
      assert.equal(pnpm, '10.20.0');
    });
  }

  test('Docker Compose works for the agent user', async () => {
    const { code, stdout } = await sbx(['exec', sandbox, 'docker', 'compose', 'version']);

    assert.equal(code, 0);
    assert.match(stdout, /Docker Compose version/);
  });
});

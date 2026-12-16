// A stand-in `sbx` executable that records every invocation's arguments.
// Inject its path into the CLI with runCli(..., { sbx: fake.path }).
// POSIX only (shebang script): CI runs on Linux.
import { chmod, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

/**
 * @typedef {{ stdout?: string, exitCode?: number }} Reply
 * @param {Reply & { replies?: Record<string, Reply> }} [behaviour]
 *   what every call prints and returns; `replies` overrides that for calls
 *   whose arguments start with a key, e.g. { 'policy ls': { stdout: '{}' } }
 */
export async function makeFakeSbx({ stdout = '', exitCode = 0, replies = {} } = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'fake-sbx-'));
  const log = path.join(dir, 'calls.jsonl');
  const executable = path.join(dir, 'sbx');
  await writeFile(log, '');
  await writeFile(
    executable,
    `#!/usr/bin/env node
const args = process.argv.slice(2);
require('node:fs').appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + '\\n');
const replies = ${JSON.stringify(replies)};
const key = Object.keys(replies).find((k) => (args.join(' ') + ' ').startsWith(k + ' '));
const reply = { stdout: ${JSON.stringify(stdout)}, exitCode: ${Number(exitCode)}, ...(key && replies[key]) };
process.stdout.write(reply.stdout ?? '');
process.exitCode = reply.exitCode ?? 0;
`,
  );
  await chmod(executable, 0o755);

  return {
    path: executable,
    /** @returns {Promise<string[][]>} the argument list of each call, in order */
    async calls() {
      const text = await readFile(log, 'utf8');
      return text.split('\n').filter(Boolean).map((line) => JSON.parse(line));
    },
  };
}

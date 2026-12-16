// `selftest`: proves the kits end to end. Builds a real sandbox with base +
// node-web from the published fixture repo or a fork of it (--repo), on its
// default branch or --ref, runs the fixture's checks inside it, prints a
// pass/fail summary and removes the sandbox.
import { CliError } from '../errors.js';
import { parseRepo } from '../repo.js';
import { createSandbox, WORKSPACE } from '../sandbox.js';
import { sbx } from '../sbx.js';

const USAGE = 'usage: agent-sandboxes selftest [--repo <owner/repo>] [--ref <branch>]';
// The published copy of fixture/ in this repo.
const FIXTURE = { owner: 'karu31', repo: 'sandbox-fixture' };
const STACK = 'node-web';
const SANDBOX = 'sandbox-fixture-selftest';

// Each check runs its commands in the workspace, in order, and runs only when
// the checks it needs passed.
const CHECKS = [
  {
    name: 'install',
    commands: [
      ['mise', 'install'],
      ['pnpm', 'install', '--frozen-lockfile'],
      ['pnpm', 'exec', 'playwright', 'install', 'chromium'],
    ],
  },
  { name: 'compose up', commands: [['docker', 'compose', 'up', '--detach', '--wait']] },
  { name: 'vitest', needs: ['install', 'compose up'], commands: [['pnpm', 'test']] },
  { name: 'playwright', needs: ['install'], commands: [['pnpm', 'e2e']] },
];

async function runCheck({ name, commands }) {
  process.stderr.write(`\n==> ${name}\n`);
  for (const command of commands) {
    try {
      await sbx(['exec', '-w', WORKSPACE, SANDBOX, ...command]);
    } catch (err) {
      if (!(err instanceof CliError)) throw err;
      process.stderr.write(`\`${command.join(' ')}\` failed in the sandbox: ${err.message}\n`);
      return 'FAIL';
    }
  }
  return 'PASS';
}

async function runChecks() {
  const results = new Map();
  for (const check of CHECKS) {
    const ready = (check.needs ?? []).every((need) => results.get(need) === 'PASS');
    results.set(check.name, ready ? await runCheck(check) : 'SKIP');
  }
  return results;
}

/** @returns {{ fixture: { owner: string, repo: string }, ref?: string }} ref: unset for the default branch */
function parseArgs(args) {
  const options = {};
  for (let i = 0; i < args.length; i += 2) {
    const [option, value] = args.slice(i, i + 2);
    // A ref starting with '-' would be read as a git option.
    if (!['--repo', '--ref'].includes(option) || option in options || !value || value.startsWith('-')) throw new CliError(USAGE);
    options[option] = value;
  }
  const fixture = '--repo' in options ? parseRepo(options['--repo']) : FIXTURE;
  if (!fixture) throw new CliError(USAGE);
  return { fixture, ref: options['--ref'] };
}

/** Removes the sandbox if it exists. @returns {Promise<boolean>} false when it's still there */
async function removeSandbox() {
  try {
    const sandboxes = JSON.parse(await sbx(['ls', '--json'], { capture: true })) ?? [];
    if (!sandboxes.some((sandbox) => sandbox.name === SANDBOX)) return true;
    await sbx(['rm', '-f', SANDBOX]);
    return true;
  } catch (err) {
    if (!(err instanceof CliError) && !(err instanceof SyntaxError)) throw err;
    process.stderr.write(`${err.message}\ncould not remove the sandbox: remove it with \`sbx rm -f ${SANDBOX}\`\n`);
    return false;
  }
}

export async function selftest(args) {
  const { fixture, ref } = parseArgs(args);

  const results = new Map();
  try {
    process.stderr.write(`==> create sandbox ${SANDBOX}\n`);
    await createSandbox({ ...fixture, name: SANDBOX, stack: STACK });
    if (ref) await sbx(['exec', '-w', WORKSPACE, SANDBOX, 'git', 'checkout', ref]);
    results.set('create sandbox', 'PASS');
  } catch (err) {
    if (!(err instanceof CliError)) throw err;
    process.stderr.write(`${err.message}\n`);
    results.set('create sandbox', 'FAIL');
  }
  if (results.get('create sandbox') === 'PASS') {
    for (const [name, result] of await runChecks()) results.set(name, result);
  } else {
    for (const { name } of CHECKS) results.set(name, 'SKIP');
  }

  const removed = await removeSandbox();

  const failed = [...results.values()].filter((result) => result !== 'PASS').length;
  process.stdout.write(
    [...results].map(([name, result]) => `${result} ${name}\n`).join('') +
      (failed === 0 ? 'selftest passed\n' : `selftest failed: ${failed} of ${results.size} checks did not pass\n`) +
      (removed ? '' : `sandbox ${SANDBOX} was not removed\n`),
  );
  return failed === 0 && removed ? 0 : 1;
}

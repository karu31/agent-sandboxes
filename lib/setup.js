// Gets a repo ready to run its tests: runs its setup steps inside its sandbox,
// in the clone. The steps come from the owner's setup file for the repo in the
// App config directory, or else from the setup file in the clone. The host only
// reads the steps; each command runs in the sandbox. Shared by `new-sandbox`
// and `setup`.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { appHome } from './env.js';
import { CliError } from './errors.js';
import { WORKSPACE } from './sandbox.js';
import { sbx } from './sbx.js';

/** The setup file a repo can commit, relative to its root. */
export const REPO_SETUP_FILE = '.agent-sandboxes/setup.json';

/**
 * @typedef {{ name: string, run: string }} Step run: a bash command line
 * @typedef {{ source: string, steps: Step[] }} Setup source: the file the steps come from
 */

/** The owner's setup file for a repo. It wins over the repo's own. */
export function ownerSetupFile({ owner, repo }) {
  return path.join(appHome(), 'setup', owner, `${repo}.json`);
}

/** @returns {Setup} */
function parseSetup(text, source) {
  let steps;
  try {
    // Windows editors and PowerShell can start the file with a BOM.
    steps = JSON.parse(text.replace(/^\uFEFF/, ''))?.steps;
  } catch {
    throw new CliError(`${source} is not valid JSON`);
  }
  if (!Array.isArray(steps) || steps.length === 0) throw new CliError(`${source} has no "steps" list`);
  steps.forEach((step, i) => {
    // Names are printed on the host, so no control characters.
    if (typeof step?.name !== 'string' || !step.name.trim() || /\p{Cc}/u.test(step.name)) {
      throw new CliError(`${source}: step ${i + 1} needs a one-line "name"`);
    }
    if (typeof step.run !== 'string' || !step.run.trim() || step.run.includes('\0')) {
      throw new CliError(`${source}: step "${step.name}" needs a "run" command`);
    }
  });
  return { source, steps };
}

/** @returns {Promise<Setup | null>} null when the owner defines no setup for the repo */
export async function readOwnerSetup(target) {
  const file = ownerSetupFile(target);
  let text;
  try {
    text = await readFile(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw new CliError(`cannot read ${file}: ${err.code ?? err.message}`);
  }
  return parseSetup(text, file);
}

/** @returns {Promise<Setup | null>} null when the sandbox's clone has no setup file */
async function readRepoSetup(name) {
  // The echo tells an empty file (an error) from a missing one (no output).
  const printFile = `[ ! -e ${REPO_SETUP_FILE} ] || { cat ${REPO_SETUP_FILE} && echo; }`;
  const text = await sbx(['exec', '-w', WORKSPACE, name, 'sh', '-c', printFile], { capture: true });
  return text === '' ? null : parseSetup(text, `${REPO_SETUP_FILE} in the sandbox`);
}

async function runSteps(name, steps) {
  for (const step of steps) {
    process.stderr.write(`\n==> ${step.name}\n`);
    try {
      await sbx(['exec', '-w', WORKSPACE, name, 'bash', '-eo', 'pipefail', '-c', step.run]);
    } catch (err) {
      if (err instanceof CliError) throw new CliError(`setup step "${step.name}" failed: ${err.message}`);
      throw err;
    }
  }
}

/**
 * Runs the repo's setup steps in its existing sandbox, in order, and stops at
 * the first one that fails. A failure is a CliError that names the step and
 * says how to retry: the sandbox is never removed.
 * @param {{ owner: string, repo: string, name: string }} target name: the sandbox
 * @param {Setup | null} ownerSetup from readOwnerSetup
 * @returns {Promise<string[] | null>} the names of the steps run; null when no setup is defined
 */
export async function runSetup({ owner, repo, name }, ownerSetup) {
  try {
    const setup = ownerSetup ?? (await readRepoSetup(name));
    if (!setup) return null;
    process.stderr.write(`Setting up ${owner}/${repo} in the sandbox ${name}, with the steps in ${setup.source}\n`);
    await runSteps(name, setup.steps);
    return setup.steps.map((step) => step.name);
  } catch (err) {
    if (!(err instanceof CliError)) throw err;
    throw new CliError(
      `${err.message}\nthe sandbox ${name} is kept (SSH host: ${name}.sbx): fix the problem, then run \`agent-sandboxes setup ${owner}/${repo}\``,
    );
  }
}

// `setup <owner/repo>`: runs the repo's setup steps, again or for the first
// time, in the sandbox `new-sandbox` created for it.
import { CliError } from '../errors.js';
import { parseRepo } from '../repo.js';
import { sandboxName, WORKSPACE } from '../sandbox.js';
import { sbx } from '../sbx.js';
import { ownerSetupFile, readOwnerSetup, REPO_SETUP_FILE, runSetup } from '../setup.js';

const USAGE = 'usage: agent-sandboxes setup <owner/repo>';

async function sandboxExists(name) {
  let sandboxes;
  try {
    sandboxes = JSON.parse(await sbx(['ls', '--json'], { capture: true })) ?? [];
  } catch (err) {
    if (err instanceof SyntaxError) throw new CliError('sbx ls --json returned unexpected output');
    throw err;
  }
  return sandboxes.some((sandbox) => sandbox.name === name);
}

/**
 * Sandbox names leave out the owner and replace some characters, so a sandbox
 * of this name may hold another repo: check its clone before running anything.
 */
async function checkClone(name, { owner, repo }) {
  let origin;
  try {
    origin = (await sbx(['exec', '-w', WORKSPACE, name, 'git', 'remote', 'get-url', 'origin'], { capture: true })).trim();
  } catch (err) {
    if (!(err instanceof CliError)) throw err;
    throw new CliError(`cannot read the clone in the sandbox ${name}: ${err.message}\nif cloning failed, recreate it: \`sbx rm ${name}\`, then new-sandbox`);
  }
  const cloned = /^(?:https:\/\/|ssh:\/\/git@|git@)github\.com[/:](.+?)(?:\.git)?\/?$/i.exec(origin)?.[1];
  if (cloned?.toLowerCase() !== `${owner}/${repo}`.toLowerCase()) {
    throw new CliError(`the sandbox ${name} holds a clone of ${JSON.stringify(origin)}, not of ${owner}/${repo}`);
  }
}

export async function setup(args) {
  const target = parseRepo(args[0]);
  if (!target || args.length !== 1) throw new CliError(USAGE);
  const { owner, repo } = target;
  const name = sandboxName(repo);

  const ownerSetup = await readOwnerSetup(target);
  if (!(await sandboxExists(name))) {
    throw new CliError(`there is no sandbox ${name}: create it with \`agent-sandboxes new-sandbox ${owner}/${repo}\`, which also runs the setup`);
  }
  await checkClone(name, target);
  const steps = await runSetup({ owner, repo, name }, ownerSetup);
  if (!steps) {
    throw new CliError(`no setup is defined for ${owner}/${repo}: add ${REPO_SETUP_FILE} to the repo, or ${ownerSetupFile(target)} on this host`);
  }
  process.stdout.write(`Setup finished in ${name}: ${steps.join(', ')}\n`);
  return 0;
}

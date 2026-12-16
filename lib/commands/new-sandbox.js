// `new-sandbox <owner/repo> [options]`: checks that the GitHub App can reach the
// repo and shows its check-repo report (warn-only), then creates the persistent
// mountless sandbox for it, scopes a GitHub token to it, sets the bot git
// identity, clones the repo into the workspace, installs the Claude plugins the
// repo enables, runs the repo's setup steps if it has any and prints the SSH
// host for the IDE.
import { CliError } from '../errors.js';
import { mintRepoToken } from '../github-app.js';
import { installRepoPlugins } from '../plugins.js';
import { parseRepo } from '../repo.js';
import { checkRepoRequirements, formatReport } from '../repo-check.js';
import { checkCpus, checkMemory, checkStackKit, createSandbox, IncompleteSandboxError, sandboxName, WORKSPACE } from '../sandbox.js';
import { readOwnerSetup, runSetup } from '../setup.js';

const USAGE = 'usage: agent-sandboxes new-sandbox <owner/repo> [--stack <kit>] [--memory <size>] [--cpus <n>]';

// Each option takes a value, which its check rejects with a CliError.
const OPTIONS = {
  '--stack': { key: 'stack', check: checkStackKit },
  '--memory': { key: 'memory', check: checkMemory },
  '--cpus': { key: 'cpus', check: checkCpus },
};

/** @returns {{ owner: string, repo: string, stack?: string, memory?: string, cpus?: string }} */
function parseArgs(args) {
  const [repoArg, ...rest] = args;
  const target = parseRepo(repoArg);
  if (!target) throw new CliError(USAGE);
  const options = {};
  for (let i = 0; i < rest.length; i += 2) {
    const [flag, value] = rest.slice(i, i + 2);
    const option = OPTIONS[flag];
    if (!option || value === undefined || option.key in options) throw new CliError(USAGE);
    option.check(value);
    options[option.key] = value;
  }
  return { ...target, ...options };
}

export async function newSandbox(args) {
  const { owner, repo, ...options } = parseArgs(args);
  const name = sandboxName(repo);
  const ownerSetup = await readOwnerSetup({ owner, repo });

  // sbx mints its own token later, but only after the slow create, and it hides
  // the reason for a failure. This one is discarded.
  await mintRepoToken(owner, repo);
  await showRepoCheck(owner, repo);
  try {
    await createSandbox({ owner, repo, name, ...options });
  } catch (err) {
    if (err instanceof IncompleteSandboxError) {
      throw new CliError(`${err.message}: remove it with \`sbx rm ${name}\` and run new-sandbox again`);
    }
    throw err;
  }
  const plugins = await installRepoPlugins(name, (message) => {
    process.stderr.write(`agent-sandboxes new-sandbox: ${message}\n`);
  });
  // After the plugins: a failing step ends the command.
  const setupSteps = await runSetup({ owner, repo, name }, ownerSetup);

  process.stdout.write(
    `Sandbox ${name} is ready, with ${owner}/${repo} cloned in ${WORKSPACE}.\n` +
      (plugins.length > 0 ? `Claude plugins: ${plugins.join(', ')}\n` : '') +
      (setupSteps ? `Setup finished: ${setupSteps.join(', ')}\n` : '') +
      `SSH host: ${name}.sbx\n`,
  );
  return 0;
}

/** Prints the check-repo report. Never blocks: a failed check is only reported. */
async function showRepoCheck(owner, repo) {
  try {
    const report = formatReport(await checkRepoRequirements(owner, repo));
    process.stdout.write(`Checking ${owner}/${repo} against the repo requirements:\n${report}\n`);
  } catch (err) {
    if (!(err instanceof CliError)) throw err;
    process.stderr.write(`agent-sandboxes new-sandbox: check-repo could not run: ${err.message}; creating the sandbox anyway\n`);
  }
}

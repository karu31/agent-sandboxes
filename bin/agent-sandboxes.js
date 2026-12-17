#!/usr/bin/env node
// Host CLI entry point. Runs on the Windows host with Node's standard library only.
import { CliError } from '../lib/errors.js';
import { applyWorkflowPatch } from '../lib/commands/apply-workflow-patch.js';
import { checkRepo } from '../lib/commands/check-repo.js';
import { mintToken } from '../lib/commands/mint-token.js';
import { newSandbox } from '../lib/commands/new-sandbox.js';
import { selftest } from '../lib/commands/selftest.js';
import { setup } from '../lib/commands/setup.js';
import { syncToolchain } from '../lib/commands/sync-toolchain.js';

const USAGE = `usage: agent-sandboxes <command> [args]

commands:
  apply-workflow-patch <owner/repo> <pr>    apply the workflow patch in a PR's body to its branch, as the owner
  check-repo <owner/repo>                   report which repo requirements the repo meets (warn-only)
  mint-token <owner/repo>                   print a GitHub App installation token restricted to one repo
  new-sandbox <owner/repo> [--stack <kit>] [--memory <size>] [--cpus <n>]
                                            create the repo's sandbox, set the repo up and print the SSH host
  selftest [--repo <owner/repo>] [--ref <branch>]
                                            check the kits end to end in a sandbox built from the fixture
  setup <owner/repo>                        run the repo's setup steps in its existing sandbox
  sync-toolchain <name> [--dry-run]         open PRs that bring every repo sharing the toolchain to its versions`;

const commands = {
  'apply-workflow-patch': applyWorkflowPatch,
  'check-repo': checkRepo,
  'mint-token': mintToken,
  'new-sandbox': newSandbox,
  selftest,
  setup,
  'sync-toolchain': syncToolchain,
};

async function main(argv) {
  const [name, ...args] = argv;
  const command = commands[name];
  if (!command) {
    process.stderr.write(`${name ? `unknown command: ${name}\n` : ''}${USAGE}\n`);
    return 2;
  }
  try {
    return await command(args);
  } catch (err) {
    if (err instanceof CliError) {
      process.stderr.write(`agent-sandboxes ${name}: ${err.message}\n`);
      return 1;
    }
    throw err;
  }
}

process.exitCode = await main(process.argv.slice(2));

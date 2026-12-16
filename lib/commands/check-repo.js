// `check-repo <owner/repo>`: reports, per repo requirement, whether the repo
// is safe for an agent that merges on green CI. Warn-only: exit 0 whatever
// the result; non-zero only when the check itself can't run.
import { CliError } from '../errors.js';
import { parseRepo } from '../repo.js';
import { checkRepoRequirements, formatReport } from '../repo-check.js';

export async function checkRepo(args) {
  const target = args.length === 1 && parseRepo(args[0]);
  if (!target) throw new CliError('usage: agent-sandboxes check-repo <owner/repo>');
  process.stdout.write(formatReport(await checkRepoRequirements(target.owner, target.repo)));
  return 0;
}

// `mint-token <owner/repo>`: the command sbx runs to refresh a sandbox's
// `github` secret. Its stdout becomes the secret, so it prints the token and
// nothing else (no trailing newline).
import { mintRepoToken } from '../github-app.js';
import { CliError } from '../errors.js';
import { parseRepo } from '../repo.js';

export async function mintToken(args) {
  const target = args.length === 1 && parseRepo(args[0]);
  if (!target) throw new CliError('usage: agent-sandboxes mint-token <owner/repo>');
  const token = await mintRepoToken(target.owner, target.repo);
  process.stdout.write(token);
  return 0;
}

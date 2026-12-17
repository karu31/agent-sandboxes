// `sync-toolchain <name> [--dry-run]`: opens, or updates, a PR in every repo
// that shares the toolchain, replacing its toolchain.env with the owner's
// toolchains/<name>.env (ADR-0005).
import { CliError } from '../errors.js';
import { ownerGitHub } from '../owner-github.js';
import { describeChanges, readToolchain } from '../toolchain.js';

const USAGE = 'usage: agent-sandboxes sync-toolchain <name> [--dry-run]';
const TARGET_FILE = 'toolchain.env';

const enc = encodeURIComponent;

function parseArgs(args) {
  const dryRun = args.includes('--dry-run');
  const names = args.filter((arg) => arg !== '--dry-run');
  if (names.length !== 1 || !/^[a-z0-9][a-z0-9-]*$/.test(names[0])) throw new CliError(USAGE);
  return { name: names[0], dryRun };
}

export async function syncToolchain(args) {
  const { name, dryRun } = parseArgs(args);
  const { text, pins, repos } = await readToolchain(name);
  const github = await ownerGitHub({ noAccess: 'sync-toolchain needs the owner\'s write access to the repo' });

  let failed = false;
  for (const repo of repos) {
    try {
      process.stdout.write(`${await syncRepo(github, { repo, name, text, pins, dryRun })}\n`);
    } catch (err) {
      if (!(err instanceof CliError)) throw err;
      // One repo's problem doesn't keep the others from getting their PR.
      failed = true;
      process.stdout.write(`FAIL ${repo}: ${err.message}\n`);
    }
  }
  return failed ? 1 : 0;
}

/** A file's text and blob SHA on a branch, or null when there is none. */
async function readRepoFile(github, repo, file, branch) {
  const found = await github.get(`/repos/${repo}/contents/${file}?ref=${enc(branch)}`, { missingOk: true });
  if (!found) return null;
  if (found.type !== 'file' || found.encoding !== 'base64') throw new CliError(`${file} on ${branch} is not a regular file`);
  return { text: Buffer.from(found.content, 'base64').toString('utf8'), sha: found.sha };
}

/** Brings one repo up to date; returns its report line. */
async function syncRepo(github, { repo, name, text, pins, dryRun }) {
  // Before the file, so a repo we can't reach is an error, not "no toolchain.env".
  const { default_branch: base } = await github.get(`/repos/${repo}`);
  const current = await readRepoFile(github, repo, TARGET_FILE, base);
  if (!current) return `SKIP ${repo}: no ${TARGET_FILE} on ${base}, so its install script doesn't use it yet`;
  if (current.text === text) return `OK   ${repo}: up to date`;

  const changes = describeChanges(current.text, pins);
  const summary = changes.filter((change) => !/^\w+_SHA256 /.test(change)).join(', ') || 'checksums only';
  const branch = `chore/sync-${name}-toolchain`;
  const title = `chore: sync the ${name} toolchain`;
  const body = prBody({ name, changes });
  const owner = repo.split('/')[0];
  const [pr] = await github.get(`/repos/${repo}/pulls?state=open&head=${enc(`${owner}:${branch}`)}&base=${enc(base)}`);

  if (pr) {
    const proposed = await readRepoFile(github, repo, TARGET_FILE, branch);
    if (proposed?.text === text) return `OPEN ${repo}: ${pr.html_url} already proposes it (${summary})`;
    if (dryRun) return `WOULD UPDATE ${repo}: ${pr.html_url} (${summary})`;
    // A commit on top: the branch may hold fixes the new versions needed.
    await commitFile(github, { repo, branch, text, sha: proposed?.sha, message: title });
    await github.patch(`/repos/${repo}/pulls/${pr.number}`, { body });
    return `PR   ${repo}: updated ${pr.html_url} (${summary})`;
  }

  if (await github.get(`/repos/${repo}/git/ref/heads/${branch}`, { missingOk: true })) {
    throw new CliError(`the branch ${branch} exists without an open PR: delete it, then run sync-toolchain again`);
  }
  if (dryRun) return `WOULD OPEN A PR ${repo}: ${summary}`;
  const head = await github.get(`/repos/${repo}/git/ref/heads/${enc(base)}`);
  await github.post(`/repos/${repo}/git/refs`, { ref: `refs/heads/${branch}`, sha: head.object.sha });
  await commitFile(github, { repo, branch, text, sha: current.sha, message: title });
  const opened = await github.post(`/repos/${repo}/pulls`, { title, body, head: branch, base });
  return `PR   ${repo}: opened ${opened.html_url} (${summary})`;
}

/** Commits toolchain.env to the branch as the owner. */
async function commitFile(github, { repo, branch, text, sha, message }) {
  await github.put(`/repos/${repo}/contents/${TARGET_FILE}`, {
    message,
    branch,
    content: Buffer.from(text).toString('base64'),
    ...(sha && { sha }),
  });
}

function prBody({ name, changes }) {
  return `Updates \`${TARGET_FILE}\` to the versions the repos of the owner's \`${name}\` toolchain share.

${changes.map((change) => `- \`${change}\``).join('\n')}

Change versions in the shared toolchain, not here. If the new versions need changes in this repo, push them to this branch: a later \`sync-toolchain\` adds a commit on top and keeps them.

## Testing

Not run before opening: this repo's CI runs on this pull request.
`;
}

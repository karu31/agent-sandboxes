// Parses the `<owner/repo>` argument shared by the commands.
const REPO_PATTERN = /^([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)$/;

/**
 * @param {string} value
 * @returns {{ owner: string, repo: string } | null} null when it isn't `owner/repo`
 */
export function parseRepo(value) {
  const match = REPO_PATTERN.exec(value ?? '');
  if (!match || match[2] === '.' || match[2] === '..') return null;
  return { owner: match[1], repo: match[2] };
}

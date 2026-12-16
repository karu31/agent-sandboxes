// Evaluates a repo against the repo requirements (docs/repo-requirements.md)
// through the GitHub API, as the owner. Read-only: it never changes the repo.
// A requirement that isn't met is a warning; only an API call that fails
// (no access, bad credentials, network) makes the check itself fail.
import { parseCodeowners } from './codeowners.js';
import { CliError } from './errors.js';
import { readAppId } from './github-app.js';
import { ownerGitHub } from './owner-github.js';

// Where GitHub looks for CODEOWNERS, in its order of precedence.
const CODEOWNERS_PATHS = ['.github/CODEOWNERS', 'CODEOWNERS', 'docs/CODEOWNERS'];
// Files an agent could add under .github/, checked alongside the existing ones.
const NEW_GITHUB_FILES = ['.github/new-file', '.github/workflows/new-workflow.yml'];
// How many offending items a warning names before summarizing the rest.
const SHOWN = 3;

const enc = encodeURIComponent;

/** Names the first few items, e.g. `a, b, c and 2 more`. */
function summarize(items) {
  const shown = items.slice(0, SHOWN).join(', ');
  return items.length > SHOWN ? `${shown} and ${items.length - SHOWN} more` : shown;
}

/** @typedef {{ title: string, warning?: string }} Result  a requirement, with a warning if it isn't met */

async function rulesetRequirement(api, repoPath, branch) {
  const title = 'default branch ruleset requires code-owner review and status checks';
  const rules = await api.get(`${repoPath}/rules/branches/${enc(branch)}`);
  const codeOwnerReview = rules.some((r) => r.type === 'pull_request' && r.parameters?.require_code_owner_review);
  const statusChecks = rules.some((r) => r.type === 'required_status_checks' && r.parameters?.required_status_checks?.length > 0);
  const missing = [
    ...(codeOwnerReview ? [] : ['code-owner review']),
    ...(statusChecks ? [] : ['status checks']),
  ];
  if (missing.length === 0) return { title };
  const what = rules.length === 0 ? `no active ruleset applies to ${branch}` : `no active ruleset on ${branch} requires ${missing.join(' or ')}`;
  return { title, warning: what };
}

async function githubFiles(api, repoPath, branch, dir = '.github') {
  const entries = await api.get(`${repoPath}/contents/${dir}?ref=${enc(branch)}`, { missingOk: true });
  if (!Array.isArray(entries)) return [];
  const files = [];
  for (const entry of entries) {
    if (entry.type === 'dir') files.push(...(await githubFiles(api, repoPath, branch, entry.path)));
    else files.push(entry.path);
  }
  return files;
}

async function codeownersRequirement(api, repoPath, branch, login) {
  const title = `.github/ is owned by @${login} in CODEOWNERS`;
  let found;
  for (const path of CODEOWNERS_PATHS) {
    const file = await api.get(`${repoPath}/contents/${path}?ref=${enc(branch)}`, { missingOk: true });
    if (file) {
      found = { path, text: Buffer.from(file.content ?? '', file.encoding === 'base64' ? 'base64' : 'utf8').toString('utf8') };
      break;
    }
  }
  if (!found) return { title, warning: `no CODEOWNERS file on ${branch}` };

  const ownersOf = parseCodeowners(found.text);
  // CODEOWNERS itself must be owned too, or a PR could hand .github/ to someone else.
  const paths = [...new Set([found.path, ...(await githubFiles(api, repoPath, branch)), ...NEW_GITHUB_FILES])];
  const owner = `@${login}`.toLowerCase();
  const unowned = paths.filter((path) => !ownersOf(path).some((o) => o.toLowerCase() === owner));
  if (unowned.length === 0) return { title };
  return { title, warning: `${summarize(unowned)} ${unowned.length === 1 ? 'is' : 'are'} not owned by @${login} in ${found.path}` };
}

async function bypassRequirement(api, repoPath, appId) {
  const title = 'the GitHub App is not a ruleset bypass actor';
  const rulesets = await api.list(`${repoPath}/rulesets?includes_parents=true`);
  const bypassable = [];
  for (const { id } of rulesets) {
    const ruleset = await api.get(`${repoPath}/rulesets/${id}`);
    if (!Array.isArray(ruleset.bypass_actors)) {
      throw new CliError(`GET ${repoPath}/rulesets/${id}: no bypass_actors (needs the owner's admin access)`);
    }
    if (ruleset.bypass_actors.some((a) => a.actor_type === 'Integration' && a.actor_id === appId)) {
      bypassable.push(`"${ruleset.name}"`);
    }
  }
  if (bypassable.length === 0) return { title };
  return { title, warning: `the App (ID ${appId}) can bypass ruleset ${summarize(bypassable)}` };
}

async function repoSecretsRequirement(api, repoPath, orgOwned) {
  const title = 'no repository secrets';
  const secrets = (await api.list(`${repoPath}/actions/secrets`, 'secrets')).map((s) => s.name);
  // Organization secrets shared with the repo reach its workflows the same way.
  const orgSecrets = orgOwned
    ? (await api.list(`${repoPath}/actions/organization-secrets`, 'secrets')).map((s) => s.name)
    : [];
  const problems = [
    ...(secrets.length ? [`repository secrets ${summarize(secrets)}`] : []),
    ...(orgSecrets.length ? [`organization secrets ${summarize(orgSecrets)}`] : []),
  ];
  if (problems.length === 0) return { title };
  return { title, warning: `workflows on any branch can read ${problems.join(' and ')}` };
}

/** Why an environment can deploy from more than the default branch, or null. */
async function environmentReach(api, repoPath, env, branch) {
  const policy = env.deployment_branch_policy;
  if (!policy) return 'any branch';
  if (policy.protected_branches) return 'any protected branch';
  const policies = await api.list(`${repoPath}/environments/${enc(env.name)}/deployment-branch-policies`, 'branch_policies');
  const others = policies
    .filter((p) => (p.type ?? 'branch') !== 'branch' || p.name !== branch)
    .map((p) => `${p.type ?? 'branch'} ${p.name}`);
  // No custom policy at all means no branch can deploy.
  return others.length ? summarize(others) : null;
}

async function environmentsRequirement(api, repoPath, branch) {
  const title = 'environment secrets are restricted to the default branch';
  const environments = await api.list(`${repoPath}/environments`, 'environments');
  const open = [];
  for (const env of environments) {
    const secrets = await api.list(`${repoPath}/environments/${enc(env.name)}/secrets`, 'secrets');
    if (secrets.length === 0) continue;
    const reach = await environmentReach(api, repoPath, env, branch);
    if (reach) open.push(`${env.name} (deploys from ${reach})`);
  }
  if (open.length === 0) return { title };
  return { title, warning: `environments with secrets not limited to ${branch}: ${summarize(open)}` };
}

async function runnersRequirement(api, repoPath, owner, orgOwned) {
  const title = 'no self-hosted runners reachable from agent PRs';
  const runners = (await api.list(`${repoPath}/actions/runners`, 'runners')).map((r) => r.name);
  if (orgOwned) {
    const groups = await api.list(`/orgs/${owner}/actions/runner-groups?visible_to_repository=${enc(repoPath.split('/').pop())}`, 'runner_groups');
    for (const group of groups) {
      const members = await api.list(`/orgs/${owner}/actions/runner-groups/${group.id}/runners`, 'runners');
      runners.push(...members.map((r) => r.name));
    }
  }
  if (runners.length === 0) return { title };
  // Agent branches run the repo's existing workflows, so any runner the repo can use is in reach.
  return { title, warning: `the repo can use self-hosted runners ${summarize(runners)}` };
}

/**
 * @param {string} owner
 * @param {string} repo
 * @returns {Promise<Result[]>} one result per requirement, in the doc's order
 */
export async function checkRepoRequirements(owner, repo) {
  const appId = await readAppId();
  const api = await ownerGitHub();
  const repoPath = `/repos/${owner}/${repo}`;
  const { login } = await api.get('/user');
  const info = await api.get(repoPath);
  const branch = info.default_branch;
  const orgOwned = info.owner?.type === 'Organization';

  return [
    await rulesetRequirement(api, repoPath, branch),
    await codeownersRequirement(api, repoPath, branch, login),
    await bypassRequirement(api, repoPath, appId),
    await repoSecretsRequirement(api, repoPath, orgOwned),
    await environmentsRequirement(api, repoPath, branch),
    await runnersRequirement(api, repoPath, owner, orgOwned),
  ];
}

/** The report: `PASS <title>` / `WARN <title>: <warning>` per line, then a summary. */
export function formatReport(results) {
  const lines = results.map((r) => (r.warning ? `WARN ${r.title}: ${r.warning}` : `PASS ${r.title}`));
  const met = results.filter((r) => !r.warning).length;
  lines.push(`${met} of ${results.length} requirements met`);
  if (met < results.length) lines.push('See docs/repo-requirements.md for why each requirement matters and how to meet it.');
  return `${lines.join('\n')}\n`;
}

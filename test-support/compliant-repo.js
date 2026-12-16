// Routes on the fake GitHub server for a user-owned repo that meets every repo
// requirement, as seen by the owner `octocat`. Tests override single routes to
// break one requirement.

export const ok = (json) => () => ({ status: 200, json });
export const file = (text) => ok({ type: 'file', encoding: 'base64', content: Buffer.from(text).toString('base64') });

/**
 * @param {{ route: Function }} github the fake GitHub server
 * @param {string} fullName `owner/repo`
 */
export function routeCompliantRepo(github, fullName) {
  const repo = `/repos/${fullName}`;
  github.route('GET /user', ok({ login: 'octocat' }));
  github.route(`GET ${repo}`, ok({ default_branch: 'main', owner: { login: fullName.split('/')[0], type: 'User' } }));
  github.route(`GET ${repo}/rules/branches/main`, ok([
    { type: 'pull_request', ruleset_id: 1, parameters: { require_code_owner_review: true, required_approving_review_count: 0 } },
    { type: 'required_status_checks', ruleset_id: 1, parameters: { required_status_checks: [{ context: 'ci' }] } },
  ]));
  github.route(`GET ${repo}/rulesets`, ok([{ id: 1, name: 'main' }]));
  github.route(`GET ${repo}/rulesets/1`, ok({ id: 1, name: 'main', bypass_actors: [] }));
  github.route(`GET ${repo}/contents/.github/CODEOWNERS`, file('# owners\n/.github/ @octocat\n'));
  github.route(`GET ${repo}/contents/.github`, ok([
    { type: 'file', path: '.github/CODEOWNERS' },
    { type: 'dir', path: '.github/workflows' },
  ]));
  github.route(`GET ${repo}/contents/.github/workflows`, ok([{ type: 'file', path: '.github/workflows/ci.yml' }]));
  github.route(`GET ${repo}/actions/secrets`, ok({ total_count: 0, secrets: [] }));
  github.route(`GET ${repo}/environments`, ok({ total_count: 0, environments: [] }));
  github.route(`GET ${repo}/actions/runners`, ok({ total_count: 0, runners: [] }));
}

export const APP_TOKEN = 'ghs_faketoken0123456789';

/** Installs the App on the repo: mint-token gets APP_TOKEN for it. */
export function routeAppToken(github, fullName) {
  github.route(`GET /repos/${fullName}/installation`, ok({ id: 777 }));
  github.route('POST /app/installations/777/access_tokens', () => ({ status: 201, json: { token: APP_TOKEN } }));
}

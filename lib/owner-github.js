// GitHub API access as the owner, for `apply-workflow-patch`, `check-repo`
// and `sync-toolchain`. The token comes
// from GH_TOKEN or GITHUB_TOKEN (gh's own precedence), else from the owner's
// signed-in gh (`gh auth token`). It is only ever sent in the Authorization
// header, never printed.
import { spawn } from 'node:child_process';
import { githubApiUrl } from './env.js';
import { CliError } from './errors.js';

const REQUEST_TIMEOUT_MS = 30_000;
const PAGE_SIZE = 100;
const NO_CREDENTIALS = 'no GitHub credentials for the owner: sign in with `gh auth login`, or set GH_TOKEN';

function ghAuthToken() {
  return new Promise((resolve, reject) => {
    const child = spawn('gh', ['auth', 'token'], { stdio: ['ignore', 'pipe', 'ignore'] });
    let stdout = '';
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.on('error', () => reject(new CliError(`${NO_CREDENTIALS} (gh was not found)`)));
    child.on('close', (code) => {
      const token = stdout.trim();
      if (code === 0 && token) resolve(token);
      else reject(new CliError(NO_CREDENTIALS));
    });
  });
}

/** The owner's GitHub token. Never print it. */
export async function ownerToken() {
  return process.env.GH_TOKEN || process.env.GITHUB_TOKEN || ghAuthToken();
}

/**
 * A GitHub API client authenticated as the owner. Every method fails with a
 * CliError on a response other than 2xx or an allowed 404.
 * @param {{ token?: string, noAccess?: string }} [opts]
 *   token: the owner's token, if already read; noAccess: what a 403/404 means, for the error
 */
export async function ownerGitHub({ token, noAccess = 'check-repo needs the owner\'s admin access to the repo' } = {}) {
  token ??= await ownerToken();

  async function request(apiPath, { method = 'GET', body } = {}) {
    const url = `${githubApiUrl()}${apiPath}`;
    let res;
    try {
      res = await fetch(url, {
        method,
        headers: {
          accept: 'application/vnd.github+json',
          authorization: `Bearer ${token}`,
          'user-agent': 'agent-sandboxes',
          'x-github-api-version': '2022-11-28',
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (err) {
      throw new CliError(`${method} ${url} failed: ${err.cause?.code ?? err.message}`);
    }
    const json = await res.json().catch(() => ({}));
    return { status: res.status, json };
  }

  function fail(apiPath, { status, json }, method = 'GET') {
    const hint = status === 401 ? ' (the owner\'s credentials were rejected)'
      : status === 403 || status === 404 ? ` (no access: ${noAccess})`
        : '';
    return new CliError(`${method} ${apiPath}: HTTP ${status} ${json.message ?? ''}`.trim() + hint);
  }

  /** Sends a JSON body with `method`; returns the response JSON. */
  const send = (method) => async (apiPath, body) => {
    const res = await request(apiPath, { method, body });
    if (res.status < 200 || res.status > 299) throw fail(apiPath, res, method);
    return res.json;
  };

  return {
    post: send('POST'),
    put: send('PUT'),
    patch: send('PATCH'),

    /** GET a resource. With `{ missingOk: true }`, a 404 returns null. */
    async get(apiPath, { missingOk = false } = {}) {
      const res = await request(apiPath);
      if (res.status === 404 && missingOk) return null;
      if (res.status < 200 || res.status > 299) throw fail(apiPath, res);
      return res.json;
    },

    /**
     * GET every page of a list. `key` names the array in a `{ total_count, <key> }`
     * response; without it the response is the array itself.
     */
    async list(apiPath, key) {
      const items = [];
      for (let page = 1; ; page++) {
        const sep = apiPath.includes('?') ? '&' : '?';
        const pagePath = `${apiPath}${sep}per_page=${PAGE_SIZE}&page=${page}`;
        const res = await request(pagePath);
        if (res.status < 200 || res.status > 299) throw fail(apiPath, res);
        const batch = key ? res.json[key] : res.json;
        if (!Array.isArray(batch)) throw new CliError(`GET ${apiPath}: unexpected response`);
        items.push(...batch);
        if (batch.length < PAGE_SIZE) return items;
      }
    },
  };
}

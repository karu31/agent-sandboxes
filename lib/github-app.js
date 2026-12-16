// GitHub App authentication: loads the App credentials from the owner's
// profile directory, signs the App JWT and exchanges it for installation tokens.
// The private key and JWT never leave this module except in the Authorization
// header sent to GitHub.
import { readFile } from 'node:fs/promises';
import { createSign } from 'node:crypto';
import path from 'node:path';
import { appHome, githubApiUrl } from './env.js';
import { CliError } from './errors.js';

const CONFIG_FILE = 'config.json';
const KEY_FILE = 'private-key.pem';
// The App's name as it appears in its URL, github.com/apps/<slug>.
const APP_SLUG = /^[a-z0-9][a-z0-9-]*$/;
// sbx waits on mint-token during a refresh, so a stuck request must not hang it.
const REQUEST_TIMEOUT_MS = 30_000;

async function readAppFile(name) {
  const file = path.join(appHome(), name);
  try {
    return await readFile(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') throw new CliError(`missing ${file}`);
    throw new CliError(`cannot read ${file}: ${err.code ?? err.message}`);
  }
}

async function readConfig() {
  const configText = await readAppFile(CONFIG_FILE);
  let config;
  try {
    config = JSON.parse(configText);
  } catch {
    throw new CliError(`${CONFIG_FILE} is not valid JSON`);
  }
  return config ?? {};
}

/** The App ID from the owner's App config. */
export async function readAppId() {
  const { appId } = await readConfig();
  if (!Number.isInteger(appId)) throw new CliError(`${CONFIG_FILE} has no numeric appId`);
  return appId;
}

/**
 * The git identity of the App's bot, so commits are attributed to it (ADR-0003).
 * @returns {Promise<{ name: string, email: string }>}
 */
export async function readBotIdentity() {
  const { appSlug, botUserId } = await readConfig();
  if (typeof appSlug !== 'string' || !APP_SLUG.test(appSlug)) throw new CliError(`${CONFIG_FILE} has no valid appSlug`);
  if (!Number.isInteger(botUserId)) throw new CliError(`${CONFIG_FILE} has no numeric botUserId`);
  const name = `${appSlug}[bot]`;
  return { name, email: `${botUserId}+${name}@users.noreply.github.com` };
}

async function loadCredentials() {
  const appId = await readAppId();
  const privateKey = await readAppFile(KEY_FILE);
  return { appId, privateKey };
}

function signAppJwt({ appId, privateKey }) {
  const now = Math.floor(Date.now() / 1000);
  const encode = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
  // iat is backdated to tolerate clock drift; GitHub caps exp at 10 minutes.
  const unsigned = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode({ iat: now - 60, exp: now + 540, iss: appId })}`;
  let signature;
  try {
    signature = createSign('RSA-SHA256').update(unsigned).sign(privateKey, 'base64url');
  } catch {
    throw new CliError(`${KEY_FILE} is not a valid private key`);
  }
  return `${unsigned}.${signature}`;
}

async function callGitHub(method, apiPath, jwt, body) {
  const url = `${githubApiUrl()}${apiPath}`;
  let res;
  try {
    res = await fetch(url, {
      method,
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${jwt}`,
        'user-agent': 'agent-sandboxes',
        'x-github-api-version': '2022-11-28',
        ...(body && { 'content-type': 'application/json' }),
      },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (err) {
    throw new CliError(`${method} ${url} failed: ${err.cause?.code ?? err.message}`);
  }
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

/**
 * Mints an installation token that can only reach `owner/repo`.
 * @param {string} owner
 * @param {string} repo
 * @returns {Promise<string>}
 */
export async function mintRepoToken(owner, repo) {
  const jwt = signAppJwt(await loadCredentials());

  const installation = await callGitHub('GET', `/repos/${owner}/${repo}/installation`, jwt);
  if (installation.status === 404) {
    throw new CliError(`the GitHub App is not installed on ${owner}/${repo}`);
  }
  if (installation.status !== 200) {
    throw new CliError(`looking up the installation for ${owner}/${repo} failed: HTTP ${installation.status} ${installation.json.message ?? ''}`.trim());
  }

  const token = await callGitHub(
    'POST',
    `/app/installations/${installation.json.id}/access_tokens`,
    jwt,
    { repositories: [repo] },
  );
  if (token.status !== 201 || typeof token.json.token !== 'string') {
    throw new CliError(`minting a token for ${owner}/${repo} failed: HTTP ${token.status} ${token.json.message ?? ''}`.trim());
  }
  return token.json.token;
}

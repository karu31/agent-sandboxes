import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createVerify } from 'node:crypto';
import { tmpdir } from 'node:os';
import { startFakeGitHub } from '../test-support/fake-github.js';
import { makeAppHome } from '../test-support/app-home.js';
import { runCli } from '../test-support/run-cli.js';

const INSTALLATION_ID = 777;
const TOKEN = 'ghs_faketoken0123456789';

let github;
beforeEach(async () => {
  github = await startFakeGitHub();
});
afterEach(() => github.close());

function installApp(owner, repo) {
  github.route(`GET /repos/${owner}/${repo}/installation`, () => ({
    status: 200,
    json: { id: INSTALLATION_ID },
  }));
  github.route(`POST /app/installations/${INSTALLATION_ID}/access_tokens`, () => ({
    status: 201,
    json: { token: TOKEN, expires_at: '2099-01-01T00:00:00Z' },
  }));
}

function decodeJwt(authorization, publicKey) {
  const jwt = authorization.replace(/^Bearer /, '');
  const [header, payload, signature] = jwt.split('.');
  const verifier = createVerify('RSA-SHA256');
  verifier.update(`${header}.${payload}`);
  return {
    jwt,
    signatureValid: verifier.verify(publicKey, Buffer.from(signature, 'base64url')),
    header: JSON.parse(Buffer.from(header, 'base64url')),
    payload: JSON.parse(Buffer.from(payload, 'base64url')),
  };
}

test('mint-token prints only a token restricted to the one repo', async () => {
  const home = await makeAppHome();
  installApp('octo', 'widget');

  const result = await runCli(['mint-token', 'octo/widget'], {
    home: home.dir,
    githubApi: github.url,
  });

  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stdout, TOKEN);
  const tokenRequest = github.requests.find((r) => r.method === 'POST');
  assert.equal(tokenRequest.path, `/app/installations/${INSTALLATION_ID}/access_tokens`);
  assert.deepEqual(tokenRequest.body, { repositories: ['widget'] });
});

test('mint-token authenticates as the App with a valid RS256 JWT', async () => {
  const home = await makeAppHome({ appId: 4242 });
  installApp('octo', 'widget');

  const before = Math.floor(Date.now() / 1000);
  const result = await runCli(['mint-token', 'octo/widget'], { home: home.dir, githubApi: github.url });

  assert.equal(result.code, 0, result.stderr);
  assert.equal(github.requests.length, 2);
  for (const request of github.requests) {
    const jwt = decodeJwt(request.headers.authorization, home.publicKey);
    assert.ok(jwt.signatureValid, 'JWT signature verifies with the App public key');
    assert.deepEqual(jwt.header, { alg: 'RS256', typ: 'JWT' });
    assert.equal(jwt.payload.iss, 4242);
    assert.ok(jwt.payload.iat <= before, 'iat is not in the future');
    assert.ok(jwt.payload.exp - jwt.payload.iat <= 600, 'lifetime within the GitHub 10-minute cap');
    assert.ok(jwt.payload.exp > before, 'JWT is not already expired');
  }
});

test('mint-token works from any working directory', async () => {
  const home = await makeAppHome();
  installApp('octo', 'widget');

  const result = await runCli(['mint-token', 'octo/widget'], {
    home: home.dir,
    githubApi: github.url,
    cwd: tmpdir(),
  });

  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stdout, TOKEN);
});

test('mint-token fails without printing anything when the private key is missing', async () => {
  const home = await makeAppHome({ withKey: false });
  installApp('octo', 'widget');

  const result = await runCli(['mint-token', 'octo/widget'], { home: home.dir, githubApi: github.url });

  assert.notEqual(result.code, 0);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /private-key\.pem/);
  assert.equal(github.requests.length, 0);
});

test('mint-token fails when the App config is missing', async () => {
  const home = await makeAppHome({ withConfig: false });

  const result = await runCli(['mint-token', 'octo/widget'], { home: home.dir, githubApi: github.url });

  assert.notEqual(result.code, 0);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /config\.json/);
  assert.equal(github.requests.length, 0);
});

test('mint-token fails when the App is not installed on the repo', async () => {
  const home = await makeAppHome();

  const result = await runCli(['mint-token', 'octo/elsewhere'], { home: home.dir, githubApi: github.url });

  assert.notEqual(result.code, 0);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /not installed on octo\/elsewhere/);
  assert.ok(!github.requests.some((r) => r.method === 'POST'), 'no token requested');
});

test('mint-token fails when GitHub refuses the token request', async () => {
  const home = await makeAppHome();
  github.route('GET /repos/octo/widget/installation', () => ({ status: 200, json: { id: INSTALLATION_ID } }));
  github.route(`POST /app/installations/${INSTALLATION_ID}/access_tokens`, () => ({
    status: 422,
    json: { message: 'There is at least one repository that does not exist or is not accessible' },
  }));

  const result = await runCli(['mint-token', 'octo/widget'], { home: home.dir, githubApi: github.url });

  assert.notEqual(result.code, 0);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /422/);
});

test('mint-token never prints the private key or the JWT', async () => {
  const home = await makeAppHome();
  github.route('GET /repos/octo/widget/installation', () => ({ status: 500, json: { message: 'boom' } }));

  const result = await runCli(['mint-token', 'octo/widget'], { home: home.dir, githubApi: github.url });

  assert.notEqual(result.code, 0);
  const { jwt } = decodeJwt(github.requests[0].headers.authorization, home.publicKey);
  const output = result.stdout + result.stderr;
  assert.ok(!output.includes(jwt), 'JWT not printed');
  assert.ok(!output.includes('PRIVATE KEY'), 'key not printed');
  assert.ok(!output.includes(home.privatePem.split('\n')[1]), 'key body not printed');
});

test('mint-token rejects an argument that is not owner/repo', async () => {
  const home = await makeAppHome();

  for (const args of [[], ['widget'], ['octo/widget', 'extra'], ['octo/../x'], ['octo/..'], ['octo/.']]) {
    const result = await runCli(['mint-token', ...args], { home: home.dir, githubApi: github.url });
    assert.notEqual(result.code, 0, `args ${JSON.stringify(args)}`);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /usage/);
  }
  assert.equal(github.requests.length, 0);
});

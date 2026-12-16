// A local git smart-HTTP server standing in for github.com, backed by
// `git http-backend` over bare repos in a temp directory. Like GitHub, it
// answers 401 unless the request carries the expected Basic credentials, and
// it records the paths and Authorization headers of the requests it gets.
import { execFile, spawn } from 'node:child_process';
import http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

/** Runs git with a fixed identity, for building test repos. */
export async function git(cwd, ...args) {
  const { stdout } = await run('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd });
  return stdout.trim();
}

/** @param {{ token: string }} opts the password the server accepts (any user name) */
export async function startGitHttpServer({ token }) {
  const root = await mkdtemp(path.join(tmpdir(), 'agent-sandboxes-git-'));
  const requests = [];

  const server = http.createServer((req, res) => {
    const auth = req.headers.authorization;
    requests.push({ method: req.method, path: req.url, authorization: auth });
    const password = auth?.startsWith('Basic ')
      ? Buffer.from(auth.slice(6), 'base64').toString().split(':').slice(1).join(':')
      : undefined;
    if (password !== token) {
      res.writeHead(401, { 'www-authenticate': 'Basic realm="fake"' });
      res.end();
      return;
    }
    const [pathInfo, query = ''] = req.url.split('?');
    const cgi = spawn('git', ['http-backend'], {
      env: {
        ...process.env,
        GIT_PROJECT_ROOT: root,
        GIT_HTTP_EXPORT_ALL: '1',
        REMOTE_USER: 'owner',
        PATH_INFO: pathInfo,
        QUERY_STRING: query,
        REQUEST_METHOD: req.method,
        CONTENT_TYPE: req.headers['content-type'] ?? '',
        HTTP_CONTENT_ENCODING: req.headers['content-encoding'] ?? '',
        GIT_PROTOCOL: req.headers['git-protocol'] ?? '',
      },
    });
    req.pipe(cgi.stdin);
    let out = Buffer.alloc(0);
    cgi.stdout.on('data', (chunk) => (out = Buffer.concat([out, chunk])));
    cgi.on('close', () => {
      const split = out.indexOf('\r\n\r\n');
      const head = out.subarray(0, split).toString().split('\r\n');
      let status = 200;
      const headers = {};
      for (const line of head) {
        const [name, ...value] = line.split(':');
        if (name.toLowerCase() === 'status') status = Number.parseInt(value.join(':'), 10);
        else headers[name] = value.join(':').trim();
      }
      res.writeHead(status, headers);
      res.end(out.subarray(split + 4));
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;

  return {
    requests,
    /** Creates the bare repo `<name>.git`; returns its directory and clone URL. */
    async createRepo(name) {
      const dir = path.join(root, `${name}.git`);
      await run('git', ['init', '--bare', '--initial-branch=main', dir]);
      return { dir, cloneUrl: `${url}/${name}.git` };
    },
    async close() {
      await new Promise((resolve) => server.close(resolve));
      await rm(root, { recursive: true, force: true });
    },
  };
}

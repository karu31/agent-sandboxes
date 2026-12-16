// A local stand-in for the GitHub REST API. Routes are registered per test;
// a route is keyed by method and path, with or without the query string;
// every request is recorded so tests can assert what the CLI sent.
import http from 'node:http';

export async function startFakeGitHub() {
  const routes = new Map();
  const requests = [];

  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      const request = {
        method: req.method,
        path: req.url,
        headers: req.headers,
        body: body ? JSON.parse(body) : undefined,
      };
      requests.push(request);
      // A route registered without a query string also serves that path with any query.
      const handler = routes.get(`${req.method} ${req.url}`) ?? routes.get(`${req.method} ${req.url.split('?')[0]}`);
      const { status, json } = handler
        ? handler(request)
        : { status: 404, json: { message: 'Not Found' } };
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(json));
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    /** Register a handler: route('POST /path', (request) => ({ status, json })). */
    route(key, handler) {
      routes.set(key, handler);
    },
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

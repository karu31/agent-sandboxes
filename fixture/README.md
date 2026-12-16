# sandbox-fixture

A small Vite React app that proves the agent-sandboxes `node-web` kit. Its source of truth is `fixture/` in the agent-sandboxes repo; `karu31/sandbox-fixture` is a published copy.

- Node from `.nvmrc`, pnpm from `packageManager` in `package.json`.
- Postgres from `compose.yaml` (data in a tmpfs, so there's no volume to clean up).
- One Vitest test against Postgres (`src/db.spec.js`) and one Playwright test (`e2e/app.spec.js`).

Run the checks the way `agent-sandboxes selftest` and CI do:

```
mise install                                  # in a node-web sandbox; elsewhere, any Node from .nvmrc with corepack
pnpm install --frozen-lockfile
pnpm build
pnpm db:up                                    # docker compose up --detach --wait
pnpm test
pnpm exec playwright install chromium         # add --with-deps outside a node-web sandbox
pnpm e2e
pnpm db:down
```

Test files are named `*.spec.js` so the agent-sandboxes repo's own `node --test` run doesn't pick them up.

## License

[MIT](LICENSE)

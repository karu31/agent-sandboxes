// Spawns the host CLI as a black box with its external dependencies injected.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const CLI = fileURLToPath(new URL('../bin/agent-sandboxes.js', import.meta.url));

/**
 * @param {string[]} args
 * @param {{ home?: string, githubApi?: string, sbx?: string, cwd?: string, env?: Record<string, string | undefined> }} deps
 *   env: extra variables; an undefined value removes the variable
 * @returns {Promise<{ code: number, stdout: string, stderr: string }>}
 */
export function runCli(args, { home, githubApi, sbx, cwd, env: extra = {} } = {}) {
  const env = { ...process.env };
  for (const [name, value] of Object.entries(extra)) {
    if (value === undefined) delete env[name];
    else env[name] = value;
  }
  if (home) env.AGENT_SANDBOXES_HOME = home;
  if (githubApi) env.AGENT_SANDBOXES_GITHUB_API = githubApi;
  if (sbx) env.AGENT_SANDBOXES_SBX = sbx;

  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, ...args], { env, cwd });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

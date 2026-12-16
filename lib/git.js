// Runs git on the host. The owner's token reaches git only through the
// environment (GIT_CONFIG_* for an http.extraHeader), never through argv or
// a file, and git's own credential helpers are switched off so they can't
// prompt or use another account.
import { spawn } from 'node:child_process';
import { CliError } from './errors.js';

/**
 * Environment for git commands that talk to GitHub as the owner.
 * @param {string} token
 */
export function ownerGitEnv(token) {
  const basic = Buffer.from(`x-access-token:${token}`).toString('base64');
  return {
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_COUNT: '2',
    GIT_CONFIG_KEY_0: 'credential.helper',
    GIT_CONFIG_VALUE_0: '',
    GIT_CONFIG_KEY_1: 'http.extraHeader',
    GIT_CONFIG_VALUE_1: `Authorization: Basic ${basic}`,
  };
}

/**
 * Runs `git <args>` and resolves with its exit code and output. Fails only
 * when git can't be started.
 * @param {string[]} args
 * @param {{ cwd: string, env?: Record<string, string> }} opts
 * @returns {Promise<{ code: number, stdout: string, stderr: string }>}
 */
export function git(args, { cwd, env = {} }) {
  return new Promise((resolve, reject) => {
    const child = spawn('git', args, { cwd, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));
    child.on('error', (err) => reject(new CliError(`cannot run git: ${err.code ?? err.message}`)));
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

/** Like git(), but fails with a CliError naming `what` on a non-zero exit. */
export async function gitOk(what, args, opts) {
  const res = await git(args, opts);
  if (res.code !== 0) throw new CliError(`${what} failed: ${res.stderr.trim() || `git exited with ${res.code}`}`);
  return res.stdout;
}

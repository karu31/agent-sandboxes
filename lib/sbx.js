// Runs the `sbx` executable. Its progress output goes to our stderr so that
// the CLI's stdout carries only the command's own result.
import { spawn } from 'node:child_process';
import { sbxExecutable } from './env.js';
import { CliError } from './errors.js';

/**
 * Runs `sbx <args>` and fails with a CliError on a non-zero exit.
 * @param {string[]} args
 * @param {{ capture?: boolean }} [opts] capture: return stdout instead of forwarding it
 * @returns {Promise<string>} stdout when captured, otherwise ''
 */
export function sbx(args, { capture = false } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(sbxExecutable(), args, { stdio: ['ignore', 'pipe', 'inherit'] });
    let stdout = '';
    child.stdout.on('data', (chunk) => {
      if (capture) stdout += chunk;
      else process.stderr.write(chunk);
    });
    child.on('error', (err) => reject(new CliError(`cannot run ${sbxExecutable()}: ${err.code ?? err.message}`)));
    child.on('close', (code) => {
      if (code === 0) resolve(stdout);
      else reject(new CliError(`sbx ${args.filter((arg) => !arg.startsWith('-')).slice(0, 2).join(' ')} failed with exit code ${code}`));
    });
  });
}

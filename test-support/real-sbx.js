// Runs the real sbx for the in-kit tests, which only run on the Windows host
// when AGENT_SANDBOXES_KIT_TESTS=1 (CI, on Linux with no microVMs, skips them).
import { spawn } from 'node:child_process';

export const kitTestsSkip =
  process.env.AGENT_SANDBOXES_KIT_TESTS === '1' ? false : 'needs sbx on the Windows host: set AGENT_SANDBOXES_KIT_TESTS=1';

/**
 * @param {string[]} args
 * @param {string} [stdin]
 * @returns {Promise<{ code: number, stdout: string, stderr: string }>}
 */
export function sbx(args, stdin = '') {
  return new Promise((resolve, reject) => {
    const child = spawn(process.env.AGENT_SANDBOXES_SBX || 'sbx', args, { stdio: 'pipe' });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(stdin);
  });
}

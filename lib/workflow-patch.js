// The workflow-change protocol (docs/repo-requirements.md): an agent can't push
// `.github/workflows/` changes, so it puts them as a unified diff in one fenced
// block with the info string `diff workflow-patch` in its PR body.
import { CliError } from './errors.js';

export const INFO_STRING = 'diff workflow-patch';
export const WORKFLOWS_DIR = '.github/workflows/';

const OPEN = /^ {0,3}(`{3,}|~{3,})[ \t]*diff[ \t]+workflow-patch[ \t]*$/;

/**
 * Returns the diff in the PR body's one `diff workflow-patch` block.
 * @param {string | null} body
 */
export function extractWorkflowPatch(body) {
  const lines = (body ?? '').replace(/\r\n?/g, '\n').split('\n');
  const blocks = [];
  for (let i = 0; i < lines.length; i++) {
    const open = OPEN.exec(lines[i]);
    if (!open) continue;
    const fence = open[1];
    const close = new RegExp(`^ {0,3}${fence[0] === '`' ? '`' : '~'}{${fence.length},}[ \\t]*$`);
    const end = lines.findIndex((line, j) => j > i && close.test(line));
    if (end === -1) throw new CliError(`the \`${INFO_STRING}\` block in the PR body is not closed`);
    blocks.push(lines.slice(i + 1, end).join('\n') + '\n');
    i = end;
  }
  if (blocks.length === 0) {
    throw new CliError(`no workflow patch found: the PR body has no fenced block opened with \`\`\`${INFO_STRING}`);
  }
  if (blocks.length > 1) {
    throw new CliError(`the PR body has ${blocks.length} \`${INFO_STRING}\` blocks: put the whole workflow change in one`);
  }
  if (!blocks[0].trim()) throw new CliError(`the \`${INFO_STRING}\` block in the PR body is empty`);
  return blocks[0];
}

/**
 * Paths outside `.github/workflows/` among the paths a patch touches.
 * @param {string[]} paths
 */
export function pathsOutsideWorkflows(paths) {
  return paths.filter((p) => !p.startsWith(WORKFLOWS_DIR) || p.split('/').some((part) => part === '..' || part === '.'));
}

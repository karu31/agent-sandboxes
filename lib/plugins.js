// Installs the Claude Code plugins a repo enables in its .claude/settings.json.
// Claude doesn't do it by itself: it only reports an enabled plugin that isn't
// installed. Everything is fetched inside the sandbox, nothing from the host.
import { CliError } from './errors.js';
import { WORKSPACE } from './sandbox.js';
import { sbx } from './sbx.js';

const SETTINGS = '.claude/settings.json';
// The names come from the repo: a leading '-' would be read as an option.
const PLUGIN_ID = /^[A-Za-z0-9][\w.-]*@[A-Za-z0-9][\w.-]*$/;

/** @returns {Promise<string[]>} the keys of enabledPlugins that aren't switched off */
async function enabledPlugins(execInWorkspace) {
  const text = await sbx([...execInWorkspace, 'sh', '-c', `if [ -f ${SETTINGS} ]; then cat ${SETTINGS}; fi`], { capture: true });
  if (text.trim() === '') return [];
  let settings;
  try {
    settings = JSON.parse(text);
  } catch {
    throw new CliError(`the repo's ${SETTINGS} is not valid JSON`);
  }
  return Object.entries(settings?.enabledPlugins ?? {}).filter(([, enabled]) => enabled).map(([id]) => id);
}

/**
 * Installs the plugins the sandbox's clone enables. A plugin that can't be
 * installed doesn't make the sandbox unusable, so failures are only reported.
 * @param {string} name the sandbox
 * @param {(message: string) => void} warn
 * @returns {Promise<string[]>} the plugins installed
 */
export async function installRepoPlugins(name, warn) {
  const execInWorkspace = ['exec', '-w', WORKSPACE, name];
  const installed = [];

  /** @returns {Promise<boolean>} false when it failed, which is reported */
  async function attempt(action, step) {
    try {
      await step();
      return true;
    } catch (err) {
      if (!(err instanceof CliError)) throw err;
      warn(`could not ${action}: ${err.message}`);
      return false;
    }
  }

  let ids = [];
  await attempt('read which Claude plugins the repo enables', async () => {
    ids = await enabledPlugins(execInWorkspace);
  });
  const valid = ids.filter((id) => {
    if (PLUGIN_ID.test(id)) return true;
    warn(`skipping a Claude plugin: ${JSON.stringify(id)} is not a plugin@marketplace name`);
    return false;
  });
  if (valid.length === 0) return installed;

  // `plugin install` needs the marketplaces registered first. With this variable,
  // Claude registers its official one and the ones the repo declares before it
  // answers; /usage is a local command, so no model is called. It only reads the
  // repo's declarations in a trusted directory, and sbx's stock claude workload
  // already trusts the workspace.
  await attempt('register the Claude plugin marketplaces', () =>
    sbx([...execInWorkspace, 'env', 'CLAUDE_CODE_SYNC_PLUGIN_INSTALL=1', 'claude', '-p', '/usage'], { capture: true }));
  for (const id of valid) {
    // Project scope, so the repo's settings keep deciding whether it's on.
    const ok = await attempt(`install the Claude plugin ${id}`, () =>
      sbx([...execInWorkspace, 'claude', 'plugin', 'install', id, '--scope', 'project']));
    if (ok) installed.push(id);
  }
  return installed;
}

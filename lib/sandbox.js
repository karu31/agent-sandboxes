// Creates a repo's sandbox: the global network policy the kits need, a
// mountless sandbox from the base kit plus an optional stack kit, a GitHub
// token scoped to it, the bot git identity, the owner's Claude user settings
// and a clone of the repo. Shared by `new-sandbox` and `selftest`.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CliError } from './errors.js';
import { readBotIdentity } from './github-app.js';
import { sbx } from './sbx.js';

const CLI_ENTRY = fileURLToPath(new URL('../bin/agent-sandboxes.js', import.meta.url));
const KITS_DIR = new URL('../kits/', import.meta.url);
// The stock sbx workload the kits are mixed into (ADR-0004).
const AGENT = 'claude';
// Mountless sandboxes keep the agent's workspace inside the VM.
export const WORKSPACE = '/home/agent/workspace';
// Merges the base kit's user settings into the settings.json the stock workload
// writes, keeping its hooks and status line. jq ships with the stock workload.
const MERGE_USER_SETTINGS =
  'f="$HOME/.claude/settings.json"; ' +
  'merged=$(jq -s ".[0] * .[1]" "$f" /usr/local/share/agent-sandboxes/claude-user-settings.json) && ' +
  'printf "%s\\n" "$merged" > "$f"';
// Network destinations a stack kit needs beyond the balanced preset, one per line.
const NETWORK_ALLOW_FILE = 'network-allow.txt';

const KIT_NAME = /^[a-z0-9][a-z0-9-]*$/;
// A size as sbx reads it, except that the unit is required: to sbx, a bare 8 is 8 bytes.
const MEMORY_SIZE = /^\d+(\.\d+)?[kmgt]i?b?$/i;
// No leading zeros: sbx would read 010 as octal.
const CPU_COUNT = /^(0|[1-9]\d*)$/;

/** A step after `sbx create` failed: the sandbox exists but isn't usable. */
export class IncompleteSandboxError extends CliError {}

function kitDir(name) {
  return fileURLToPath(new URL(name, KITS_DIR));
}

/**
 * Checks that `name` is a stack kit: a directory under kits/ holding its
 * <name>.yaml descriptor, other than base, which is always applied.
 */
export function checkStackKit(name) {
  if (name === 'base') throw new CliError('the base kit is always included; --stack names an additional kit');
  if (!KIT_NAME.test(name) || !existsSync(path.join(kitDir(name), `${name}.yaml`))) {
    throw new CliError(`unknown stack kit: ${name}`);
  }
}

/**
 * Checks that `size` is written as a memory size. sbx checks it against its
 * minimum and the host's memory, before it creates anything.
 */
export function checkMemory(size) {
  if (!MEMORY_SIZE.test(size)) throw new CliError(`invalid --memory "${size}": expected a size with a unit, such as 512m or 8g`);
}

/** Checks that `count` is a whole number. sbx checks it against the host's CPUs. */
export function checkCpus(count) {
  if (!CPU_COUNT.test(count)) throw new CliError(`invalid --cpus "${count}": expected a whole number, such as 4 (0 for all host CPUs)`);
}

/** sbx sandbox names: 2-63 letters, digits and hyphens (periods avoided). */
export function sandboxName(repo) {
  const name = repo.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 63).replace(/-+$/, '');
  if (name.length < 2) throw new CliError(`cannot derive a sandbox name from ${repo}`);
  return name;
}

async function globalNetworkRules() {
  let rules;
  try {
    ({ rules } = JSON.parse(await sbx(['policy', 'ls', '--json'], { capture: true })));
  } catch (err) {
    if (err instanceof CliError) throw err;
    throw new CliError('sbx policy ls --json returned unexpected output');
  }
  return (rules ?? []).filter((rule) => rule.scope === 'global' && rule.resource_type === 'network');
}

/**
 * Local sbx network policy is global, not per sandbox: `sbx policy init`
 * is a one-time setup. Initialize it as balanced when it's missing, and refuse
 * to go on when it's another preset.
 * @returns {Promise<object[]>} the global network rules ([] right after init)
 */
async function ensureBalancedPolicy() {
  const global = await globalNetworkRules();
  if (global.length === 0) {
    process.stderr.write('No global sbx network policy yet: initializing it as balanced.\n');
    await sbx(['policy', 'init', 'balanced']);
    // A fresh preset has none of a stack kit's extras, which are beyond balanced.
    return [];
  }
  // balanced = default allow lists (AI services, package registries, ...) on top of deny-all.
  const denyAll = global.some((rule) => rule.id === 'default-deny-all' && rule.decision === 'deny');
  const defaultAllows = global.some((rule) => rule.id?.startsWith('default-') && rule.decision === 'allow');
  if (!denyAll || !defaultAllows) {
    throw new CliError('the global sbx network policy is not the balanced preset; reset it with `sbx policy reset` and `sbx policy init balanced`');
  }
  return global;
}

function stackNetworkAllows(stack) {
  const file = path.join(kitDir(stack), NETWORK_ALLOW_FILE);
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'));
}

/** Adds the stack kit's extra destinations that the global policy doesn't allow yet. */
async function allowStackNetwork(stack, globalRules) {
  const allowed = new Set(
    globalRules.filter((rule) => rule.decision === 'allow').flatMap((rule) => rule.resources ?? []),
  );
  const missing = stackNetworkAllows(stack).filter((resource) => !allowed.has(resource));
  if (missing.length === 0) return;
  process.stderr.write(`Allowing ${missing.join(', ')} in the global sbx network policy for the ${stack} kit.\n`);
  await sbx(['policy', 'allow', 'network', missing.join(',')]);
}

/**
 * Creates the sandbox and clones the repo into its workspace. A failure after
 * `sbx create` throws an IncompleteSandboxError.
 * @param {{ owner: string, repo: string, name: string, stack?: string, memory?: string, cpus?: string }} target
 *   memory, cpus: the sandbox's limits; sbx's defaults when left out
 */
export async function createSandbox({ owner, repo, name, stack, memory, cpus }) {
  const kits = ['base', ...(stack ? [stack] : [])].flatMap((kit) => ['--kit', kitDir(kit)]);
  const limits = [...(memory ? ['--memory', memory] : []), ...(cpus ? ['--cpus', cpus] : [])];

  // Read first, so a bad App config fails before anything is created.
  const bot = await readBotIdentity();
  const globalRules = await ensureBalancedPolicy();
  if (stack) await allowStackNetwork(stack, globalRules);
  // No workspace path after the agent: a mountless sandbox.
  // --skills=off: by default sbx shares a host folder of skills with every sandbox.
  await sbx(['create', '--name', name, '--skills=off', ...limits, AGENT, ...kits]);
  try {
    // sbx runs this on the host from a fresh temp dir: absolute, quoted paths only.
    const mint = `"${process.execPath}" "${CLI_ENTRY}" mint-token ${owner}/${repo}`;
    await sbx(['secret', 'set', 'github', '--sandbox', name, '--command', mint]);
    await sbx(['exec', name, 'git', 'config', '--global', 'user.name', bot.name]);
    await sbx(['exec', name, 'git', 'config', '--global', 'user.email', bot.email]);
    await sbx(['exec', name, 'sh', '-c', MERGE_USER_SETTINGS]);
    await sbx(['exec', '-w', WORKSPACE, name, 'git', 'clone', `https://github.com/${owner}/${repo}.git`, '.']);
  } catch (err) {
    if (err instanceof CliError) throw new IncompleteSandboxError(`${err.message}\nthe sandbox ${name} is incomplete`);
    throw err;
  }
}

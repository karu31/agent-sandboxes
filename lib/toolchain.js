// Reads a toolchain, the tool versions several repos share, from the owner's
// toolchains directory: <name>.env has the versions, <name>.repos.txt the repos.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { appHome } from './env.js';
import { CliError } from './errors.js';
import { parseRepo } from './repo.js';

/**
 * @param {string} name
 * @returns {Promise<{ text: string, pins: Map<string, string>, repos: string[] }>}
 *   text: the versions file as the repos get it, with LF line endings
 */
export async function readToolchain(name) {
  const dir = path.join(appHome(), 'toolchains');
  const envFile = path.join(dir, `${name}.env`);
  const listFile = path.join(dir, `${name}.repos.txt`);
  const text = await readOwnerFile(envFile);
  return { text, pins: parsePins(text, envFile), repos: parseRepoList(await readOwnerFile(listFile), listFile) };
}

async function readOwnerFile(file) {
  let text;
  try {
    text = await readFile(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') throw new CliError(`missing ${file}`);
    throw new CliError(`cannot read ${file}: ${err.code ?? err.message}`);
  }
  // Windows editors can add a BOM and CRLF; a shell on Linux sources the repos' copy.
  text = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  return text.endsWith('\n') ? text : `${text}\n`;
}

/**
 * Repos source the file from their install scripts, so only comments and plain
 * `NAME=value` lines are accepted: nothing a shell would expand or run.
 */
function parsePins(text, file) {
  const pins = new Map();
  text.split('\n').forEach((line, i) => {
    if (line === '' || line.startsWith('#')) return;
    const match = /^([A-Z][A-Z0-9_]*)=([A-Za-z0-9._+-]+)$/.exec(line);
    if (!match) throw new CliError(`${file}:${i + 1}: expected a comment or NAME=value with a plain value`);
    const [, name, value] = match;
    if (pins.has(name)) throw new CliError(`${file}:${i + 1}: ${name} is set twice`);
    if (name.endsWith('_SHA256') && !/^[0-9a-f]{64}$/.test(value)) {
      throw new CliError(`${file}:${i + 1}: ${name} is not a SHA-256`);
    }
    pins.set(name, value);
  });
  if (pins.size === 0) throw new CliError(`${file} has no versions`);
  return pins;
}

function parseRepoList(text, file) {
  const repos = [];
  text.split('\n').forEach((raw, i) => {
    const line = raw.replace(/#.*/, '').trim();
    if (!line) return;
    if (!parseRepo(line)) throw new CliError(`${file}:${i + 1}: not an <owner/repo>: ${line}`);
    repos.push(line);
  });
  if (repos.length === 0) throw new CliError(`${file} lists no repos`);
  return repos;
}

/**
 * What changes between a repo's file and the toolchain, one entry per name. The
 * repo's file may be malformed: lines that aren't pins are ignored.
 * @param {string} oldText
 * @param {Map<string, string>} pins
 * @returns {string[]}
 */
export function describeChanges(oldText, pins) {
  const old = new Map([...oldText.matchAll(/^([A-Z][A-Z0-9_]*)=(.*?)\r?$/gm)].map((m) => [m[1], m[2]]));
  const changes = [];
  for (const [name, value] of pins) {
    if (!old.has(name)) changes.push(`${name} added: ${value}`);
    else if (old.get(name) !== value) changes.push(`${name} ${old.get(name)} -> ${value}`);
  }
  for (const name of old.keys()) if (!pins.has(name)) changes.push(`${name} removed`);
  return changes.length > 0 ? changes : ['comments only'];
}

// External dependencies of the host CLI, injectable through environment
// variables so tests can point them at fakes. Nothing here depends on the
// current working directory: sbx runs `mint-token` from a fresh temp dir.
import os from 'node:os';
import path from 'node:path';

/** Owner profile directory holding the App config, private key, and the owner's setup files and toolchains. */
export function appHome() {
  return process.env.AGENT_SANDBOXES_HOME || path.join(os.homedir(), '.agent-sandboxes');
}

/** Base URL of the GitHub REST API, without a trailing slash. */
export function githubApiUrl() {
  return (process.env.AGENT_SANDBOXES_GITHUB_API || 'https://api.github.com').replace(/\/+$/, '');
}

/** The `sbx` executable to run. */
export function sbxExecutable() {
  return process.env.AGENT_SANDBOXES_SBX || 'sbx';
}

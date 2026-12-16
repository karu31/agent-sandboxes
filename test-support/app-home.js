// Builds a throwaway owner profile directory holding App config and a test key.
import { generateKeyPairSync } from 'node:crypto';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const KEY_FILE = 'private-key.pem';

/** @param {{ appId?: number, appSlug?: string, botUserId?: number, withKey?: boolean, withConfig?: boolean }} opts */
export async function makeAppHome({ appId = 12345, appSlug = 'my-agents', botUserId = 987654, withKey = true, withConfig = true } = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'agent-sandboxes-home-'));
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const privatePem = privateKey.export({ type: 'pkcs1', format: 'pem' });
  if (withConfig) {
    await writeFile(path.join(dir, 'config.json'), JSON.stringify({ appId, appSlug, botUserId }));
  }
  if (withKey) {
    await writeFile(path.join(dir, KEY_FILE), privatePem);
  }
  return { dir, appId, publicKey, privatePem };
}

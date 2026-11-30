import { createHash } from 'node:crypto';
import { lstat, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { LOBBY_DEFAULT_VERSION, versionById } from '../../shared/versions.js';

/** @typedef {{ id: string, name: string, version: string, build: string }} AiBotIdentity */
/** @typedef {{ identity: AiBotIdentity, gameVersions: readonly string[], sources: Readonly<Record<string, string>> }} AiBotPlugin */

const ID = /^[a-z][a-z0-9-]{0,31}$/;
const VERSION = /^(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,3})$/;
const MAX_SOURCE_SIZE = 512 * 1024;

async function entries(directory) {
  return (await readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
}

async function readText(file, maxBytes) {
  const stat = await lstat(file);
  if (!stat.isFile() || stat.size > maxBytes) throw new Error('expected a regular file within the size limit');
  const bytes = await readFile(file);
  if (bytes.length > maxBytes) throw new Error('file exceeds its size limit');
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

async function loadVersion(directory, id, version) {
  const sources = Object.create(null);
  let name = id;
  let gameVersions = [LOBBY_DEFAULT_VERSION];
  let used = 0;
  async function addSources(path, prefix = '', depth = 0) {
    for (const entry of await entries(path)) {
      if (entry.name.startsWith('.')) continue;
      if (entry.isSymbolicLink()) throw new Error('links are not allowed');
      if (!/^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/.test(entry.name) || entry.name.length > 40) {
        throw new Error('invalid source path');
      }
      const child = join(path, entry.name);
      if (entry.isDirectory()) {
        if (depth >= 3) throw new Error('source directories are too deep');
        await addSources(child, prefix + entry.name + '/', depth + 1);
      } else if (entry.name === 'bot.json' && !prefix) {
        const meta = JSON.parse(await readText(child, 8192));
        if (!meta || typeof meta !== 'object' || Array.isArray(meta)
          || Object.keys(meta).some(key => key !== 'name' && key !== 'gameVersions')) throw new Error('invalid bot.json');
        name = meta.name ?? name;
        gameVersions = meta.gameVersions ?? gameVersions;
      } else if (entry.name.endsWith('.js')) {
        if (Object.keys(sources).length >= 32) throw new Error('more than 32 source files');
        const source = await readText(child, MAX_SOURCE_SIZE - used);
        used += Buffer.byteLength(source);
        sources[prefix + entry.name] = source;
      }
    }
  }
  await addSources(directory);
  if (!Object.hasOwn(sources, 'bot.js')) throw new Error('missing bot.js');
  if (typeof name !== 'string' || !name.trim() || name.length > 64 || /[\x00-\x1f\x7f]/.test(name)) throw new Error('invalid name');
  if (!Array.isArray(gameVersions) || !gameVersions.length || gameVersions.length > 8
    || gameVersions.some(v => typeof v !== 'string' || !versionById(v)) || new Set(gameVersions).size !== gameVersions.length) {
    throw new Error('invalid gameVersions');
  }
  const sourceList = Object.keys(sources).sort().map(path => [path, sources[path]]);
  const build = createHash('sha256').update(JSON.stringify(sourceList)).digest('hex');
  return Object.freeze({
    identity: Object.freeze({ id: 'plugin.' + id + '.' + version, name: name.trim(), version, build }),
    gameVersions: Object.freeze(gameVersions), sources: Object.freeze(sources),
  });
}

/** Snapshot operator-installed source folders once. No bot code runs in the lobby. */
export async function loadAiBotCatalog(directory, log = console) {
  /** @type {Map<string, AiBotPlugin>} */
  const catalog = new Map();
  let families;
  try {
    families = await entries(directory);
  } catch (error) {
    if (error.code === 'ENOENT') return catalog;
    throw error;
  }
  for (const family of families) {
    if (!family.isDirectory() || !ID.test(family.name)) continue;
    const root = join(directory, family.name);
    for (const release of await entries(root)) {
      if (!release.isDirectory() || !VERSION.test(release.name)) continue;
      if (catalog.size >= 32) {
        log.warn?.('[aibot] at most 32 strategy versions can be loaded');
        return catalog;
      }
      try {
        const plugin = await loadVersion(join(root, release.name), family.name, release.name);
        catalog.set(plugin.identity.id, plugin);
      } catch (error) {
        log.warn?.('[aibot] skipped ' + family.name + '/' + release.name + ': ' + error.message);
      }
    }
  }
  return catalog;
}

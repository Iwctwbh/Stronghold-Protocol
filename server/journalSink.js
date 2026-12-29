import { randomUUID } from 'node:crypto';
import { mkdir, realpath, rename, unlink, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const defaults = ['public', 'data', 'shared', 'server'].map(name => resolve(root, name));
const denied = 'archive must be outside the served directories';

function inside(path, directory) {
  const rel = relative(directory, path);
  return !rel || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`));
}

// Journals and encrypted saves share one write policy. Check the real paths again at each write
// so a redirected logs directory or a custom static mount cannot expose either kind of file.
export function privateFolder(name, mounts = []) {
  const folder = resolve(root, name);
  const served = [...defaults, ...mounts.map(dir => resolve(dir))];
  if (served.some(dir => inside(folder, dir))) return null;
  return async () => {
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const actual = await realpath(folder);
    const roots = await Promise.all(served.map(dir => realpath(dir)));
    if (roots.some(dir => inside(actual, dir))) throw Error(denied);
    return actual;
  };
}

export async function writePrivateFile(path, data) {
  const temporary = path + '.tmp';
  try {
    await writeFile(temporary, data, { flag: 'wx', mode: 0o600 });
    await rename(temporary, path);
  } catch (error) {
    if (error.code !== 'EEXIST') await unlink(temporary).catch(() => {});
    throw error;
  }
}

export function createJournalSink(setting, log, mounts = []) {
  const selected = setting?.trim();
  if (selected?.toLowerCase() === 'off') return null;
  const folder = privateFolder(selected || 'logs/matches', mounts);
  if (!folder) { log.warn?.('[journal] ' + denied); return null; }
  return async (snapshot) => {
    const tag = /^[A-Z0-9]+$/i.test(snapshot.roomCode) ? snapshot.roomCode : 'match';
    const stamp = new Date().toISOString().replace(/:/g, '-');
    try {
      const name = join(await folder(), `${stamp}-${tag}-${randomUUID()}.json`);
      await writePrivateFile(name, JSON.stringify(snapshot) + '\n');
    } catch (error) {
      log.warn?.(`[journal] archive failed: ${error.message}`);
    }
  };
}

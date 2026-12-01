import { randomUUID } from 'node:crypto';
import { mkdir, realpath, rename, unlink, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export function createJournalSink(setting, log) {
  const selected = setting?.trim();
  if (selected?.toLowerCase() === 'off') return null;
  const root = fileURLToPath(new URL('../', import.meta.url));
  const folder = resolve(root, selected || 'logs/matches');
  const servedRoots = ['public', 'data', 'shared', 'server'].map(name => resolve(root, name));
  const inside = (path, directory) => {
    const rel = relative(directory, path);
    return !rel || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`));
  };
  const denied = '[journal] archive must be outside the served directories';
  if (servedRoots.some(directory => inside(folder, directory))) {
    log.warn?.(denied);
    return null;
  }
  return async (snapshot) => {
    const tag = /^[A-Z0-9]+$/i.test(snapshot.roomCode) ? snapshot.roomCode : 'match';
    const stamp = new Date().toISOString().replace(/:/g, '-');
    let temporary = null;
    try {
      await mkdir(folder, { recursive: true, mode: 0o700 });
      const actualFolder = await realpath(folder);
      const actualRoots = await Promise.all(servedRoots.map(directory => realpath(directory)));
      if (actualRoots.some(directory => inside(actualFolder, directory))) { log.warn?.(denied); return; }
      const name = join(actualFolder, `${stamp}-${tag}-${randomUUID()}.json`);
      temporary = name + '.tmp';
      await writeFile(temporary, JSON.stringify(snapshot) + '\n', { flag: 'wx', mode: 0o600 });
      await rename(temporary, name);
    } catch (error) {
      if (temporary && error.code !== 'EEXIST') await unlink(temporary).catch(() => {});
      log.warn?.(`[journal] archive failed: ${error.message}`);
    }
  };
}

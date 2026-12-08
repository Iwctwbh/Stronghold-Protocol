// Platform-dependent test capabilities.
//
// Directory symlinks can be replaced by junctions on Windows without elevation. File symlinks still need the Windows
// developer mode or SeCreateSymbolicLinkPrivilege, so tests that specifically exercise a file reparse point skip only
// when that operation is unavailable. Linux and macOS never skip.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

/** Create a directory link with the strongest available primitive for this platform. */
export function linkDirectory(target, link) {
  fs.symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir');
}

let fileSymlinkSupport;

/** Whether this process may create a file symlink, probed once in a disposable directory. */
export function supportsFileSymlinks() {
  if (fileSymlinkSupport !== undefined) return fileSymlinkSupport;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-link-capability-'));
  const target = path.join(dir, 'target');
  const link = path.join(dir, 'link');
  fs.writeFileSync(target, 'link capability');
  try {
    fs.symlinkSync(target, link);
    fileSymlinkSupport = true;
  } catch (e) {
    if (!['EPERM', 'EACCES', 'ENOSYS', 'UNKNOWN'].includes(e?.code)) throw e;
    fileSymlinkSupport = false;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  return fileSymlinkSupport;
}

/** Mark a test skipped and return false when a test's file reparse point cannot be created in this environment. */
export function requireFileSymlinks(t) {
  if (supportsFileSymlinks()) return true;
  t.skip(`file symlinks are unavailable on ${process.platform}`);
  return false;
}

let python;

/**
 * The available Python 3 executable and prefix arguments, or null. Windows commonly exposes only the `py -3` launcher;
 * Microsoft Store's disabled `python3.exe` stub returns 9009 and is deliberately rejected by the status check.
 * @returns {{ command: string, args: string[] } | null}
 */
export function python3() {
  if (python !== undefined) return python;
  for (const candidate of [
    { command: 'python3', args: [] },
    { command: 'python', args: [] },
    { command: 'py', args: ['-3'] },
  ]) {
    const r = spawnSync(candidate.command, [...candidate.args, '--version'], { encoding: 'utf8' });
    if (r.status === 0 && /^Python 3\./m.test(`${r.stdout}${r.stderr}`)) {
      python = candidate;
      return python;
    }
  }
  python = null;
  return python;
}

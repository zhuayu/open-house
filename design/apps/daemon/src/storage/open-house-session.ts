import {
  closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync,
  readFileSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { isOpaqueValue, randomValue } from '../integrations/open-house-auth.js';

export type StoredAccount = { token: string; revision: string; expiresAt: number };

/** Per-instance storage, under the daemon data root and outside all projects. */
export function accountStore(dataDir: string) {
  const directory = join(dataDir, 'open-house-auth');
  const file = join(directory, 'session.json');

  function present() {
    const dir = lstatSync(directory, { throwIfNoEntry: false });
    if (!dir) return false;
    if (!dir.isDirectory() || (dir.mode & 0o077) !== 0 ||
      (process.getuid && dir.uid !== process.getuid())) throw new Error('unsafe_session_directory');
    return true;
  }

  return {
    load(): StoredAccount | null {
      if (!present() || !lstatSync(file, { throwIfNoEntry: false })) return null;
      const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const stat = fstatSync(fd);
        if (!stat.isFile() || stat.nlink !== 1 || stat.size > 4096 || (stat.mode & 0o077) !== 0 ||
          (process.getuid && stat.uid !== process.getuid())) throw new Error('unsafe_session_file');
        const { token, revision, expiresAt } = JSON.parse(readFileSync(fd, 'utf8'));
        if (!isOpaqueValue(token) || !isOpaqueValue(revision) || !Number.isSafeInteger(expiresAt)) {
          throw new Error('invalid_session');
        }
        return { token, revision, expiresAt };
      } finally {
        closeSync(fd);
      }
    },
    save({ token, revision, expiresAt }: StoredAccount) {
      if (!present()) mkdirSync(directory, { mode: 0o700 });
      const temporary = join(directory, randomValue() + '.tmp');
      try {
        writeFileSync(temporary, JSON.stringify({ token, revision, expiresAt }), { mode: 0o600, flag: 'wx' });
        renameSync(temporary, file);
      } finally {
        rmSync(temporary, { force: true });
      }
    },
    clear() {
      if (present()) rmSync(file, { force: true });
    },
  };
}

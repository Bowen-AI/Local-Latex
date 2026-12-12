import { execFile } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { promisify } from 'util';
import { computeFileChecksum } from './checksum';

const execFileAsync = promisify(execFile);
const binary = path.join('bin', 'universal-darwin', 'latexmk');

export function bundledArchive(extensionPath: string): string | undefined {
  if (process.platform !== 'darwin') return undefined;
  // Both Apple silicon and Intel slices are in the same universal distribution.
  const archive = path.join(extensionPath, 'resources', 'texlive', 'darwin-arm64', 'runtime.tar.xz');
  return fs.existsSync(archive) ? archive : undefined;
}

const installations = new Map<string, Promise<string>>();

/** Install only the archive shipped within this extension. Never run a project installer or rc file. */
export function unpackTexLive(archive: string, storagePath: string): Promise<string> {
  const key = JSON.stringify([archive, storagePath]);
  let installation = installations.get(key);
  if (!installation) {
    installation = extract(archive, storagePath).catch((error) => {
      installations.delete(key);
      throw error;
    });
    installations.set(key, installation);
  }
  return installation;
}

async function extract(archive: string, storagePath: string): Promise<string> {
  const checksum = await computeFileChecksum(archive);
  const destination = path.join(storagePath, 'texlive-' + checksum.slice(0, 16));
  const executable = path.join(destination, binary);
  if (fs.existsSync(executable)) return executable;

  await fs.promises.mkdir(storagePath, { recursive: true });
  const temporary = await fs.promises.mkdtemp(path.join(storagePath, 'unpack-'));
  try {
    await execFileAsync('/usr/bin/tar', ['-xf', archive, '-C', temporary], {
      env: { PATH: '/usr/bin:/bin' }, timeout: 120000,
    });
    await fs.promises.access(path.join(temporary, binary), fs.constants.X_OK);
    try {
      await fs.promises.rename(temporary, destination);
    } catch (error) {
      // Another VS Code window may have completed the same atomic installation.
      if (!fs.existsSync(executable)) throw error;
    }
    return executable;
  } finally {
    await fs.promises.rm(temporary, { recursive: true, force: true });
  }
}

export function texLiveEnvironment(binaryPath: string): NodeJS.ProcessEnv {
  return {
    HOME: process.env.HOME,
    USER: process.env.USER,
    TMPDIR: process.env.TMPDIR,
    PATH: path.dirname(binaryPath) + ':/usr/bin:/bin:/usr/sbin:/sbin',
    LC_ALL: 'C',
    max_print_line: '1000',
  };
}

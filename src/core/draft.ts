import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { promisify } from 'util';
import { gzip, gunzip } from 'zlib';
import { isPathInside } from './workspaceSafety';

const compress = promisify(gzip);
const decompress = promisify(gunzip);

export type Drafts = ReadonlyMap<string, string>;

/**
 * Mirror only directories containing unsaved files. Link their other entries
 * so that relative inputs, figures and bibliographies keep working without
 * copying entire research projects or changing anything in an editor.
 */
export async function withDrafts<T>(
  root: string, mainFile: string, drafts: Drafts, action: (sourceRoot: string) => Promise<T>,
  privateWork?: string
): Promise<T> {
  if (!drafts.size) return action(root);
  const branches = new Set<string>();
  for (const file of [mainFile, ...drafts.keys(), ...(privateWork ? [privateWork] : [])]) {
    if (!path.relative(root, file) || !isPathInside(root, file)) throw new Error('Draft must be inside this workspace.');
    for (let dir = path.dirname(file); path.relative(root, dir); dir = path.dirname(dir)) branches.add(dir);
  }

  const mirror = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'latex-draft-')));
  async function populate(dir: string): Promise<void> {
    const target = path.join(mirror, path.relative(root, dir));
    if (dir !== root) await fs.mkdir(target);
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      if (entry.name === '.git') continue;
      const src = path.join(dir, entry.name);
      const dest = path.join(target, entry.name);
      if (src === privateWork) {
        // Seed the draft with the saved reference and bibliography cache. An
        // incomplete draft can never damage the saved build's intermediates.
        await fs.cp(src, dest, {
          recursive: true,
          filter: (file) => !/\.(?:pdf|synctex(?:\.gz)?|log)$/i.test(file),
        });
      } else if (drafts.has(src)) {
        await fs.writeFile(dest, drafts.get(src)!, { flag: 'wx' });
      } else if (branches.has(src)) {
        if (!entry.isDirectory()) throw new Error('Cannot preview drafts under a symbolic link.');
        await populate(src);
      } else if (process.platform === 'win32' && entry.isFile()) {
        // File symlinks may require administrator privileges on Windows.
        await fs.copyFile(src, dest);
      } else {
        await fs.symlink(src, dest, entry.isDirectory() ? 'junction' : 'file');
      }
    }
  }

  try {
    await populate(root);
    return await action(mirror);
  } finally {
    await fs.rm(mirror, { recursive: true, force: true });
  }
}

/** SyncTeX records absolute input paths even if TeX was invoked with a relative main file. */
export async function remapSyncTex(data: Buffer, from: string, to: string): Promise<Buffer> {
  if (from === to) return data;
  const text = (await decompress(data)).toString('utf8');
  // Windows TeX engines may emit forward slashes and uppercase drive letters
  // even when VS Code supplied a lowercase drive and native path separators.
  const mapped = text.replace(/^(Input:\d+:)([^\r\n]+)/gm, (record, prefix, file) => {
    if (!path.isAbsolute(file) || !isPathInside(from, file)) return record;
    return prefix + path.join(to, path.relative(from, file));
  });
  return compress(mapped, { level: 1 });
}

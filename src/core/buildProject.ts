import { createHash, randomUUID } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { compile, CompileOptions, CompileResult, getOutputPdfPath, resolveOutputDirectory } from './compiler';
import { Drafts, remapSyncTex, withDrafts } from './draft';
import { validateWorkspaceOutputDirectory } from './workspaceSafety';

async function publish(destination: string, source: string | Buffer): Promise<void> {
  const temporary = destination + '.' + randomUUID();
  try {
    if (typeof source === 'string') {
      await fs.promises.copyFile(source, temporary, fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE);
    } else {
      await fs.promises.writeFile(temporary, source, { flag: 'wx' });
    }
    await fs.promises.rename(temporary, destination);
  } finally {
    await fs.promises.rm(temporary, { force: true });
  }
}

/** Keep intermediate passes and failed runs away from the last successful PDF and its matching map. */
export async function buildProject(options: CompileOptions, drafts: Drafts): Promise<CompileResult> {
  const { workspaceRoot, mainFile, synctex, engine } = options;
  const outDir = resolveOutputDirectory(workspaceRoot, options.outputDirectory);
  const id = createHash('sha256').update(JSON.stringify([mainFile, engine, synctex])).digest('hex').slice(0, 16);
  const cache = path.join(outDir, '.latex-one-click', id);
  const work = path.join(cache, 'work');
  const destination = drafts.size ? path.join(cache, 'preview') : outDir;
  for (const dir of [outDir, cache, work, destination]) {
    const error = validateWorkspaceOutputDirectory(workspaceRoot, dir);
    if (error) throw new Error(error);
  }
  for (const dir of [path.dirname(cache), cache, work, ...(drafts.size ? [destination] : [])]) {
    if (fs.lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw new Error('Refusing to follow a symlink in the build cache.');
    }
  }
  await fs.promises.mkdir(destination, { recursive: true });
  const expected = getOutputPdfPath(workspaceRoot, destination, mainFile);
  const marker = path.join(work, '.incomplete');
  // An interrupted TeX pass can leave half-written .aux files. Keep the last
  // preview intact and start with fresh intermediates on the next attempt.
  if (fs.existsSync(marker)) {
    const owner = Number(await fs.promises.readFile(marker, 'utf8'));
    if (owner > 0 && owner !== process.pid) {
      try {
        process.kill(owner, 0);
        throw new Error('Another window is building this document.');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
      }
    }
    await fs.promises.rm(work, { recursive: true, force: true });
  }
  await fs.promises.mkdir(work, { recursive: true });
  return withDrafts(workspaceRoot, mainFile, drafts, async (sourceRoot) => {
    const sourceWork = path.join(sourceRoot, path.relative(workspaceRoot, work));
    if (!drafts.size) await fs.promises.writeFile(marker, String(process.pid), { flag: 'wx' });
    const result = await compile({
      ...options,
      outputDirectory: sourceWork,
      mainFile: path.join(sourceRoot, path.relative(workspaceRoot, mainFile)),
      forceRebuild: drafts.size > 0,
    });
    result.expectedPdfPath = expected;
    for (const log of result.logs) {
      const file = path.resolve(path.dirname(mainFile), log.file);
      log.file = file.replace(sourceRoot + path.sep, workspaceRoot + path.sep);
    }
    if (result.success && result.outputPdf) {
      const syncFile = result.outputPdf.replace(/\.pdf$/i, '.synctex.gz');
      const publishedSync = expected.replace(/\.pdf$/i, '.synctex.gz');
      if (synctex && fs.existsSync(syncFile)) {
        const map = drafts.size
          ? await remapSyncTex(await fs.promises.readFile(syncFile), sourceRoot, workspaceRoot)
          : syncFile;
        await publish(publishedSync, map);
      } else {
        await fs.promises.rm(publishedSync, { force: true });
      }
      await publish(expected, result.outputPdf);
      if (!drafts.size) await fs.promises.rm(marker);
      result.outputPdf = expected;
    } else {
      result.outputPdf = undefined;
    }
    return result;
  }, work);
}

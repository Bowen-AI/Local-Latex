import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { gunzipSync, gzipSync } from 'zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildProject } from '../../core/buildProject';
import type { CompileOptions } from '../../core/compiler';
import { runProcess } from '../../core/processRunner';

vi.mock('../../core/processRunner', () => ({ runProcess: vi.fn() }));

describe('buildProject', () => {
  let options: CompileOptions;
  let source: string;
  let savedPdf: string;
  let savedWork: string;

  const mapFor = (pdf: string) => pdf.replace(/\.pdf$/, '.synctex.gz');
  const readMap = async (pdf: string) => gunzipSync(await fs.readFile(mapFor(pdf))).toString();
  const draft = (text: string) => buildProject(options, new Map([[source, text]]));
  const saved = () => buildProject(options, new Map());

  beforeEach(async () => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'build project-')));
    const mainFile = path.join(root, 'paper', 'main.tex');
    source = path.join(root, 'paper', 'chapter.tex');
    savedPdf = path.join(root, 'out', 'main.pdf');
    await fs.mkdir(path.dirname(mainFile));
    await fs.writeFile(mainFile, '\\input{chapter}');
    await fs.writeFile(source, 'saved');
    options = {
      workspaceRoot: root, mainFile, outputDirectory: 'out', engine: 'pdflatex',
      binaryPath: 'fake-latexmk', timeoutMs: 5000, offlineOnly: true, synctex: true,
    };

    // Replace only the subprocess. Exercise actual argument handling, diagnostics,
    // filesystem publication and compressed SyncTeX as they run in the extension.
    vi.mocked(runProcess).mockImplementation(async ({ args, cwd }) => {
      const arg = args.find((value) => value.startsWith('-outdir='))!;
      const work = path.resolve(cwd, arg.slice('-outdir='.length));
      const input = path.join(cwd, 'chapter.tex');
      if (input === source) savedWork = work;
      const text = await fs.readFile(input, 'utf8');
      const failed = text === 'broken';
      // A failed pass may still leave a PDF, a corrupt .aux and a log behind.
      await fs.writeFile(path.join(work, 'main.pdf'), 'PDF ' + text);
      await fs.writeFile(path.join(work, 'main.aux'), text);
      if (args.includes('-synctex=1')) {
        const map = 'Input:1:' + input + '\nContent:\n' + text;
        await fs.writeFile(path.join(work, 'main.synctex.gz'), gzipSync(map));
      }
      if (failed) await fs.writeFile(path.join(work, 'main.log'), input + ':3: Bad command.\n');
      return { exitCode: failed ? 1 : 0, stdout: '', stderr: '', timedOut: false };
    });
  });

  afterEach(async () => {
    vi.resetAllMocks();
    await fs.rm(options.workspaceRoot, { recursive: true, force: true });
  });

  it('keeps drafts separate from the saved PDF, SyncTeX map and intermediate files', async () => {
    expect((await saved()).outputPdf).toBe(savedPdf);
    const preview = await draft('draft');
    expect(preview.success).toBe(true);
    expect(preview.outputPdf).not.toBe(savedPdf);
    expect(await fs.readFile(preview.outputPdf!, 'utf8')).toBe('PDF draft');
    expect(await readMap(preview.outputPdf!)).toBe('Input:1:' + source + '\nContent:\ndraft');
    expect(await fs.readFile(savedPdf, 'utf8')).toBe('PDF saved');
    expect(await readMap(savedPdf)).toBe('Input:1:' + source + '\nContent:\nsaved');
    expect(await fs.readFile(path.join(savedWork, 'main.aux'), 'utf8')).toBe('saved');
    expect(await fs.readFile(source, 'utf8')).toBe('saved');

    await fs.writeFile(source, 'draft');
    expect((await saved()).outputPdf).toBe(savedPdf);
    expect(await fs.readFile(savedPdf, 'utf8')).toBe('PDF draft');
  });

  it('reports failed draft diagnostics against the original file and preserves the last good preview', async () => {
    const pdf = (await draft('valid')).outputPdf!;
    const map = await readMap(pdf);
    const failure = await draft('broken');
    expect(failure.success).toBe(false);
    expect(failure.outputPdf).toBeUndefined();
    expect(failure.logs).toContainEqual(expect.objectContaining({ file: source, line: 3, severity: 'error' }));
    expect(await fs.readFile(pdf, 'utf8')).toBe('PDF valid');
    expect(await readMap(pdf)).toBe(map);
    await expect(fs.stat(savedPdf)).rejects.toMatchObject({ code: 'ENOENT' });
    expect((await draft('fixed')).logs).toEqual([]);
  });

  it('discards incomplete intermediates and stale diagnostics on recovery after a failed save', async () => {
    await saved();
    const map = await readMap(savedPdf);
    await fs.writeFile(source, 'broken');
    const failed = await saved();
    expect(failed.success).toBe(false);
    expect(failed.outputPdf).toBeUndefined();
    expect(await fs.readFile(savedPdf, 'utf8')).toBe('PDF saved');
    expect(await readMap(savedPdf)).toBe(map);
    await fs.writeFile(source, 'fixed');
    expect(await saved()).toMatchObject({ success: true, logs: [], outputPdf: savedPdf });
    expect(await fs.readFile(savedPdf, 'utf8')).toBe('PDF fixed');
    expect(await readMap(savedPdf)).toContain('fixed');
  });

  it('removes an old map when a successful build disables SyncTeX', async () => {
    await saved();
    expect(await readMap(savedPdf)).toContain(source);
    options.synctex = false;
    expect((await saved()).success).toBe(true);
    await expect(fs.stat(mapFor(savedPdf))).rejects.toMatchObject({ code: 'ENOENT' });
  });
});

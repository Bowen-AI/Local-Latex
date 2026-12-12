import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { gunzipSync, gzipSync } from 'zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { remapSyncTex, withDrafts } from '../../core/draft';

describe('draft isolation', () => {
  let root: string;
  let main: string;
  let chapter: string;

  beforeEach(async () => {
    root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'latex workspace-')));
    main = path.join(root, 'paper', 'main.tex');
    chapter = path.join(root, 'sections', 'chapter.tex');
    await fs.mkdir(path.dirname(main));
    await fs.mkdir(path.dirname(chapter));
    await fs.writeFile(main, '\\input{../sections/chapter}');
    await fs.writeFile(chapter, 'saved content');
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it('uses the original workspace when everything is saved', async () => {
    const result = await withDrafts(root, main, new Map(), async (dir) => dir);
    expect(result).toBe(root);
  });

  it('keeps relative inputs working across folders, leaves originals intact and removes the mirror', async () => {
    const drafts = new Map([[chapter, 'unsaved content']]);
    const mirror = await withDrafts(root, main, drafts, async (dir) => {
      const cwd = await fs.realpath(path.join(dir, 'paper'));
      expect(await fs.readFile(path.join(cwd, 'main.tex'), 'utf8')).toBe('\\input{../sections/chapter}');
      expect(await fs.readFile(path.join(cwd, '../sections/chapter.tex'), 'utf8')).toBe('unsaved content');
      expect(await fs.readFile(chapter, 'utf8')).toBe('saved content');
      return dir;
    });
    await expect(fs.stat(mirror)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await fs.readFile(chapter, 'utf8')).toBe('saved content');
  });

  it('cleans up temporary drafts even when compilation throws', async () => {
    let mirror = '';
    const drafts = new Map([[main, 'unsaved main'], [chapter, 'unsaved chapter']]);
    await expect(withDrafts(root, main, drafts, async (dir) => {
      mirror = dir;
      expect(await fs.readFile(path.join(dir, 'paper/main.tex'), 'utf8')).toBe('unsaved main');
      throw new Error('interrupted');
    })).rejects.toThrow('interrupted');
    expect(mirror).not.toBe('');
    await expect(fs.stat(mirror)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await fs.readFile(main, 'utf8')).toBe('\\input{../sections/chapter}');
  });

  it('rejects an out-of-workspace draft before running the compiler', async () => {
    const outside = path.resolve(root, '../unrelated.tex');
    const compile = vi.fn();
    await expect(withDrafts(root, main, new Map([[outside, 'invalid']]), compile)).rejects.toThrow(/workspace/);
    expect(compile).not.toHaveBeenCalled();
  });
});

it('remaps compressed SyncTeX paths without changing relative files or similarly named directories', async () => {
  const from = path.resolve('temporary mirror');
  const to = path.resolve('saved project');
  const records = (base: string) => [
    'SyncTeX Version:1',
    'Input:1:' + path.join(base, 'main.tex'),
    'Input:2:' + path.join(base, 'sections', 'chapter.tex'),
    'Input:3:./local.tex',
    'Input:4:' + path.join(from + '-other', 'main.tex'),
  ].join('\n');
  const data = gzipSync(records(from));
  expect(gunzipSync(await remapSyncTex(data, from, to)).toString()).toBe(records(to));
  expect(await remapSyncTex(data, from, from)).toEqual(data);
});

it.runIf(process.platform === 'win32')('remaps Windows draft paths with mixed separators and drive case', async () => {
  const data = gzipSync('Input:1:C:/Users/Test/draft/main.tex\r\n');
  const map = await remapSyncTex(data, 'c:\\Users\\Test\\draft', 'd:\\paper');
  expect(gunzipSync(map).toString()).toBe('Input:1:d:\\paper\\main.tex\r\n');
});

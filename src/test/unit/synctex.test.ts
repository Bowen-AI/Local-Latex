import { describe, expect, it } from 'vitest';
import { findPdfTarget, findSyncTexTarget, parseSyncTex, readSyncTexDocument } from '../../preview/synctex';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { gzipSync } from 'zlib';

const SYNC_TEX = `SyncTeX Version:1
Input:1:/workspace/main.tex
Input:2:/workspace/sections/findings.tex
Output:pdf
Content:
{1
(1,10:6553600,13107200:655360,655360,0
(2,4:6553600,19660800:655360,655360,0
}1
`;

describe('synctex', () => {
  it('loads compressed and uncompressed maps next to the PDF', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'latex-sync-'));
    try {
      const pdf = path.join(dir, 'my paper.PDF');
      const sidecar = path.join(dir, 'my paper.synctex');
      expect(await readSyncTexDocument(pdf)).toBeUndefined();
      await fs.writeFile(sidecar, SYNC_TEX);
      expect((await readSyncTexDocument(pdf))?.records).toHaveLength(2);
      await fs.writeFile(sidecar + '.gz', gzipSync(SYNC_TEX.replace('{1', '{4')));
      expect((await readSyncTexDocument(pdf))?.records[0].page).toBe(4);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('parses input files and source records', () => {
    const doc = parseSyncTex(SYNC_TEX);

    expect(doc.inputs.get(1)).toBe('/workspace/main.tex');
    expect(doc.records).toHaveLength(2);
    expect(doc.records[1]).toMatchObject({
      file: '/workspace/sections/findings.tex',
      line: 4,
      page: 1,
    });
  });

  it('finds the nearest source line for a PDF click', () => {
    const doc = parseSyncTex(SYNC_TEX);
    const target = findSyncTexTarget(doc, {
      page: 1,
      pdfX: 100,
      pdfY: 592,
      pageHeight: 792,
    }, '/workspace');

    expect(target).toEqual({
      file: path.resolve('/workspace/main.tex'),
      line: 10,
    });
  });

  it.runIf(process.platform === 'win32')('matches a Windows drive letter irrespective of case', () => {
    const doc = parseSyncTex(SYNC_TEX.replaceAll('/workspace/', 'C:/workspace/'));
    expect(findPdfTarget(doc, 'c:\\workspace\\main.tex', 10, 'c:\\workspace')?.page).toBe(1);
  });

  it('returns undefined when the click is too far from text', () => {
    const doc = parseSyncTex(SYNC_TEX);
    const target = findSyncTexTarget(doc, {
      page: 1,
      pdfX: 100,
      pdfY: 100,
      pageHeight: 792,
    }, '/workspace');

    expect(target).toBeUndefined();
  });

  it('round-trips a word inside a paragraph whose enclosing box points at an empty line', () => {
    // Excerpt of the format emitted by pdfTeX. The first word's source is line
    // 7, not the enclosing paragraph's line 13. Page coordinates are PDF bp.
    const doc = parseSyncTex(`Input:1:./sections/intro.tex
Input:2:./appendix/intro.tex
Magnification:1000
Unit:1
Content:
{23
(1,13:3220640,39702624:16515072,446948,141880
x1,7:5878120,39702624
x1,8:6724392,39702624
)
}23`);
    const root = path.resolve('workspace', 'paper');
    const file = path.join(root, 'sections', 'intro.tex');
    const target = findPdfTarget(doc, file, 7, root)!;
    expect(target.page).toBe(23);
    expect(target.x).toBeCloseTo(69.16, 2);
    expect(target.y).toBeCloseTo(601.05, 2);
    expect(findSyncTexTarget(doc, {
      page: 23, pdfX: target.x, pdfY: 792 - target.y, pageHeight: 792,
    }, root)).toEqual({ file, line: 7 });
    expect(findPdfTarget(doc, path.join(root, 'appendix', 'intro.tex'), 7, root)).toBeUndefined();
    expect(findPdfTarget(doc, path.join(root, 'main.tex'), 21, root, '\\input{sections/intro}')).toEqual(target);
  });

  it('uses Tectonic kern records and locates nearby lines without crossing files', () => {
    const root = path.resolve('workspace');
    const file = path.join(root, 'main.tex');
    const doc = parseSyncTex(`Input:1:${file}
Input:2:
Content:
{2
(1,26:3220931,3881125:16515072,462029,127139
k1,25:5380451,3881125:375630
k1,25:8329025,3881125:375631
)
}2`);
    const target = findPdfTarget(doc, file, 24, root)!;
    expect(target.page).toBe(2);
    expect(findSyncTexTarget(doc, {
      page: 2, pdfX: target.x, pdfY: 792 - target.y, pageHeight: 792,
    }, root)).toEqual({ file, line: 25 });
    expect(findPdfTarget(doc, path.join(root, 'other.tex'), 25, root)).toBeUndefined();
  });
});

import { describe, it, expect } from 'vitest';
import { resolveMainFile, FileSystemOps } from '../../core/mainFileResolver';
import { nodeFileSystemOps } from '../../core/nodeFileSystem';
import { TEX_FILE_REGEX } from '../../core/texFiles';
import * as path from 'path';

function makeFs(
  existingFiles: string[],
  fileContents: Record<string, string> = {},
  dirFiles: Record<string, string[]> = {},
  realpaths?: Record<string, string | undefined>
): FileSystemOps {
  return {
    exists: async (p) => existingFiles.includes(p),
    readFile: async (p) => {
      if (fileContents[p] !== undefined) return fileContents[p];
      throw new Error(`File not found: ${p}`);
    },
    findFiles: async (root, pattern) => {
      const files = dirFiles[root] ?? [];
      return files.filter((f) => pattern.test(f));
    },
    realpath: realpaths
      ? async (p) => realpaths[p]
      : undefined,
  };
}

const ROOT = '/workspace';

describe('mainFileResolver', () => {
  it('returns setting mainFile if it exists', async () => {
    const mainFile = path.join(ROOT, 'thesis.tex');
    const fs = makeFs([mainFile]);
    const result = await resolveMainFile({
      workspaceRoot: ROOT,
      settingMainFile: 'thesis.tex',
      fs,
    });
    expect(result).toBe(mainFile);
  });

  it('ignores configured main files outside the workspace', async () => {
    const outsideFile = path.join(ROOT, '..', 'outside.tex');
    const fallback = path.join(ROOT, 'main.tex');
    const fs = makeFs([outsideFile, fallback]);

    const result = await resolveMainFile({
      workspaceRoot: ROOT,
      settingMainFile: outsideFile,
      fs,
    });

    expect(result).toBe(fallback);
  });

  it('ignores configured main files that resolve outside the workspace through symlinks', async () => {
    const linkedFile = path.join(ROOT, 'linked.tex');
    const outsideFile = path.join('/outside', 'linked.tex');
    const fallback = path.join(ROOT, 'main.tex');
    const fs = makeFs(
      [linkedFile, fallback],
      {},
      {},
      {
        [ROOT]: ROOT,
        [linkedFile]: outsideFile,
        [fallback]: fallback,
      }
    );

    const result = await resolveMainFile({
      workspaceRoot: ROOT,
      settingMainFile: 'linked.tex',
      fs,
    });

    expect(result).toBe(fallback);
  });

  it('ignores configured main files that are not TeX documents', async () => {
    const readme = path.join(ROOT, 'README.md');
    const fallback = path.join(ROOT, 'main.tex');
    const fs = makeFs([readme, fallback]);

    const result = await resolveMainFile({
      workspaceRoot: ROOT,
      settingMainFile: 'README.md',
      fs,
    });

    expect(result).toBe(fallback);
  });

  it('returns configured mixed-case TeX files', async () => {
    const mainFile = path.join(ROOT, 'Paper.TeX');
    const fs = makeFs([mainFile]);

    const result = await resolveMainFile({
      workspaceRoot: ROOT,
      settingMainFile: 'Paper.TeX',
      fs,
    });

    expect(result).toBe(mainFile);
  });

  it('returns main.tex if it exists and no setting', async () => {
    const mainFile = path.join(ROOT, 'main.tex');
    const fs = makeFs([mainFile]);
    const result = await resolveMainFile({ workspaceRoot: ROOT, fs });
    expect(result).toBe(mainFile);
  });

  it('returns undefined if nothing found', async () => {
    const fs = makeFs([]);
    const result = await resolveMainFile({ workspaceRoot: ROOT, fs });
    expect(result).toBeUndefined();
  });

  it('resolves TEX root directive from open editor file', async () => {
    const editorFile = path.join(ROOT, 'chapter1.tex');
    const rootFile = path.join(ROOT, 'main.tex');
    const fs = makeFs(
      [editorFile, rootFile],
      { [editorFile]: '% !TEX root = main.tex\n\\section{Ch1}' }
    );
    const result = await resolveMainFile({
      workspaceRoot: ROOT,
      openEditorFile: editorFile,
      fs,
    });
    expect(result).toBe(rootFile);
  });

  it('resolves quoted TEX root directive with trailing comments', async () => {
    const editorFile = path.join(ROOT, 'sections', 'chapter1.tex');
    const rootFile = path.join(ROOT, 'main.tex');
    const fs = makeFs(
      [editorFile, rootFile],
      { [editorFile]: '% !TEX root = "../main.tex" % editor metadata\n\\section{Ch1}' }
    );

    const result = await resolveMainFile({
      workspaceRoot: ROOT,
      openEditorFile: editorFile,
      fs,
    });

    expect(result).toBe(rootFile);
  });

  it('ignores TEX root directives that resolve outside the workspace through symlinks', async () => {
    const editorFile = path.join(ROOT, 'sections', 'chapter1.tex');
    const linkedRoot = path.join(ROOT, 'linked-main.tex');
    const outsideFile = path.join('/outside', 'main.tex');
    const fs = makeFs(
      [editorFile, linkedRoot],
      { [editorFile]: '% !TEX root = ../linked-main.tex\n\\section{Ch1}' },
      {},
      {
        [ROOT]: ROOT,
        [editorFile]: editorFile,
        [linkedRoot]: outsideFile,
      }
    );

    const result = await resolveMainFile({
      workspaceRoot: ROOT,
      openEditorFile: editorFile,
      fs,
    });

    expect(result).toBe(editorFile);
  });

  it('does not follow TEX root directives outside the workspace', async () => {
    const editorFile = path.join(ROOT, 'sections', 'chapter1.tex');
    const outsideFile = path.join(ROOT, '..', 'outside.tex');
    const fs = makeFs(
      [editorFile, outsideFile],
      { [editorFile]: '% !TEX root = ../../outside.tex\n\\section{Ch1}' }
    );

    const result = await resolveMainFile({
      workspaceRoot: ROOT,
      openEditorFile: editorFile,
      fs,
    });

    expect(result).toBe(editorFile);
  });

  it('ignores active editors that resolve outside the workspace through symlinks', async () => {
    const linkedEditor = path.join(ROOT, 'chapter.tex');
    const outsideFile = path.join('/outside', 'chapter.tex');
    const fallback = path.join(ROOT, 'main.tex');
    const fs = makeFs(
      [linkedEditor, fallback],
      { [linkedEditor]: '\\section{Standalone}' },
      {},
      {
        [ROOT]: ROOT,
        [linkedEditor]: outsideFile,
        [fallback]: fallback,
      }
    );

    const result = await resolveMainFile({
      workspaceRoot: ROOT,
      openEditorFile: linkedEditor,
      fs,
    });

    expect(result).toBe(fallback);
  });

  it('returns single .tex file if only one in root', async () => {
    const singleFile = path.join(ROOT, 'document.tex');
    const fs = makeFs(
      [singleFile],
      {},
      { [ROOT]: [singleFile] }
    );
    const result = await resolveMainFile({ workspaceRoot: ROOT, fs });
    expect(result).toBe(singleFile);
  });

  it('returns nested main.tex if workspace root has no main.tex', async () => {
    const nestedMain = path.join(ROOT, 'paper', 'main.tex');
    const fs = makeFs(
      [nestedMain],
      {},
      { [ROOT]: [nestedMain] }
    );

    const result = await resolveMainFile({ workspaceRoot: ROOT, fs });
    expect(result).toBe(nestedMain);
  });

  it('ignores discovered main files that resolve outside the workspace through symlinks', async () => {
    const linkedMain = path.join(ROOT, 'paper', 'main.tex');
    const outsideFile = path.join('/outside', 'main.tex');
    const fs = makeFs(
      [linkedMain],
      {},
      { [ROOT]: [linkedMain] },
      {
        [ROOT]: ROOT,
        [linkedMain]: outsideFile,
      }
    );

    const result = await resolveMainFile({ workspaceRoot: ROOT, fs });

    expect(result).toBeUndefined();
  });

  it('returns current editor .tex file when there is no main file', async () => {
    const editorFile = path.join(ROOT, 'chapter.tex');
    const fs = makeFs(
      [editorFile],
      { [editorFile]: '\\section{Standalone}' },
      { [ROOT]: [editorFile, path.join(ROOT, 'notes.tex')] }
    );

    const result = await resolveMainFile({
      workspaceRoot: ROOT,
      openEditorFile: editorFile,
      fs,
    });

    expect(result).toBe(editorFile);
  });

  it('returns current editor mixed-case TeX file when there is no main file', async () => {
    const editorFile = path.join(ROOT, 'Appendix.TEX');
    const fs = makeFs(
      [editorFile],
      { [editorFile]: '\\section{Standalone}' },
      { [ROOT]: [editorFile, path.join(ROOT, 'notes.tex')] }
    );

    const result = await resolveMainFile({
      workspaceRoot: ROOT,
      openEditorFile: editorFile,
      fs,
    });

    expect(result).toBe(editorFile);
  });
});

describe('multi-file project discovery', () => {
  const rc = path.join(ROOT, '.latexmkrc');
  const revision = path.join(ROOT, 'revision.tex');
  const preamble = path.join(ROOT, 'preamble.tex');
  const chapter = path.join(ROOT, 'sections', 'results', 'main.tex');
  const other = path.join(ROOT, 'other.tex');
  const document = '\\input{preamble.tex}\n\\begin{document}\n\\input{sections/results/main}\n\\end{document}';
  const files = {
    [rc]: "# Revision packet\n@default_files = ('revision.tex');\n$pdf_mode = 1;",
    [revision]: document,
    [other]: document,
    [preamble]: '\\documentclass{article}',
    [chapter]: '\\section{Results}',
  };

  it('uses the literal latexmk default before guessing from filenames or scanning the tree', async () => {
    const fs = makeFs(Object.keys(files), files);
    fs.findFiles = async () => { throw new Error('unnecessary scan'); };
    for (const openEditorFile of [undefined, revision, preamble, chapter]) {
      expect(await resolveMainFile({ workspaceRoot: ROOT, openEditorFile, fs })).toBe(revision);
    }
  });

  it('respects explicit settings and root comments before latexmk defaults', async () => {
    const fs = makeFs(Object.keys(files), { ...files, [chapter]: ' % !TeX root = ../../other.tex' });
    const options = { workspaceRoot: ROOT, openEditorFile: chapter, fs };
    expect(await resolveMainFile(options)).toBe(other);
    expect(await resolveMainFile({ ...options, settingMainFile: 'preamble.tex' })).toBe(preamble);
  });

  it('distinguishes a split preamble and included main.tex from the actual document', async () => {
    const content = { ...files, [chapter]: '% \\begin{document}\n\\section{Results}' };
    const sources = [chapter, preamble, revision];
    const fs = makeFs(sources, content, { [ROOT]: sources });
    for (const openEditorFile of [undefined, revision, preamble, chapter]) {
      expect(await resolveMainFile({ workspaceRoot: ROOT, openEditorFile, fs })).toBe(revision);
    }
  });

  it('honors a nested project literal default relative to its directory', async () => {
    const localRc = path.join(ROOT, 'sections', 'latexmkrc');
    const localDoc = path.join(ROOT, 'sections', 'local paper.TeX');
    const fs = makeFs([...Object.keys(files), localRc, localDoc], {
      ...files,
      [localRc]: '@default_files = ("local paper.TeX"); # a nested project',
    });
    expect(await resolveMainFile({ workspaceRoot: ROOT, openEditorFile: chapter, fs })).toBe(localDoc);
  });

  it('limits fallback searches to the edited project when other projects share the folder', async () => {
    const root = path.resolve(__dirname, '../fixtures');
    const entry = path.join(root, 'multi-file', 'chapter1.tex');
    const files = await nodeFileSystemOps.findFiles(root, TEX_FILE_REGEX, { ancestorsOf: entry });
    expect(files.sort()).toEqual([entry, path.join(root, 'multi-file', 'main.tex')]);
  });

  it('does not choose an arbitrary root when multiple documents are equally plausible', async () => {
    const sources = [chapter, preamble, other, revision];
    const fs = makeFs(sources, files, { [ROOT]: sources });
    expect(await resolveMainFile({ workspaceRoot: ROOT, openEditorFile: chapter, fs })).toBeUndefined();
    expect(await resolveMainFile({ workspaceRoot: ROOT, openEditorFile: other, fs })).toBe(other);
  });

  it.each([
    "@default_files = ('../outside.tex');",
    "@default_files = ('other.tex', 'revision.tex');",
    '@default_files = ("$file.tex");',
    "@default_files = ('other.tex'); do_something();",
    "# @default_files = ('other.tex');",
  ])('ignores unsafe or ambiguous declarations %s', async (declaration) => {
    const fs = makeFs([...Object.keys(files), '/outside.tex', path.join(ROOT, '$file.tex')], {
      ...files, [rc]: declaration,
    });
    expect(await resolveMainFile({ workspaceRoot: ROOT, openEditorFile: revision, fs })).toBe(revision);
  });

  it('does not follow a symlinked default file or read a symlinked rc outside the workspace', async () => {
    for (const link of [rc, revision]) {
      const fs = makeFs([rc, revision, other], files, {}, {
        [ROOT]: ROOT, [other]: other, [rc]: rc, [revision]: revision, [link]: '/outside.tex',
      });
      const read = fs.readFile;
      const reads: string[] = [];
      fs.readFile = async (file) => { reads.push(file); return read(file); };
      expect(await resolveMainFile({ workspaceRoot: ROOT, openEditorFile: other, fs })).toBe(other);
      expect(reads).not.toContain(link);
    }
  });
});

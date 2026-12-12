import * as path from 'path';
import { isPathInside } from './workspaceSafety';
import { isTexFile, TEX_FILE_REGEX } from './texFiles';

export interface FileSystemOps {
  exists(filePath: string): Promise<boolean>;
  readFile(filePath: string): Promise<string>;
  findFiles(root: string, pattern: RegExp, options?: { ancestorsOf: string }): Promise<string[]>;
  realpath?(filePath: string): Promise<string | undefined>;
}

export interface ResolveOptions {
  workspaceRoot: string;
  settingMainFile?: string;
  openEditorFile?: string;
  fs: FileSystemOps;
}

const TEX_ROOT_REGEX = /^[ \t]*%[ \t]*![ \t]*TEX[ \t]+root[ \t]*=[ \t]*(.+)$/im;
// Accept only a literal, single-file assignment. A latexmkrc is Perl and must never be evaluated.
const LATEXMK_DEFAULT = /^[ \t]*@default_files\s*=\s*\(\s*(['"])([^'"$@\\\r\n]+\.tex)\1\s*\)\s*;[ \t]*(?:#.*)?$/im;

async function realpathIfAvailable(
  fs: FileSystemOps,
  filePath: string
): Promise<string | undefined> {
  try {
    return await fs.realpath?.(filePath);
  } catch {
    return undefined;
  }
}

async function existingWorkspaceFile(
  workspaceRoot: string,
  filePath: string,
  fs: FileSystemOps
): Promise<string | undefined> {
  const resolved = path.resolve(workspaceRoot, filePath);
  if (!isPathInside(workspaceRoot, resolved) || !(await fs.exists(resolved))) {
    return undefined;
  }

  if (!fs.realpath) {
    return resolved;
  }

  const realCandidate = await realpathIfAvailable(fs, resolved);
  if (!realCandidate) {
    return undefined;
  }

  const realWorkspace = await realpathIfAvailable(fs, workspaceRoot);
  const comparisonRoot = realWorkspace ?? path.resolve(workspaceRoot);
  return isPathInside(comparisonRoot, realCandidate) ? resolved : undefined;
}

async function readText(fs: FileSystemOps, file: string): Promise<string> {
  try {
    return await fs.readFile(file);
  } catch {
    return '';
  }
}

function startsDocument(text: string): boolean {
  // A preamble may contain \documentclass while the actual document inputs it.
  return /\\begin\s*\{\s*document\s*\}/.test(text.replace(/(?<!\\)%[^\r\n]*/g, ''));
}

export async function resolveMainFile(options: ResolveOptions): Promise<string | undefined> {
  const { workspaceRoot, settingMainFile, openEditorFile, fs } = options;
  const texPath = async (file?: string): Promise<string | undefined> =>
    file && isTexFile(file) ? existingWorkspaceFile(workspaceRoot, file, fs) : undefined;

  const configured = await texPath(settingMainFile);
  if (configured) return configured;

  const source = openEditorFile && await existingWorkspaceFile(workspaceRoot, openEditorFile, fs);
  const editor = source && isTexFile(source) ? source : undefined;
  const editorText = editor ? await readText(fs, editor) : '';
  const directive = TEX_ROOT_REGEX.exec(editorText)?.[1];
  if (editor && directive) {
    const value = directive.replace(/\s+%.*$/, '').trim().replace(/^["']|["']$/g, '');
    const target = await texPath(path.resolve(path.dirname(editor), value));
    if (target) return target;
  }

  const root = path.resolve(workspaceRoot);
  const ancestors: string[] = [];
  for (let dir = source ? path.dirname(source) : root; isPathInside(root, dir); dir = path.dirname(dir)) {
    ancestors.push(dir);
    for (const name of ['.latexmkrc', 'latexmkrc']) {
      const rc = await existingWorkspaceFile(root, path.join(dir, name), fs);
      if (!rc) continue;
      const literal = LATEXMK_DEFAULT.exec(await readText(fs, rc))?.[2];
      const target = literal && await texPath(path.resolve(dir, literal));
      if (target) return target;
    }
    if (!path.relative(root, dir)) break;
  }

  if (editor && startsDocument(editorText)) return editor;

  // Keep the common case cheap on every save. A chapter named main.tex is not a root.
  let fallbackMain: string | undefined;
  for (const dir of ancestors) {
    const main = await texPath(path.join(dir, 'main.tex'));
    if (!main) continue;
    if (startsDocument(await readText(fs, main))) return main;
    fallbackMain = main;
  }

  // Prefer a unique document in the closest enclosing folder. Only look in
  // unrelated subfolders if there is no active source to guide the search.
  const files = await fs.findFiles(root, TEX_FILE_REGEX, source ? { ancestorsOf: source } : undefined);
  const folders = new Map(ancestors.map((dir) => [dir, [] as string[]]));
  const nested: string[] = [];
  for (const file of files) {
    (folders.get(path.dirname(file)) ?? nested).push(file);
  }
  const groups = [...folders.values()];
  if (!source) groups.push(nested);
  for (const group of groups) {
    const documents: string[] = [];
    for (const file of group) {
      const candidate = await texPath(file);
      if (candidate && startsDocument(await readText(fs, candidate))) documents.push(candidate);
    }
    if (documents.length === 1) return documents[0];
    if (documents.length > 1) {
      const mains = documents.filter((file) => path.basename(file).toLowerCase() === 'main.tex');
      return mains.length === 1 ? mains[0] : undefined;
    }
  }

  // Preserve builds of partial, plain TeX, and single-file documents.
  return fallbackMain ?? editor ?? (files.length === 1 ? texPath(files[0]) : undefined);
}

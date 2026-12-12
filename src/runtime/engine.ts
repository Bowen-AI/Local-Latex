import { CompileOptions, CompileResult } from '../core/compiler';
import { buildProject } from '../core/buildProject';
import { Drafts } from '../core/draft';
import { RuntimeManager } from './runtimeManager';
import { bundledArchive, unpackTexLive } from './texLive';

export type Engine = 'auto' | 'pdflatex' | 'tectonic';

interface EngineOptions {
  storagePath: string;
  extensionPath: string;
  engine: Engine;
  mainText: string;
  drafts: Drafts;
  onStatus: (message: string) => void;
}

const installs = new Map<string, Promise<void>>();

export async function buildWithEngine(
  options: Omit<CompileOptions, 'binaryPath' | 'engine'>,
  { storagePath, extensionPath, engine, mainText, drafts, onStatus }: EngineOptions
): Promise<CompileResult> {
  const archive = bundledArchive(extensionPath);
  const needsXeTeX = /^\s*%\s*!\s*tex\s+program\s*=\s*xe(?:la)?tex\b/im.test(mainText)
    || /^[^%\n]*\\usepackage(?:\[.*?\])?\{(?:fontspec|unicode-math)\}/m.test(mainText);
  if (engine === 'pdflatex' && !archive) {
    throw new Error('This build does not include pdfLaTeX. Choose Auto or Tectonic in the extension settings.');
  }

  if (archive && (engine === 'pdflatex' || (engine === 'auto' && !needsXeTeX))) {
    onStatus('Preparing bundled TeX…');
    const binaryPath = await unpackTexLive(archive, storagePath);
    onStatus('Compiling with pdfLaTeX…');
    const result = await buildProject({ ...options, engine: 'pdflatex', binaryPath }, drafts);
    const missingPackage = /LaTeX Error: File .[^'\n]+\.(?:sty|cls|def|fd|clo|ldf)' not found|requires either XeTeX or LuaTeX/i;
    if (result.success || options.signal?.aborted || result.timedOut || options.offlineOnly || engine !== 'auto'
      || !missingPackage.test(result.stdout + result.stderr)) return result;
    options.onOutput?.('Package unavailable in bundled TeX. Trying Tectonic.');
  }

  const manager = new RuntimeManager({ storagePath });
  if (!(await manager.isReady())) {
    if (options.offlineOnly) throw new Error('Tectonic is unavailable in offline mode. Use bundled TeX or turn off Offline only.');
    let install = installs.get(storagePath);
    if (!install) {
      install = manager.ensureRuntime(onStatus).finally(() => installs.delete(storagePath));
      installs.set(storagePath, install);
    }
    await install;
  }
  onStatus('Compiling with Tectonic…');
  return buildProject({ ...options, engine: 'tectonic', binaryPath: manager.binaryPath }, drafts);
}

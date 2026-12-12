import * as fs from 'fs';
import * as path from 'path';
import { texLiveEnvironment } from '../runtime/texLive';
import { runProcess } from './processRunner';
import { parseLog, LogEntry } from './logParser';

export interface CompileOptions {
  binaryPath: string;
  engine?: 'pdflatex' | 'tectonic';
  forceRebuild?: boolean;
  mainFile: string;
  outputDirectory: string;
  workspaceRoot: string;
  timeoutMs: number;
  offlineOnly: boolean;
  synctex: boolean;
  tectonicPrint?: boolean;
  tectonicKeepLogs?: boolean;
  signal?: AbortSignal;
  onOutput?: (data: string) => void;
}

export interface CompileResult {
  success: boolean;
  logs: LogEntry[];
  stdout: string;
  stderr: string;
  durationMs: number;
  /** Absolute path to PDF if it was actually written (regardless of exit code). */
  outputPdf?: string;
  /** Expected PDF path even if not produced (for UI to show "should have built here"). */
  expectedPdfPath: string;
  /** True when the compiler exited 0 but no PDF appeared on disk. */
  pdfMissing: boolean;
  timedOut: boolean;
}

export function resolveOutputDirectory(workspaceRoot: string, outputDirectory: string): string {
  return path.isAbsolute(outputDirectory)
    ? outputDirectory
    : path.resolve(workspaceRoot, outputDirectory);
}

function getTexOutputBaseName(mainFile: string): string {
  return path.basename(mainFile).replace(/\.tex$/i, '');
}

export function getOutputPdfPath(
  workspaceRoot: string,
  outputDirectory: string,
  mainFile: string
): string {
  return path.join(resolveOutputDirectory(workspaceRoot, outputDirectory), `${getTexOutputBaseName(mainFile)}.pdf`);
}

export function buildCompileArgs(
  options: Pick<
    CompileOptions,
    'outputDirectory' | 'offlineOnly' | 'mainFile' | 'synctex' | 'tectonicPrint' | 'tectonicKeepLogs'
  >
): string[] {
  const args = ['--outdir', options.outputDirectory];
  if (options.synctex) {
    args.push('--synctex');
  }
  if (options.offlineOnly) {
    args.push('--only-cached');
  }
  if (options.tectonicPrint) {
    args.push('--print');
  }
  if (options.tectonicKeepLogs) {
    args.push('--keep-logs');
  }
  args.push(options.mainFile);
  return args;
}

function pdfExistsWithContent(pdfPath: string): boolean {
  try {
    const stat = fs.statSync(pdfPath);
    return stat.isFile() && stat.size > 0;
  } catch {
    return false;
  }
}

function buildSyntheticErrorEntry(message: string, defaultFile: string): LogEntry {
  return {
    file: defaultFile,
    line: 0,
    column: 0,
    severity: 'error',
    message,
  };
}

export function latexmkArgs(options: Pick<CompileOptions, 'synctex' | 'mainFile' | 'forceRebuild'>, outDir: string): string[] {
  return [
    '-norc', '-pdf', '-no-shell-escape', '-interaction=nonstopmode', '-halt-on-error', '-file-line-error',
    options.synctex ? '-synctex=1' : '-synctex=0',
    ...(options.forceRebuild ? ['-g'] : []),
    '-outdir=' + outDir, './' + path.basename(options.mainFile),
  ];
}

export async function compile(options: CompileOptions): Promise<CompileResult> {
  const {
    binaryPath,
    mainFile,
    outputDirectory,
    workspaceRoot,
    timeoutMs,
    signal,
    onOutput,
  } = options;

  const latexmk = options.engine === 'pdflatex';
  const outDir = resolveOutputDirectory(workspaceRoot, outputDirectory);
  const args = latexmk ? latexmkArgs(options, path.relative(path.dirname(mainFile), outDir) || '.') : buildCompileArgs({
    ...options,
    outputDirectory: outDir,
  });

  const start = Date.now();

  const result = await runProcess({
    command: binaryPath,
    args,
    cwd: path.dirname(mainFile),
    env: latexmk ? texLiveEnvironment(binaryPath) : undefined,
    killProcessGroup: latexmk,
    timeoutMs,
    signal,
    onStdout: onOutput,
    onStderr: onOutput,
  });

  const durationMs = Date.now() - start;
  let combined = result.stdout + '\n' + result.stderr;
  // Only the last TeX pass is authoritative. Earlier passes can have hundreds
  // of unresolved references that were fixed by BibTeX or a subsequent pass.
  if (latexmk) {
    const logPath = path.join(outDir, getTexOutputBaseName(mainFile) + '.log');
    if (fs.existsSync(logPath)) combined = await fs.promises.readFile(logPath, 'utf8');
  }
  const mainFileBasename = path.basename(mainFile);
  const logs = parseLog(combined, mainFileBasename);

  const expectedPdfPath = getOutputPdfPath(workspaceRoot, outputDirectory, mainFile);
  const pdfOnDisk = pdfExistsWithContent(expectedPdfPath);
  const exitOk = result.exitCode === 0 && !result.timedOut && !signal?.aborted;

  let success = exitOk && pdfOnDisk;
  let outputPdf: string | undefined;
  let pdfMissing = false;

  if (pdfOnDisk) {
    outputPdf = expectedPdfPath;
  }

  if (exitOk && !pdfOnDisk) {
    pdfMissing = true;
    success = false;
    if (!logs.some((entry) => entry.severity === 'error')) {
      logs.push(
        buildSyntheticErrorEntry(
          `The compiler reported success but no PDF was written to ${path.basename(expectedPdfPath)}. Check for an empty document or package error.`,
          mainFileBasename
        )
      );
    }
  }

  if (!exitOk && !logs.some((entry) => entry.severity === 'error') && !result.timedOut) {
    const fallback = (result.stderr.trim() || result.stdout.trim() || 'Compile failed without diagnostic output.')
      .split('\n')
      .pop()!
      .slice(0, 500);
    logs.push(buildSyntheticErrorEntry(fallback, mainFileBasename));
  }

  return {
    success,
    logs,
    stdout: result.stdout,
    stderr: result.stderr,
    durationMs,
    outputPdf,
    expectedPdfPath,
    pdfMissing,
    timedOut: result.timedOut,
  };
}

import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import { getSettings } from '../config/settings';
import { getWorkspaceRoot } from '../core/projectLocator';
import { resolveMainFile } from '../core/mainFileResolver';
import { isBuildInput } from '../core/texFiles';
import { getOutputPdfPath, resolveOutputDirectory } from '../core/compiler';
import { isPathInside, validateWorkspaceOutputDirectory } from '../core/workspaceSafety';
import { applyDiagnostics } from '../core/diagnostics';
import { log, show as showOutputChannel } from '../core/outputChannel';
import { getState, setState } from '../core/stateStore';
import { isPreviewVisible, openPdf, postCompileFailedToPreview } from '../preview/pdfPreview';
import { buildWithEngine } from '../runtime/engine';
import { nodeFileSystemOps } from '../core/nodeFileSystem';
import { captureCompileSnapshot } from '../sidebar/compileSidebarState';
import { summarizeTectonicProgress } from '../core/tectonicProgress';
import { detectEmptyBibliographyHint } from '../core/bibliographyHints';

export interface BuildRequest {
  resource?: vscode.Uri;
  reason: 'open' | 'edit' | 'save' | 'manual' | 'preview';
}

export async function compileCommand(
  storagePath: string,
  statusBar: vscode.StatusBarItem,
  extensionUri: vscode.Uri,
  request: BuildRequest,
  signal: AbortSignal
): Promise<void> {
  const root = getWorkspaceRoot(request.resource);
  if (!root || !vscode.workspace.isTrusted) return;
  const settings = getSettings(vscode.Uri.file(root));
  const { reason } = request;
  const automatic = reason !== 'manual' && reason !== 'preview';
  if ((reason === 'edit' || reason === 'open') && !settings.livePreview) return;
  if (reason === 'save' && !settings.autoCompileOnSave) return;
  const outDir = resolveOutputDirectory(root, settings.outputDirectory);
  const drafts = new Map<string, string>();
  for (const doc of vscode.workspace.textDocuments) {
    if (doc.isDirty && doc.uri.scheme === 'file' && isBuildInput(doc.fileName)
      && getWorkspaceRoot(doc.uri) === root && !isPathInside(outDir, doc.fileName)) {
      drafts.set(doc.fileName, doc.getText());
    }
  }
  const sourceFs = {
    ...nodeFileSystemOps,
    readFile: async (file: string): Promise<string> => drafts.get(file) ?? nodeFileSystemOps.readFile(file),
  };
  const mainFile = await resolveMainFile({
    workspaceRoot: root,
    settingMainFile: settings.mainFile || undefined,
    openEditorFile: request.resource?.fsPath,
    fs: sourceFs,
  });
  if (!mainFile) {
    const message = 'Choose the main document with LaTeX: Select Root File.';
    statusBar.text = '$(question) Select LaTeX root';
    statusBar.tooltip = message;
    statusBar.command = 'latexOneClick.selectRoot';
    if (!automatic) void vscode.window.showWarningMessage(message);
    return;
  }

  const previous = getState(root);
  if (reason === 'open' && previous.mainFile === mainFile && previous.status !== 'idle') {
    if (isPreviewVisible(root)) return;
    if (previous.outputFile && fs.existsSync(previous.outputFile) && previous.status === 'success') {
      await openPdf(previous.outputFile, root, true, extensionUri, { sourceDirectory: path.dirname(mainFile) });
      return;
    }
  }

  const abortController = new AbortController();
  const abort = (): void => abortController.abort();
  if (signal.aborted) return;
  signal.addEventListener('abort', abort, { once: true });
  const fileName = path.basename(mainFile);
  statusBar.command = 'latexOneClick.compile';
  statusBar.tooltip = 'Compile ' + fileName;
  statusBar.text = '$(sync~spin) Compiling ' + fileName;
  statusBar.show();
  setState(root, { status: 'building', mainFile });
  log('Building ' + mainFile + ' (' + reason + ')');

  try {
    const outputError = validateWorkspaceOutputDirectory(root, outDir);
    if (outputError) throw new Error(outputError);
    const existing = getOutputPdfPath(root, outDir, mainFile);
    if (reason === 'open' && settings.previewAutoOpen && fs.existsSync(existing)) {
      await openPdf(existing, root, settings.previewPreserveFocus, extensionUri, {
        sourceDirectory: path.dirname(mainFile),
      });
    }
    await vscode.window.withProgress(
      {
        location: automatic ? vscode.ProgressLocation.Window : vscode.ProgressLocation.Notification,
        title: 'LaTeX',
        cancellable: !automatic,
      },
      async (progress, token) => {
        token.onCancellationRequested(() => abortController.abort());
        let sawPackageDownload = false;
        let sawFetchFailure = false;

        const handleOutput = (data: string): void => {
          log(data);
          const update = summarizeTectonicProgress(data);
          if (!update) {
            return;
          }

          progress.report({ message: update.message });
          if (update.kind === 'download') {
            sawPackageDownload = true;
            statusBar.text = '$(cloud-download) Downloading TeX packages...';
            statusBar.show();
          } else if (update.kind === 'warning') {
            sawFetchFailure = true;
          }
        };

        const result = await buildWithEngine({
          mainFile,
          outputDirectory: settings.outputDirectory,
          workspaceRoot: root,
          timeoutMs: settings.compileTimeoutSec * 1000,
          offlineOnly: settings.offlineOnly,
          synctex: settings.syncTeX,
          tectonicPrint: settings.tectonicPrint,
          tectonicKeepLogs: settings.tectonicKeepLogs,
          signal: abortController.signal,
          onOutput: handleOutput,
        }, {
          storagePath, extensionPath: extensionUri.fsPath, drafts,
          engine: settings.engine,
          mainText: await sourceFs.readFile(mainFile),
          onStatus: (message) => {
            statusBar.text = '$(sync~spin) ' + message;
            progress.report({ message });
          },
        });
        if (abortController.signal.aborted) {
          statusBar.text = '$(circle-slash) Build cancelled';
          setState(root, { status: 'idle' });
          return;
        }

        if (!result.success) {
          const hint = await detectEmptyBibliographyHint({
            workspaceRoot: root,
            mainFile,
            output: result.stdout + result.stderr,
            fs: sourceFs,
          });
          if (hint && !result.logs.some((entry) => entry.message === hint.message)) {
            result.logs.unshift(hint);
            log(`Hint: ${hint.message}`);
          }
        }

        applyDiagnostics(result.logs, { workspaceRoot: root, mainFile });
        captureCompileSnapshot(root, { result, mainFile });

        if (result.timedOut) {
          statusBar.text = '$(error) Compile timed out';
          setState(root, { status: 'error', lastError: 'Timed out' });
          await postCompileFailedToPreview(root, {
            summary: `Compile timed out after ${settings.compileTimeoutSec}s`,
            errors: result.logs.filter((entry) => entry.severity === 'error').slice(0, 5),
          });
          if (!automatic) void notifyCompileFailure(
            `Compile timed out after ${settings.compileTimeoutSec}s. Try increasing latexOneClick.compileTimeoutSec.`
          );
          return;
        }

        if (result.success) {
          statusBar.text = `$(check) ${drafts.size ? 'Preview' : 'Compiled'} in ${(result.durationMs / 1000).toFixed(1)}s`;
          setState(root, { status: 'success', lastBuilt: new Date(), outputFile: result.outputPdf });
          log(`Compiled successfully in ${result.durationMs}ms`);
          if (sawPackageDownload) {
            log('Tectonic fetched TeX packages during this compile; subsequent cached compiles should be faster.');
          }

          if (result.outputPdf) {
            await openPdf(result.outputPdf, root, settings.previewPreserveFocus, extensionUri, {
              sourceDirectory: path.dirname(mainFile),
              invalidatePreviewNonce: Date.now(),
              ...(settings.previewAutoOpen || reason === 'preview' ? {} : { refreshExistingOnly: true }),
            });
          }
          return;
        }

        statusBar.text = '$(error) Compile failed';
        setState(root, { status: 'error', lastError: result.stderr });

        const errors = result.logs.filter((entry) => entry.severity === 'error');
        const primary = errors[0]?.message ?? (result.stderr.trim().split('\n').pop() || 'Unknown error');

        let baseMessage: string;
        if (result.pdfMissing) {
          baseMessage = `No PDF was produced. ${primary}`;
        } else if (sawFetchFailure) {
          baseMessage = `${primary} Tectonic was fetching missing TeX packages; check network access or enable Offline only for cached-only compiles.`;
        } else {
          baseMessage = primary;
        }

        await postCompileFailedToPreview(root, {
          summary: result.pdfMissing
            ? 'Compile finished but no PDF was produced'
            : 'Compile failed',
          errors: errors.slice(0, 5),
        });

        statusBar.tooltip = baseMessage;
        statusBar.command = 'latexOneClick.showCompileLog';
        if (!automatic) void notifyCompileFailure(baseMessage);
      }
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    statusBar.text = '$(error) Compile failed';
    setState(root, { status: 'error', lastError: message });
    log(`Compile failed: ${message}`);
    statusBar.tooltip = message;
    statusBar.command = 'latexOneClick.showCompileLog';
    await postCompileFailedToPreview(root, { summary: message, errors: [] });
    if (!automatic || reason === 'open') void notifyCompileFailure(message);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

async function notifyCompileFailure(message: string): Promise<void> {
  const trimmed = message.length > 240 ? `${message.slice(0, 237)}…` : message;
  const choice = await vscode.window.showErrorMessage(
    `LaTeX One-Click: ${trimmed}`,
    'Show Errors',
    'Show Log'
  );
  if (choice === 'Show Errors') {
    await vscode.commands.executeCommand('workbench.view.extension.latexOneClick');
    await vscode.commands.executeCommand('latexOneClickCompile.focus').then(undefined, () => undefined);
  } else if (choice === 'Show Log') {
    showOutputChannel();
  }
}

import * as vscode from 'vscode';
import { BuildRequest, compileCommand } from './commands/compile';
import { cleanCommand } from './commands/clean';
import { openPdfCommand } from './commands/openPdf';
import { selectRootCommand } from './commands/selectRoot';
import { doctorCommand } from './commands/doctor';
import { getSettings } from './config/settings';
import { getWorkspaceRoot } from './core/projectLocator';
import { BuildQueue } from './core/buildQueue';
import { disposeOutputChannel, log } from './core/outputChannel';
import { disposeDiagnostics } from './core/diagnostics';
import { updateCurrentPdfView } from './preview/previewState';
import { disposePdfPreviews, revealSourceInPdf } from './preview/pdfPreview';
import { isBuildInput, isTexFile } from './core/texFiles';
import { formatWorkspaceAccessWarning, getTrustedWorkspaceBlockReason } from './core/workspaceAccess';
import { onCompileSnapshotUpdated } from './sidebar/compileSidebarState';
import { CompileTreeProvider } from './sidebar/compileTreeProvider';
import {
  ProjectTreeProvider,
  sidebarEditOutputDirectoryCommand,
  sidebarToggleBoolCommand,
} from './sidebar/projectTreeProvider';
import { revealTexLocationCommand } from './sidebar/revealTexLocation';
import {
  copyCompileLogCommand,
  jumpToFirstErrorCommand,
  showCompileLogCommand,
} from './sidebar/compileCommands';

let statusBar: vscode.StatusBarItem | undefined;
let trustedWorkspaceFeaturesInitialized = false;
const queues = new Map<string, BuildQueue<BuildRequest>>();

function scheduleBuild(
  context: vscode.ExtensionContext,
  reason: BuildRequest['reason'],
  resource = vscode.window.activeTextEditor?.document.uri,
  delay = 0
): Promise<void> {
  if (!vscode.workspace.isTrusted) return Promise.resolve();
  if (resource && !getWorkspaceRoot(resource)) {
    if (reason !== 'manual' && reason !== 'preview') return Promise.resolve();
    resource = undefined;
  }
  const root = getWorkspaceRoot(resource);
  if (!root) return Promise.resolve();
  let queue = queues.get(root);
  if (!queue) {
    queue = new BuildQueue<BuildRequest>(
      (request, signal) => compileCommand(
        context.globalStorageUri.fsPath, ensureStatusBar(context), context.extensionUri, request, signal
      ),
      (error) => log('Build failed: ' + error)
    );
    queues.set(root, queue);
  }
  if (reason === 'open' && queue.hasPendingBuild) return Promise.resolve();
  return queue.schedule({ resource, reason }, delay);
}

async function showInPdf(context: vscode.ExtensionContext, editor: vscode.TextEditor): Promise<void> {
  const resource = editor.document.uri;
  const root = getWorkspaceRoot(resource);
  if (!root || !isTexFile(resource.fsPath)) return;
  if (!getSettings(resource).syncTeX) {
    void vscode.window.showInformationMessage('Enable LaTeX One-Click SyncTeX and recompile to jump to the PDF.');
    return;
  }
  const line = editor.selection.active.line + 1;
  if (await revealSourceInPdf(root, resource.fsPath, line, true)) return;
  await scheduleBuild(context, 'preview', resource);
  if (!await revealSourceInPdf(root, resource.fsPath, line, true)) {
    vscode.window.setStatusBarMessage('LaTeX: No PDF location for this source line.', 3000);
  }
}

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const storagePath = context.globalStorageUri.fsPath;

  const projectTreeProvider = new ProjectTreeProvider();
  const compileTreeProvider = new CompileTreeProvider();
  const projectView = vscode.window.createTreeView('latexOneClickProject', { treeDataProvider: projectTreeProvider });
  const compileView = vscode.window.createTreeView('latexOneClickCompile', { treeDataProvider: compileTreeProvider });
  const openSplit = (): Promise<void> => openPdfCommand(context.extensionUri,
    (uri) => scheduleBuild(context, 'preview', uri));
  // Both trees normally become visible together. Only act on a transition
  // into the TeX activity, including when one of its sections is collapsed.
  let showingActivity = false;
  const activityChanged = (): void => {
    const visible = projectView.visible || compileView.visible;
    if (visible && !showingActivity && vscode.workspace.isTrusted && getWorkspaceRoot()) {
      void openSplit().catch((error) => log('Could not open the TeX split: ' + error));
    }
    showingActivity = visible;
  };

  context.subscriptions.push(
    projectView, compileView,
    projectView.onDidChangeVisibility(activityChanged),
    compileView.onDidChangeVisibility(activityChanged),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('latexOneClick')) {
        projectTreeProvider.refresh();
      }
    }),
    onCompileSnapshotUpdated(() => {
      compileTreeProvider.refresh();
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      projectTreeProvider.refresh();
      compileTreeProvider.refresh();
    }),
    vscode.window.onDidChangeActiveTextEditor(() => {
      projectTreeProvider.refresh();
    }),
    vscode.commands.registerCommand('latexOneClick.revealTexLocation', revealTexLocationCommand),
    vscode.commands.registerCommand('latexOneClick.jumpToFirstError', jumpToFirstErrorCommand),
    vscode.commands.registerCommand('latexOneClick.showCompileLog', showCompileLogCommand),
    vscode.commands.registerCommand('latexOneClick.copyCompileLog', copyCompileLogCommand),
    vscode.commands.registerCommand('latexOneClick.sidebarToggleBool', sidebarToggleBoolCommand),
    vscode.commands.registerCommand('latexOneClick.sidebarEditOutputDirectory', sidebarEditOutputDirectoryCommand),
    vscode.commands.registerCommand('latexOneClick.doctor', () => doctorCommand(storagePath, context.extensionPath)),
    vscode.commands.registerCommand('latexOneClick.compile', () =>
      runTrustedWorkspaceCommand(() => scheduleBuild(context, 'manual'))
    ),
    vscode.commands.registerCommand('latexOneClick.openPdf', () =>
      runTrustedWorkspaceCommand(openSplit)
    ),
    vscode.commands.registerCommand('latexOneClick.showInPdf', () =>
      runTrustedWorkspaceCommand(() => {
        const editor = vscode.window.activeTextEditor;
        if (editor) return showInPdf(context, editor);
      })
    ),
    vscode.commands.registerCommand('latexOneClick.clean', () => runTrustedWorkspaceCommand(cleanCommand)),
    vscode.commands.registerCommand('latexOneClick.selectRoot', () => runTrustedWorkspaceCommand(selectRootCommand)),
    vscode.workspace.onDidGrantWorkspaceTrust(() => {
      projectTreeProvider.refresh();
      compileTreeProvider.refresh();
      initializeTrustedWorkspaceFeatures(context).catch((error) => {
        const message = error instanceof Error ? error.message : String(error);
        log(`Failed to initialize trusted workspace features after trust grant: ${message}`);
      });
    })
  );

  await initializeTrustedWorkspaceFeatures(context);
  activityChanged();
}

async function runTrustedWorkspaceCommand<T>(action: () => T | Thenable<T>): Promise<T | undefined> {
  const blockReason = getTrustedWorkspaceBlockReason({
    trusted: vscode.workspace.isTrusted,
    root: getWorkspaceRoot(),
  });

  if (blockReason) {
    await vscode.window.showWarningMessage(formatWorkspaceAccessWarning(blockReason));
    return undefined;
  }

  return action();
}

function ensureStatusBar(context: vscode.ExtensionContext): vscode.StatusBarItem {
  if (statusBar) {
    return statusBar;
  }

  statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  statusBar.text = '$(file-pdf) LaTeX';
  statusBar.command = 'latexOneClick.compile';
  statusBar.tooltip = 'Compile LaTeX document';
  statusBar.show();
  context.subscriptions.push(statusBar);

  return statusBar;
}

async function initializeTrustedWorkspaceFeatures(context: vscode.ExtensionContext): Promise<void> {
  if (trustedWorkspaceFeaturesInitialized || !vscode.workspace.isTrusted) return;
  trustedWorkspaceFeaturesInitialized = true;
  ensureStatusBar(context);

  const openEditor = (editor?: vscode.TextEditor): void => {
    if (!editor) return;
    const resource = editor.document.uri;
    const root = getWorkspaceRoot(resource);
    if (!root || resource.scheme !== 'file') return;
    updateCurrentPdfView(root, resource.toString());
    if (!isTexFile(resource.fsPath)) return;
    const settings = getSettings(resource);
    if (settings.livePreview && settings.previewAutoOpen) void scheduleBuild(context, 'open', resource, 100);
  };

  const changed = (doc: vscode.TextDocument, reason: 'edit' | 'save'): void => {
    if (doc.uri.scheme !== 'file' || !isBuildInput(doc.fileName) || !getWorkspaceRoot(doc.uri)) return;
    const settings = getSettings(doc.uri);
    if (reason === 'save' ? settings.autoCompileOnSave : settings.livePreview) {
      void scheduleBuild(context, reason, doc.uri, reason === 'save' ? 0 : settings.compileDebounceMs);
    }
  };

  context.subscriptions.push(
    vscode.workspace.onDidSaveTextDocument((doc) => changed(doc, 'save')),
    vscode.workspace.onDidChangeTextDocument((event) => {
      if (event.contentChanges.length) changed(event.document, 'edit');
    }),
    vscode.window.onDidChangeActiveTextEditor(openEditor),
    vscode.window.onDidChangeTextEditorSelection(({ textEditor, selections, kind }) => {
      if (kind !== vscode.TextEditorSelectionChangeKind.Mouse || selections.length !== 1 || !selections[0].isEmpty) return;
      const resource = textEditor.document.uri;
      if (!isTexFile(resource.fsPath)) return;
      const root = getWorkspaceRoot(resource);
      if (root && getSettings(resource).syncTeX) {
        void revealSourceInPdf(root, resource.fsPath, selections[0].active.line + 1)
          .catch((error) => log('Could not reveal PDF location: ' + error));
      }
    }),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (['mainFile', 'engine', 'preview.autoOpen', 'livePreview', 'syncTeX'].some(
        (name) => event.affectsConfiguration('latexOneClick.' + name)
      )) {
        const resource = vscode.window.activeTextEditor?.document.uri;
        if (resource && isTexFile(resource.fsPath) && getSettings(resource).livePreview) {
          void scheduleBuild(context, 'edit', resource, 100);
        }
      }
    })
  );
  openEditor(vscode.window.activeTextEditor ?? vscode.window.visibleTextEditors.find((e) => isTexFile(e.document.fileName)));
  log('LaTeX One-Click extension activated.');
}

export function deactivate(): void {
  queues.forEach((queue) => queue.dispose());
  queues.clear();
  trustedWorkspaceFeaturesInitialized = false;
  disposePdfPreviews();
  disposeDiagnostics();
  disposeOutputChannel();
}

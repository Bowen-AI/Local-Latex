import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { getState } from '../core/stateStore';
import { resolveMainFile } from '../core/mainFileResolver';
import { nodeFileSystemOps } from '../core/nodeFileSystem';
import { getOutputPdfPath } from '../core/compiler';
import { validateWorkspaceOutputDirectory } from '../core/workspaceSafety';
import { getSettings } from '../config/settings';
import { getWorkspaceRoot } from '../core/projectLocator';
import { isTexFile } from '../core/texFiles';
import { getCurrentPdfPath } from '../preview/previewState';
import { openPdf } from '../preview/pdfPreview';
import { selectRootCommand } from './selectRoot';

/** The TeX activity and the editor title button share one source/PDF entry point. */
export async function openPdfCommand(
  extensionUri: vscode.Uri,
  build: (resource: vscode.Uri) => Promise<void>
): Promise<void> {
  if (!vscode.workspace.isTrusted) return;
  const root = getWorkspaceRoot();
  if (!root) return;
  const settings = getSettings(vscode.Uri.file(root));
  const active = vscode.window.activeTextEditor;
  const source = [active, ...vscode.window.visibleTextEditors].find((editor) =>
    editor && isTexFile(editor.document.fileName) && getWorkspaceRoot(editor.document.uri) === root
  );
  const state = getState(root);
  let mainFile = await resolveMainFile({
    workspaceRoot: root,
    settingMainFile: settings.mainFile,
    openEditorFile: source?.document.fileName ?? state.mainFile,
    fs: nodeFileSystemOps,
  });
  if (!mainFile) mainFile = await selectRootCommand();
  if (!mainFile) return;

  const resource = source?.document.uri ?? vscode.Uri.file(mainFile);
  if (!source || source.viewColumn !== vscode.ViewColumn.One || source !== active) {
    await vscode.window.showTextDocument(resource, { viewColumn: vscode.ViewColumn.One, preserveFocus: false });
  }
  const current = state.mainFile === mainFile ? getCurrentPdfPath(root) : undefined;
  const pdf = current ?? getOutputPdfPath(root, settings.outputDirectory, mainFile);
  if (!fs.existsSync(pdf) || validateWorkspaceOutputDirectory(root, path.dirname(pdf))) {
    await build(resource);
    return;
  }
  await openPdf(pdf, root, settings.previewPreserveFocus, extensionUri, { sourceDirectory: path.dirname(mainFile) });
}

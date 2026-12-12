import * as vscode from 'vscode';
import * as path from 'path';
import { TEX_FILE_GLOB } from './texFiles';

export function getWorkspaceRoot(resource?: vscode.Uri): string | undefined {
  if (resource) {
    // An out-of-workspace save must never trigger a build in another folder.
    return vscode.workspace.getWorkspaceFolder(resource)?.uri.fsPath;
  }
  const active = vscode.window.activeTextEditor?.document.uri;
  const folder = active && vscode.workspace.getWorkspaceFolder(active);
  return (folder ?? vscode.workspace.workspaceFolders?.[0])?.uri.fsPath;
}

export async function findTexFiles(workspaceRoot: string): Promise<string[]> {
  const pattern = new vscode.RelativePattern(workspaceRoot, TEX_FILE_GLOB);
  const files = await vscode.workspace.findFiles(pattern, '**/node_modules/**');
  return files.map((f) => f.fsPath);
}

export async function findTectonicToml(workspaceRoot: string): Promise<string | undefined> {
  const pattern = new vscode.RelativePattern(workspaceRoot, '**/Tectonic.toml');
  const files = await vscode.workspace.findFiles(pattern, '**/node_modules/**');
  return files[0]?.fsPath;
}

export function resolveRelative(workspaceRoot: string, relative: string): string {
  return path.resolve(workspaceRoot, relative);
}

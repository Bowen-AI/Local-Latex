import { describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';
import { getWorkspaceRoot } from '../../core/projectLocator';
import { selectRootCommand } from '../../commands/selectRoot';

const update = vi.hoisted(() => vi.fn());

vi.mock('vscode', () => {
  const file = (fsPath: string) => ({ fsPath });
  const folders = ['first', 'second'].map((name) => ({ uri: file('/' + name) }));
  return {
    Uri: { file },
    RelativePattern: class {},
    ConfigurationTarget: { WorkspaceFolder: 'folder' },
    workspace: {
      workspaceFolders: folders,
      getWorkspaceFolder: ({ fsPath }: { fsPath: string }) =>
        folders.find((folder) => fsPath.startsWith(folder.uri.fsPath + '/')),
      findFiles: async () => [file('/second/paper/main.tex')],
      asRelativePath: (name: string, includeFolder = true) =>
        name.split('/').slice(includeFolder ? 1 : 2).join('/'),
      getConfiguration: vi.fn(() => ({ update })),
    },
    window: {
      activeTextEditor: { document: { uri: file('/second/chapter.tex') } },
      showQuickPick: async (items: unknown[]) => items[0],
    },
  };
});

describe('multi-root workspaces', () => {
  it('uses the saved resource before the active editor and ignores saves outside the workspace', () => {
    expect(getWorkspaceRoot()).toBe('/second');
    expect(getWorkspaceRoot(vscode.Uri.file('/first/doc.tex'))).toBe('/first');
    expect(getWorkspaceRoot(vscode.Uri.file('/external/doc.tex'))).toBeUndefined();
  });

  it('stores the selected root relative to its folder and only in that folder', async () => {
    expect(await selectRootCommand()).toBe('/second/paper/main.tex');
    expect(vscode.workspace.getConfiguration).toHaveBeenCalledWith('latexOneClick', vscode.Uri.file('/second'));
    expect(update).toHaveBeenCalledWith('mainFile', 'paper/main.tex', vscode.ConfigurationTarget.WorkspaceFolder);
  });
});

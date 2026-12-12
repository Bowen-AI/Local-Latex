const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vscode = require('vscode');

function findExtension() {
  return (
    vscode.extensions.getExtension('BowenAI.latex-one-click') ??
    vscode.extensions.all.find(
      (extension) =>
        extension.packageJSON?.publisher === 'BowenAI' &&
        extension.packageJSON?.name === 'latex-one-click'
    )
  );
}

async function assertCommandRegistered(command) {
  const commands = await vscode.commands.getCommands(true);
  assert.ok(commands.includes(command), `Expected ${command} to be registered`);
}

// Subscribe before showing or editing a file, then wait for the actual PDF.js
// render so a later assertion cannot accidentally observe the previous build.
async function renderAfter(preview, action, expectedPages) {
  let listener;
  let timer;
  const ready = new Promise((resolve, reject) => {
    listener = preview.onPdfPreviewPerf((event) => {
      if (event.phase === 'ready') resolve(event);
      if (event.phase === 'error') reject(new Error('Preview failed: ' + event.pdfPath));
    });
    timer = setTimeout(() => reject(new Error('Timed out waiting for ' + expectedPages + '-page PDF')), 30_000);
  });
  try {
    const [event] = await Promise.all([ready, action()]);
    assert.strictEqual(event.pageCount, expectedPages, 'Unexpected number of rendered pages');
    assert.ok(event.totalMs >= 0, 'Expected preview timing to include totalMs');
    return event.pdfPath;
  } finally {
    clearTimeout(timer);
    listener.dispose();
  }
}

async function testPreview(extension, workspace, live) {
  const preview = require(path.join(extension.extensionPath, 'out', 'preview', 'pdfPreview.js'));
  const mainFile = path.join(workspace, live ? 'main.tex' : 'main.TEX');
  const pdf = path.join(workspace, 'out', 'main.pdf');
  const document = await vscode.workspace.openTextDocument(vscode.Uri.file(mainFile));
  const showSource = () => vscode.window.showTextDocument(document, vscode.ViewColumn.One);
  if (!live) {
    await showSource();
    await renderAfter(preview, () => vscode.commands.executeCommand('latexOneClick.openPdf'), 1);
    await renderAfter(preview, () => preview.openPdf(pdf, workspace, true, extension.extensionUri, {
      invalidatePreviewNonce: Date.now(),
    }), 1);
    return;
  }

  // No generated files or runtime are seeded for this branch.
  assert.strictEqual(await renderAfter(preview, showSource, 1), pdf);
  const editor = vscode.window.activeTextEditor;
  assert.strictEqual(editor?.document, document, 'Opening the PDF stole focus');
  const originalPdf = fs.readFileSync(pdf);
  const originalSource = fs.readFileSync(mainFile, 'utf8');
  const draftPdf = await renderAfter(preview, () => editor.edit((edit) => {
    edit.insert(new vscode.Position(3, 0), '\\newpage\nUnsaved second page.\n');
  }), 2);
  assert.ok(document.isDirty, 'Live compilation unexpectedly saved the draft');
  assert.notStrictEqual(draftPdf, pdf);
  assert.strictEqual(fs.readFileSync(mainFile, 'utf8'), originalSource);
  assert.deepStrictEqual(fs.readFileSync(pdf), originalPdf, 'Draft clobbered the saved PDF');
  assert.ok(await preview.revealSourceInPdf(workspace, mainFile, 5), 'Draft SyncTeX lost the original source');

  const saved = await renderAfter(preview, () => vscode.commands.executeCommand('workbench.action.files.save'), 2);
  assert.strictEqual(saved, pdf);
  assert.ok(!document.isDirty);
  assert.ok(!fs.readFileSync(pdf).equals(originalPdf), 'Save did not publish the new PDF');
  assert.ok(await preview.revealSourceInPdf(workspace, mainFile, 5), 'Missing SyncTeX after save');
  assert.strictEqual(vscode.window.activeTextEditor?.document, document, 'Live builds stole focus');
  assert.strictEqual(vscode.window.tabGroups.all.length, 2, 'Expected a single side-by-side PDF');

  // The activity icon should restore the split even with no open editors.
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  assert.strictEqual(await renderAfter(preview, () =>
    vscode.commands.executeCommand('workbench.view.extension.latexOneClick'), 2), pdf);
  const groups = vscode.window.tabGroups.all;
  assert.strictEqual(groups.length, 2);
  assert.strictEqual(groups[0].activeTab?.label, 'main.tex');
  assert.strictEqual(groups[1].activeTab?.label, 'PDF: main.pdf');
}

async function smoke(live) {
  const workspace = process.env.LATEX_ONE_CLICK_SMOKE_WORKSPACE;
  assert.ok(workspace, 'LATEX_ONE_CLICK_SMOKE_WORKSPACE must be set');

  const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
  assert.ok(workspaceFolder, 'Expected a workspace folder');
  assert.strictEqual(workspaceFolder.uri.fsPath, workspace);
  assert.ok(vscode.workspace.isTrusted, 'Isolated test fixture must be trusted');

  const extension = findExtension();
  assert.ok(extension, 'Expected LaTeX One-Click extension to be discoverable');
  await extension.activate();
  assert.ok(extension.isActive, 'Expected LaTeX One-Click extension to activate');

  for (const command of [
    'latexOneClick.compile',
    'latexOneClick.openPdf',
    'latexOneClick.showInPdf',
    'latexOneClick.clean',
    'latexOneClick.selectRoot',
    'latexOneClick.doctor',
    'latexOneClick.revealTexLocation',
    'latexOneClick.sidebarToggleBool',
    'latexOneClick.sidebarEditOutputDirectory',
  ]) {
    await assertCommandRegistered(command);
  }

  await testPreview(extension, workspace, live);

  const { ProjectTreeProvider } = require(path.join(extension.extensionPath, 'out', 'sidebar', 'projectTreeProvider.js'));
  const projectTreeProvider = new ProjectTreeProvider();
  const topLevelProjectItems = await projectTreeProvider.getChildren();
  assert.deepStrictEqual(
    topLevelProjectItems.map((item) => item.title),
    ['Compile document', 'Open PDF preview', 'Advanced'],
    'Expected only primary actions plus Advanced at the top level'
  );
  assert.ok(
    !topLevelProjectItems.some((item) => ['mainFile', 'outputDir', 'toggle'].includes(item.kind)),
    'Expected settings to be hidden from the top level'
  );
  const advancedProjectItem = topLevelProjectItems.find((item) => item.kind === 'group' && item.id === 'advanced');
  assert.ok(advancedProjectItem, 'Expected an Advanced project tree group');
  const advancedProjectItems = await projectTreeProvider.getChildren(advancedProjectItem);
  assert.ok(advancedProjectItems.some((item) => item.kind === 'mainFile'), 'Expected Advanced to contain main file');
  assert.ok(advancedProjectItems.some((item) => item.kind === 'outputDir'), 'Expected Advanced to contain output directory');
  assert.ok(advancedProjectItems.some((item) => item.kind === 'toggle'), 'Expected Advanced to contain settings toggles');
  assert.ok(
    advancedProjectItems.some((item) => item.kind === 'action' && item.command === 'latexOneClick.clean'),
    'Expected Advanced to contain Clean'
  );
  assert.ok(
    advancedProjectItems.some((item) => item.kind === 'action' && item.command === 'latexOneClick.doctor'),
    'Expected Advanced to contain Doctor'
  );

  await vscode.commands.executeCommand('latexOneClick.doctor');

  const smokeOut = path.join(workspace, '.latex-smoke-out');
  fs.mkdirSync(smokeOut, { recursive: true });
  fs.writeFileSync(path.join(smokeOut, 'temporary.aux'), 'temporary');
  await vscode.workspace
    .getConfiguration('latexOneClick')
    .update('outputDirectory', '.latex-smoke-out', vscode.ConfigurationTarget.Workspace);
  // The command awaits dismissal of its informational toast. Check its
  // filesystem effect instead of waiting for an interactive dismissal.
  const emptied = async () => {
    const deadline = Date.now() + 5000;
    while (fs.readdirSync(smokeOut).length && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };
  await Promise.race([vscode.commands.executeCommand('latexOneClick.clean'), emptied()]);
  assert.deepStrictEqual(fs.readdirSync(smokeOut), []);
}

async function run() {
  const report = process.env.LATEX_ONE_CLICK_SMOKE_RESULT;
  const live = process.env.LATEX_ONE_CLICK_SMOKE_LIVE === '1';
  assert.ok(report, 'Expected an isolated result path');
  try {
    await smoke(live);
    fs.writeFileSync(report, JSON.stringify({ passed: true, live }));
  } catch (error) {
    fs.writeFileSync(report, JSON.stringify({ error: error.stack || String(error) }));
    throw error;
  }
}

module.exports = { run };

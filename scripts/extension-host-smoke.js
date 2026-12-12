#!/usr/bin/env node

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const { bundledArchive } = require('../out/runtime/texLive');

function findExecutable(name) {
  const pathValue = process.env.PATH ?? '';
  const suffixes = process.platform === 'win32' ? ['', '.cmd', '.exe', '.bat'] : [''];
  for (const dir of pathValue.split(path.delimiter)) {
    if (!dir) {
      continue;
    }

    for (const suffix of suffixes) {
      const candidate = path.join(dir, `${name}${suffix}`);
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
  }

  return undefined;
}

function normalizeVsCodeCli(candidate) {
  if (!candidate) {
    return undefined;
  }

  const snapCli = '/snap/code/current/usr/share/code/bin/code';
  if (process.platform === 'linux' && candidate === '/snap/bin/code' && fs.existsSync(snapCli)) {
    return snapCli;
  }

  return candidate;
}

function findVsCodeCli() {
  if (process.env.VSCODE_CLI && fs.existsSync(process.env.VSCODE_CLI)) {
    return normalizeVsCodeCli(process.env.VSCODE_CLI);
  }

  const cli = normalizeVsCodeCli(findExecutable('code')) ?? normalizeVsCodeCli(findExecutable('code-insiders'));
  if (cli || process.platform !== 'darwin') return cli;
  const macCli = '/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code';
  return fs.existsSync(macCli) ? macCli : undefined;
}

function createWorkspace(root, live) {
  const workspace = path.join(root, 'workspace with spaces');
  const outDir = path.join(workspace, 'out');
  fs.mkdirSync(path.join(workspace, '.vscode'), { recursive: true });
  const settings = { 'latexOneClick.offlineOnly': true };
  if (!live) settings['latexOneClick.livePreview'] = false;
  fs.writeFileSync(path.join(workspace, '.vscode', 'settings.json'), JSON.stringify(settings));
  fs.writeFileSync(
    path.join(workspace, live ? 'main.tex' : 'main.TEX'),
    [
      '\\documentclass{article}',
      '\\begin{document}',
      'Extension host smoke test.',
      '\\end{document}',
      '',
    ].join('\n')
  );
  if (!live) {
    fs.mkdirSync(outDir);
    fs.writeFileSync(path.join(outDir, 'main.pdf'), createMinimalPdf('Extension host smoke test.'));
  }
  return workspace;
}

function createMinimalPdf(text) {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${Buffer.byteLength(`BT /F1 12 Tf 36 120 Td (${text}) Tj ET`, 'utf8')} >>\nstream\nBT /F1 12 Tf 36 120 Td (${text}) Tj ET\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  const chunks = ['%PDF-1.4\n'];
  const offsets = [0];

  for (let i = 0; i < objects.length; i += 1) {
    offsets.push(Buffer.byteLength(chunks.join(''), 'utf8'));
    chunks.push(`${i + 1} 0 obj\n${objects[i]}\nendobj\n`);
  }

  const xrefOffset = Buffer.byteLength(chunks.join(''), 'utf8');
  chunks.push(`xref\n0 ${objects.length + 1}\n`);
  chunks.push('0000000000 65535 f \n');
  for (const offset of offsets.slice(1)) {
    chunks.push(`${String(offset).padStart(10, '0')} 00000 n \n`);
  }
  chunks.push(`trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);

  return chunks.join('');
}

const required = process.env.LATEX_ONE_CLICK_REQUIRE_EXTENSION_HOST === '1';
const cli = findVsCodeCli();
if (!cli) {
  const message = 'VS Code CLI not found; skipping extension-host smoke test.';
  if (required) {
    console.error(message);
    process.exit(1);
  }
  console.log(message);
  process.exit(0);
}

// macOS TMPDIR is often too long for the VS Code IPC socket under --user-data-dir.
const tempBase = process.platform === 'darwin' ? '/private/tmp' : os.tmpdir();
const tmpRoot = fs.realpathSync(fs.mkdtempSync(path.join(tempBase, 'latex-host-')));
const userDataDir = path.join(tmpRoot, 'user-data');
const extensionsDir = path.join(tmpRoot, 'extensions');
const live = Boolean(bundledArchive(ROOT));
const workspace = createWorkspace(tmpRoot, live);
const reportFile = path.join(tmpRoot, 'smoke-result.json');
const env = {
  ...process.env,
  LATEX_ONE_CLICK_SMOKE_WORKSPACE: workspace,
  LATEX_ONE_CLICK_SMOKE_RESULT: reportFile,
  LATEX_ONE_CLICK_SMOKE_LIVE: live ? '1' : '0',
};
// Never reuse an integrated terminal's running VS Code session.
delete env.VSCODE_IPC_HOOK_CLI;

const testPath = path.join(ROOT, 'test', 'extension-host', 'smoke.js');
const result = spawnSync(
  cli,
  [
    '--user-data-dir',
    userDataDir,
    '--extensions-dir',
    extensionsDir,
    '--new-window',
    '--wait',
    // This instance has a disposable profile, extension directory and fixture only.
    '--disable-workspace-trust',
    '--disable-extensions',
    '--skip-welcome',
    '--skip-release-notes',
    '--extensionDevelopmentPath',
    ROOT,
    '--extensionTestsPath',
    testPath,
    workspace,
  ],
  {
    cwd: ROOT,
    env,
    encoding: 'utf-8',
    timeout: 120_000,
  }
);

if (result.stdout) {
  process.stdout.write(result.stdout);
}
if (result.stderr) {
  process.stderr.write(result.stderr);
}

try {
  if (result.error) throw result.error;
  // Some CLI versions return zero when the extension host exits prematurely.
  if (!fs.existsSync(reportFile)) {
    throw new Error('VS Code exited without completing the extension-host smoke test.');
  }
  const report = JSON.parse(fs.readFileSync(reportFile, 'utf8'));
  if (report.error) throw new Error(report.error);
  if (result.status !== 0 || !report.passed || report.live !== live) {
    throw new Error('Extension-host smoke test failed (VS Code exit ' + result.status + ').');
  }
  console.log('Extension-host smoke passed: ' + (live ? 'offline open, draft, save, SyncTeX' : 'preview and reload') + '.');
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5 });
}

# LaTeX One-Click

[![CI](https://github.com/Bowen-AI/Local-Latex/actions/workflows/ci.yml/badge.svg)](https://github.com/Bowen-AI/Local-Latex/actions/workflows/ci.yml)
[![License](https://img.shields.io/github/license/Bowen-AI/Local-Latex)](LICENSE)

Open a trusted LaTeX project folder in VS Code and click a `.tex` file. Your source stays on the left and a live PDF opens on the right. The extension builds locally after a short pause in typing. **Cmd+S** on Mac or **Ctrl+S** on Windows and Linux starts a build immediately.

Click the **TeX** activity icon to return to the split at any time, even if both tabs are closed. Click typeset text in the PDF to edit the corresponding source line. Click a source line to see its location in the PDF. You can also use **LaTeX: Show Source Line in PDF** with **Cmd+Option+J** on Mac or **Ctrl+Alt+J** elsewhere.

The offline Mac VSIX includes pdfLaTeX, latexmk, BibTeX, a selection of TeX Live packages and fonts, and the PDF viewer. The first build extracts the tools into VS Code’s private extension storage. Other builds can use Tectonic automatically. No separate TeX installation is required.

**Install from [GitHub Releases](https://github.com/Bowen-AI/Local-Latex/releases/latest)** using **Extensions: Install from VSIX...** in the VS Code Command Palette. Choose the standard VSIX for Windows x64, Linux x64 or macOS. Choose the `macos-offline` VSIX on Apple silicon or Intel Macs to include the local pdfLaTeX compiler.

[Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=BowenAI.latex-one-click) · [Open VSX](https://open-vsx.org/extension/BowenAI/latex-one-click) · [Project page](https://bowen-ai.github.io/Local-Latex/)

**Repository:** [github.com/Bowen-AI/Local-Latex](https://github.com/Bowen-AI/Local-Latex) (open source). Issues and contributions are welcome.

![Real VS Code screenshot of LaTeX One-Click with source and PDF preview side by side](resources/readme/workflow-demo.png)

## How live preview works

- Open the project folder and a TeX source file. The first build resolves the main document and opens a PDF beside your source.
- Edits to TeX, bibliography, class and style files trigger a preview after 650 ms of inactivity. The extension builds from temporary copies of unsaved buffers. Your files stay unsaved until you save them.
- Save to skip the typing delay. The extension combines edits during a running build into a single follow-up build. It keeps the current page, zoom and editor focus.
- A successful saved build writes `out/<main>.pdf` and its SyncTeX map. Draft previews and compiler intermediates use `out/.latex-one-click/`. A failed build keeps the last successful PDF visible and reports errors in the preview and Problems panel.
- Turn off `latexOneClick.livePreview` for save-only compilation. Turn off both live preview and compile-on-save for manual builds. Use **LaTeX: Open PDF Preview** or the editor title button to reopen the split.

## Workflow Screenshots

These marketplace images are captured from the extension running in a clean VS Code profile with `npm run assets:capture`; they are real UI frames, not mockups. `npm run assets:marketplace` only regenerates the package icon.

**Run compile from VS Code — no TeX distribution setup**

![LaTeX commands in the Command Palette](resources/readme/gui-command-palette.png)

**Open the generated PDF beside the source**

![PDF preview beside the editor](resources/readme/gui-pdf-preview.png)

**Click PDF output — jump back to the matching source line**

![PDF preview beside the selected LaTeX source line](resources/readme/gui-status-bar.png)

## PDF preview and SyncTeX

With `latexOneClick.syncTeX` enabled (default), each build produces `.synctex.gz`. In the built-in preview, reverse search maps a click in the PDF to a line in the `.tex` source when SyncTeX data permits. Accuracy depends on the document and engine output; see Known limitations.

Relevant implementation: `src/preview/pdfPreview.ts` (webview and input), `src/preview/synctex.ts` (sync file handling).

In the **Errors & Warnings** sidebar, `LaTeX: Reveal Source Location` opens the source for an entry when line metadata is present (`src/sidebar/revealTexLocation.ts`).

In the editor, a single mouse click on a line with SyncTeX information scrolls the preview and highlights the closest typeset position. A literal `\input` or `\include` line can also jump to the beginning of the included text. The keyboard command can open the preview if it is closed.

## Trust, Openness, and Privacy

This project is open source: <https://github.com/Bowen-AI/Local-Latex>

The extension is designed to be inspectable and conservative:

- No telemetry is collected.
- Compilation runs locally in a child process with `shell: false`.
- Compile, clean, preview, and root-selection commands require a trusted workspace.
- Output directories are restricted to safe workspace-local paths.
- The bundled compiler uses a private TeX tree with shell escape disabled. It runs latexmk with `-norc` so the project’s Perl configuration is never executed.
- Downloaded runtime archives are removed after extraction.
- No secrets, tokens, or credentials are stored or used.

Network behavior is intentionally limited and documented:

- The offline Mac package builds supported pdfLaTeX projects without a network connection. Auto mode uses Tectonic for XeLaTeX projects, a missing bundled package or a platform without bundled TeX.
- When needed, the extension downloads the Tectonic binary from official GitHub Releases and verifies its SHA-256 checksum.
- During compilation, Tectonic may also download missing TeX packages.
- Set `latexOneClick.offlineOnly` to `true` to prevent runtime and package downloads. Select `pdflatex` to always use the bundled engine.

See [docs/security.md](docs/security.md) for the detailed security model.

## Source layout

| Area | Path |
|------|------|
| Extension entry and activation | `src/extension.ts` |
| Compile command and progress | `src/commands/compile.ts` |
| Compiler arguments and build outputs | `src/core/compiler.ts`, `src/core/buildProject.ts` |
| Live edits and serialization | `src/core/draft.ts`, `src/core/buildQueue.ts` |
| Engine selection and offline runtime | `src/runtime/engine.ts`, `src/runtime/texLive.ts` |
| Main `.tex` resolution | `src/core/mainFileResolver.ts` |
| PDF webview and two-way navigation | `src/preview/pdfPreview.ts` |
| SyncTeX parsing | `src/preview/synctex.ts` |
| Tectonic runtime download | `src/runtime/runtimeManager.ts` |

Clone the repository, run `npm ci` and `npm run compile`, then launch **Run Extension** (F5) in VS Code for local development.

## Quick Start

1. Install the extension.
2. Open a trusted folder containing a `.tex` file. Mixed-case extensions such as `.TEX` and `.TeX` are recognized.
3. Open a TeX file. To rebuild manually, use `LaTeX: Compile Document` from the Command Palette, status bar, or extension sidebar.
4. The generated PDF opens beside your editor.

The first compile may take longer while the runtime and any missing packages are retrieved. Subsequent builds typically use the cache and are faster.

## First Compile Example

Create `main.tex`:

```latex
\documentclass{article}
\begin{document}
Hello, World!
\end{document}
```

Open the project folder and `main.tex` in VS Code. The extension compiles locally and opens `out/main.pdf`.

### Sample workspace in this repository

For a ready-made project (multi-file `main.tex` plus `sections/findings.tex` with `% !TEX root`), open **[`examples/demo-paper/`](examples/demo-paper/)** in VS Code and follow **[`examples/demo-paper/README.md`](examples/demo-paper/README.md)**. It is the same path used for manual QA and extension-host checks.

## Main Commands

| Command | What it does |
|---------|--------------|
| `LaTeX: Compile Document` | Builds the active/resolved LaTeX document |
| `LaTeX: Open PDF Preview` | Opens the generated PDF or builds it if needed |
| `LaTeX: Show Source Line in PDF` | Reveals the current editor line in the PDF |
| `LaTeX: Select Root File` | Sets the project main `.tex` file |
| `LaTeX: Clean Build Artifacts` | Removes workspace-local build outputs |
| `LaTeX: Doctor` | Reports runtime, workspace, settings, and output-directory health |
| `LaTeX: Reveal Source Location` | Opens the `.tex` source for a sidebar diagnostic (when line info is available) |

The activity-bar sidebar keeps `Compile document` and `Open PDF preview` at the top level. Root selection, output directory, toggles, clean, and Doctor are grouped under `Advanced`.

## Settings

| Setting | Type | Default | Description |
|---------|------|---------|-------------|
| `latexOneClick.livePreview` | boolean | `true` | Build on opening TeX and after typing pauses |
| `latexOneClick.autoCompileOnSave` | boolean | `true` | Compile immediately on save |
| `latexOneClick.engine` | string | `"auto"` | Choose automatically or force `pdflatex` or `tectonic` |
| `latexOneClick.compileDebounceMs` | number | `650` | Typing delay for live preview in ms |
| `latexOneClick.mainFile` | string | `""` | Main LaTeX file to compile |
| `latexOneClick.outputDirectory` | string | `"out"` | Output directory for compiled files |
| `latexOneClick.offlineOnly` | boolean | `false` | Use only cached packages |
| `latexOneClick.compileTimeoutSec` | number | `60` | Compile timeout in seconds |
| `latexOneClick.preview.autoOpen` | boolean | `true` | Auto-open PDF after compile |
| `latexOneClick.preview.preserveFocus` | boolean | `true` | Keep editor focus when PDF opens |
| `latexOneClick.syncTeX` | boolean | `true` | Generate SyncTeX metadata (`.synctex.gz`) on compile |
| `latexOneClick.tectonicPrint` | boolean | `false` | Pass `--print` to Tectonic for fuller engine/BibTeX output in the output channel |
| `latexOneClick.tectonicKeepLogs` | boolean | `false` | Pass `--keep-logs` to Tectonic to keep intermediate logs under the output directory |

Compile and clean actions refuse filesystem roots, the home directory, the workspace root, symlinked paths outside the workspace, and output directories outside the current workspace.

## Multi-File Projects

An explicit main file takes priority, followed by a TeX root directive and a literal single-file `@default_files` setting in an enclosing `.latexmkrc` or `latexmkrc`. Otherwise the extension looks for a document body in the active file, an enclosing main file or a unique document in an enclosing folder. To point a chapter at a different root, add this directive to the chapter file.

```latex
% !TEX root = ../main.tex
```

You can also run `LaTeX: Select Root File` to choose the main file interactively.

## Known Limitations

- The offline Mac bundle contains a subset of TeX Live. Biber, LuaLaTeX, shell-escape workflows and some optional fonts are outside that bundle. Tectonic uses an XeTeX-based pipeline and cannot build every pdfLaTeX project.
- Linux arm64 and Windows arm64 are not supported.
- The `Tectonic.toml` project format is not supported.
- SyncTeX reverse search from the PDF depends on engine output and mapping quality; results are not guaranteed in all documents.

## Troubleshooting

Run `LaTeX: Doctor` first. It reports:

- supported platform status,
- runtime path and readiness,
- trusted workspace status,
- configured and resolved main file,
- configured and resolved output directory,
- key compile and preview settings.

For common issues, see [docs/troubleshooting.md](docs/troubleshooting.md).

## Testing and CI

- **Continuous integration:** [GitHub Actions](https://github.com/Bowen-AI/Local-Latex/actions) runs lint, typecheck, unit tests, compile, smoke packaging checks, and VSIX packaging on **Ubuntu** and **macOS** (see `.github/workflows/ci.yml`).
- The Windows job tests ZIP extraction, then downloads, verifies and launches Tectonic in a clean directory with special characters in its name.
- **Tests:** `npm test` runs Vitest suites under `src/test/unit/` and `src/test/e2e/` (compile pipeline and preview-state coverage among others).
- **`npm run smoke`:** validates required build outputs, `package.json` activation metadata, and the runtime manifest shape.
- **`npm run package:check`:** allowlist/blocklist gate for marketplace contents and release metadata.
- **`npm run test:extension`:** optional extension-host smoke when the `code` CLI is available (see [docs/release.md](docs/release.md)).

Security and data-handling detail: [docs/security.md](docs/security.md).

## Building the offline Mac VSIX

For maintainers, stage a universal TinyTeX-1 macOS tree and add `bibunits`, `xurl` and `ieeetran` with that tree’s `tlmgr`. Run the following commands on the build machine.

```bash
npm ci
python3 scripts/bundle-tex.py --compact /path/to/TinyTeX
npm run package:mac
```

The script checks the CPU architectures, collects the engine and package licenses, and tests a fresh offline extraction. The archive under `resources/texlive/` is generated locally. The Mac packaging command checks that it is included. A checkout without this archive produces the smaller Tectonic-only VSIX with `npm run package`.

## Development

```bash
npm ci
npm run compile
npm test
npm run smoke
npm run test:extension
npm run package:check
```

- `npm test`: unit and e2e-style tests.
- `npm run smoke`: quick artifact and metadata sanity check.
- `npm run test:extension`: VS Code extension-host smoke test for command registration, Doctor, PDF preview readiness, sidebar shape, and Clean.
- `npm run package:check`: validates marketplace package contents, runtime manifest, activation events, and published settings.

For release details, see [docs/release.md](docs/release.md).

## Website

Documentation site (Jekyll): **[https://bowen-ai.github.io/Local-Latex/](https://bowen-ai.github.io/Local-Latex/)** — source in [`website/`](website/), built by [`.github/workflows/pages.yml`](.github/workflows/pages.yml).

#!/usr/bin/env python3
"""Bundle a staged universal macOS TinyTeX-1 tree for offline pdfLaTeX.

Use a clean, extracted TinyTeX-1 tree on macOS.
  /path/to/TinyTeX/bin/universal-darwin/tlmgr install bibunits xurl ieeetran
  python3 scripts/bundle-tex.py --compact /path/to/TinyTeX
  npm run package

Drop --compact to retain additional fonts and specialist packages.
To include more pdfLaTeX packages, add their names to the tlmgr command.
Use a pristine distribution because the input contains executable programs.
Python and TeX Live package management are build-time dependencies only.
"""

import argparse
import hashlib
import io
from pathlib import Path
import subprocess
import tarfile
import tempfile

REPO = Path(__file__).resolve().parents[1]
ARCHIVE = REPO / "resources/texlive/darwin-arm64/runtime.tar.xz"
BIN = "bin/universal-darwin/"
PROGRAMS = ("pdflatex", "bibtex", "kpsewhich", "makeindex", "mf-nowin",
            "gftopk", "kpseaccess", "kpsestat")
SCRIPTS = ("latexmk", "mktexmf", "mktexpk")
TREES = ("tex/latex/", "tex/generic/", "tex/plain/", "bibtex/", "makeindex/",
         "web2c/", "metafont/", "fonts/enc/", "fonts/map/", "fonts/pk/",
         "fonts/source/", "fonts/tfm/", "fonts/type1/", "fonts/vf/")
GENERATED = ("texmf-var/web2c/pdftex/pdflatex.fmt", "texmf-var/web2c/metafont/mf.base",
             "texmf-var/fonts/map/pdftex/updmap/pdftex.map",
             "texmf-var/tex/generic/config/language.dat", "texmf-var/tex/generic/config/language.def")
# Keep Computer Modern, Latin Modern, AMS, Helvetica, Palatino, Times,
# Courier and EC (including bitmap font generation for legacy T1 documents).
COMPACT_EXCLUSIONS = {
    "libertine", "newtx", "tex-gyre", "tipa", "stix", "xypic", "fontawesome5",
    "doclicense", "polyglossia", "unicode-math", "fontspec", "xunicode",
}
CONFIG = b"""% Local, relocatable paths for the extension's private TeX tree.
TEXMFLOCAL = $SELFAUTOPARENT/texmf-local
TEXMFHOME = $TEXMFLOCAL
TEXMFVAR = $TEXMFSYSVAR
TEXMFCONFIG = $TEXMFSYSCONFIG
shell_escape = f
parse_first_line = f
max_print_line = 10000
"""
NOTICE = b"""LaTeX One-Click, based on TeX Live via TinyTeX
https://github.com/Bowen-AI/Local-Latex
This reduced distribution includes the pdfLaTeX engine, BibTeX, latexmk,
MakeIndex, font generation and a selection of packages and fonts. Other
engines, documentation, the package manager and some fonts are omitted.
The top-level texmf.cnf isolates the installation and disables shell escape.
For packaging issues contact the extension project.
See LICENSE.TL, LICENSE.CTAN, COPYING.GPL2 and the package records in licenses/.
Package sources and license terms are available via https://ctan.org/pkg/
and the TeX Live project at https://tug.org/texlive/.
"""


def database(names, tree):
    """Regenerate kpathsea's index for precisely the files in this archive."""
    dirs = {".": {"ls-R"}}
    for name in names:
        if not name.startswith(tree + "/"):
            continue
        folder = "."
        for part in name.split("/")[1:]:
            dirs.setdefault(folder, set()).add(part)
            folder += "/" + part
    rows = ["% ls-R -- filename database for kpathsea; do not change this line."]
    for folder in sorted(dirs):
        rows.extend([folder + ":", *sorted(dirs[folder]), ""])
    return "\n".join(rows).encode()


def inventory(root, compact):
    # Use upstream package lists, never the contents of arbitrary caches, local
    # configuration, user texmf trees, install logs or package manager state.
    files = {
        name: root / name
        for name in ("LICENSE.TL", "LICENSE.CTAN", "release-texlive.txt", *GENERATED)
    }
    for program in (*PROGRAMS, *SCRIPTS):
        path = root / BIN / program
        if program in PROGRAMS:
            arches = subprocess.check_output(["/usr/bin/lipo", "-archs", path], text=True)
            if not {"arm64", "x86_64"}.issubset(arches.split()):
                raise ValueError(f"Expected a universal binary at {path}")
        files[BIN + program] = path
    for record in sorted((root / "tlpkg/tlpobj").glob("*.tlpobj")):
        if record.stem == "roboto":  # 60 MB of optional font variants
            continue
        if compact and record.stem in COMPACT_EXCLUSIONS:
            continue
        used = record.stem in {"latexmk", "latexmk.universal-darwin"}
        for line in record.read_text().splitlines():
            if not line.startswith(" ") or not line.strip():
                continue
            name = line.strip().split()[0].replace("RELOC/", "texmf-dist/")
            if name.startswith("texmf-dist/") and name.partition("/")[2].startswith(TREES):
                files[name] = root / name
                used = True
            elif name in files:
                used = True
        if used:
            files["licenses/" + record.name] = record
    for package in ("latex", "amsmath", "bibunits", "xurl", "ieeetran"):
        if f"licenses/{package}.tlpobj" not in files:
            raise SystemExit(f"Missing {package}. Add it to the staged tree with tlmgr install {package}.")
    files["texmf.cnf"] = CONFIG
    files["README.OneClick"] = NOTICE
    files["COPYING.GPL2"] = (REPO / "LICENSE").read_bytes()
    for tree in ("texmf-dist", "texmf-var"):
        files[tree + "/ls-R"] = database(files, tree)
    return files


def smoke_test(archive):
    """Verify relocation, archive permissions and package lookup without a user cache."""
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp) / "TeX Runtime"
        home = Path(temp) / "empty home"
        root.mkdir()
        home.mkdir()
        subprocess.run(["/usr/bin/tar", "-xf", archive, "-C", root], check=True)
        (home / "main.tex").write_text(r"""\documentclass{IEEEtran}
\usepackage{amsmath,bibunits,xurl,tikz}
\begin{document}
Offline test $\sum_i i$.
\end{document}
""")
        result = subprocess.run(
            [root / BIN / "latexmk", "-norc", "-pdf", "-no-shell-escape", "-halt-on-error",
             "-interaction=nonstopmode", "-synctex=1", "-outdir=out", "./main.tex"],
            cwd=home, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=60,
            env={"HOME": str(home), "USER": "builder", "PATH": f"{root / BIN}:/usr/bin:/bin"},
        )
        outputs = (home / "out" / name for name in ("main.pdf", "main.synctex.gz"))
        if result.returncode or not all(p.is_file() and p.stat().st_size for p in outputs):
            raise SystemExit("Bundled TeX smoke test failed.\n" + result.stdout.decode(errors="replace"))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("--compact", action="store_true", help="Skip optional fonts and specialist packages")
    parser.add_argument("--output", type=Path, default=ARCHIVE)
    args = parser.parse_args()
    root = args.root.resolve()
    target = args.output.resolve()
    files = inventory(root, args.compact)
    target.parent.mkdir(parents=True, exist_ok=True)
    # Normalize archive metadata and dereference executable aliases. The archive
    # contains only regular files and has no ownership data or absolute paths.
    with tempfile.TemporaryDirectory(dir=REPO / "scripts") as staging:
        tmp = Path(staging) / target.name
        with tarfile.open(tmp, "w:xz", preset=4) as bundle:
            for name, item in sorted(files.items()):
                if Path(name).is_absolute() or ".." in Path(name).parts:
                    raise ValueError(f"Invalid archive entry {name}")
                info = tarfile.TarInfo(name)
                if isinstance(item, Path):
                    item.resolve().relative_to(root)
                    data = item.read_bytes()
                    if item.stat().st_mode & 0o111:
                        info.mode = 0o755
                else:
                    data = item
                if str(root).encode() in data or str(Path.home()).encode() in data:
                    raise ValueError(f"Local path in {name}")
                info.size = len(data)
                bundle.addfile(info, io.BytesIO(data))
        smoke_test(tmp)
        tmp.replace(target)
    print(f"{target} ({len(files)} files, {target.stat().st_size:,} bytes)")
    print("SHA-256", hashlib.sha256(target.read_bytes()).hexdigest())


if __name__ == "__main__":
    main()

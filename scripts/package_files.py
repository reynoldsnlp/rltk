"""Print the files that go into the Chrome Web Store zip, one per line.

Paths are under src/, read through the src/rltk symlinks into docs/rltk. The
list is every git-tracked file, plus the model binaries that are gitignored on
purpose but needed at runtime, minus files the extension never uses. Untracked
files on disk (debug WASM builds, other models, .DS_Store) are never included.
Exits with an error if a file the extension loads by name is missing from it.
"""
import fnmatch
import json
import os
import re
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MODELS_DIR = "src/rltk/resources/models/"

# Fetched by scripts/preflight-offscreen-resources.sh; loaded by offscreen.js.
MODELS = [
    "analyser-gt-desc-L2.hfstol",
    "disambiguator.cg3",
    "g2p.hfstol",
    "generator-gt-norm.accented.hfstol",
    "generator-gt-norm.hfstol",
    "tokeniser-disamb-gt-desc.pmhfst",
]


def unused(path):
    """Tracked files the extension doesn't need: dev icons (the store manifest
    uses RLTK-*.png), old models, the source CSVs and READMEs."""
    name = os.path.basename(path)
    return (name.startswith(("RLTK-dev-", "README"))
            or name.endswith(".csv")
            or path.startswith(MODELS_DIR + "old/"))


def tracked(path):
    out = subprocess.run(["git", "ls-files", "-z", "--", path], cwd=ROOT,
                         capture_output=True, text=True, check=True).stdout
    return out.split("\0")[:-1]


def package_files():
    files = []
    for path in tracked("src"):
        real = os.path.relpath(os.path.realpath(os.path.join(ROOT, path)), ROOT)
        # A symlink contributes the tracked files of its target (file or directory).
        files += [path + f[len(real):] for f in tracked(real)]
    return sorted([f for f in files if not unused(f)] + [MODELS_DIR + m for m in MODELS])


def read(path):
    with open(os.path.join(ROOT, path), encoding="utf-8") as f:
        return f.read()


def runtime_references():
    """Paths (under src/) the extension loads by name: manifest entries,
    background.js's importScripts and 'rltk/...' strings, the content scripts,
    and the scripts and styles of its pages. web_accessible_resources patterns
    are returned separately (each must match a packaged file)."""
    manifest = json.loads(read("src/manifest.json"))
    refs = [manifest["background"]["service_worker"], manifest["side_panel"]["default_path"],
            manifest["options_ui"]["page"]]
    # The store manifest swaps the dev icons for RLTK-*.png (prepare_store_manifest.py).
    icons = list(manifest["icons"].values()) + list(manifest["action"]["default_icon"].values())
    refs += [i.replace("RLTK-dev-", "RLTK-") for i in icons]
    background = read("src/rltk/background.js")
    refs += ["rltk/" + p for p in re.findall(r"importScripts\('([^']+)'\)", background)]
    refs += re.findall(r"'(rltk/[^']+)'", background)
    scripts = re.search(r"CONTENT_SCRIPT_FILES: \[(.*?)\]", read("src/rltk/utils/routes.js"), re.S)
    refs += ["rltk/" + p for p in re.findall(r"'([^']+)'", scripts.group(1))]
    for page in [r for r in refs if r.endswith(".html")]:
        html = read("src/" + page)
        refs += [os.path.normpath(os.path.join(os.path.dirname(page), p))
                 for p in re.findall(r'<(?:script[^>]*src|link[^>]*href)="([^"]+)"', html)]
    patterns = [r for war in manifest.get("web_accessible_resources", []) for r in war["resources"]]
    return sorted({"src/" + r for r in refs}), ["src/" + p for p in patterns]


def missing_references(files):
    refs, patterns = runtime_references()
    return ([r for r in refs if r not in files]
            + [p for p in patterns if not fnmatch.filter(files, p)])


if __name__ == "__main__":
    files = package_files()
    missing = missing_references(files)
    if missing:
        sys.exit("Files the extension loads are not in the package (untracked?):\n  "
                 + "\n  ".join(missing))
    print("\n".join(files))

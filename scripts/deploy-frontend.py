"""Build into a fresh staging directory and install the actual output."""
from html.parser import HTMLParser
from pathlib import Path
import os
import shutil
import subprocess
import tempfile
from urllib.parse import urlsplit

PROTECTED = {"notes-publish.html", "notes-publish.js"}

class EntryAssets(HTMLParser):
    def __init__(self):
        super().__init__()
        self.paths = []
        self.scripts = []
    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == "script" and attrs.get("src"):
            self.paths.append(("script", attrs["src"]))
            self.scripts.append(attrs["src"])
        if tag == "link" and attrs.get("rel") in ("stylesheet", "modulepreload"):
            self.paths.append((attrs["rel"], attrs.get("href", "")))

def validate_build(stage):
    index = stage / "index.html"
    parser = EntryAssets()
    parser.feed(index.read_text())
    if not parser.scripts:
        raise RuntimeError("Built index contains no script entry")
    for kind, value in parser.paths:
        url = urlsplit(value)
        # Existing HTTPS stylesheets (e.g. Google Fonts) are not build output.
        # Continue rejecting external scripts, modulepreloads and other schemes.
        if kind == "stylesheet" and url.scheme == "https" and url.hostname and not url.username and not url.password:
            continue
        relative = Path(url.path.lstrip("/"))
        if (url.scheme or url.netloc or not url.path or ".." in relative.parts
                or not (stage / relative).is_file()):
            raise RuntimeError("Missing or unexpected build asset: " + value)
    files = sorted(p for p in stage.rglob("*") if p.is_file())
    if any(p.is_symlink() for p in stage.rglob("*")):
        raise RuntimeError("Unexpected symlink in frontend output")
    for name in PROTECTED:
        if not (stage / name).is_file():
            raise RuntimeError("Missing built publication asset: " + name)
    return files

def install_build(stage, public):
    files = validate_build(stage)
    for name in PROTECTED:
        if not (public / name).is_file():
            raise RuntimeError("Missing publication asset: " + name)
    # Copy hashed assets before replacing the entry page. Keep other live
    # files, including old bundles for browsers with older tabs.
    index = stage / "index.html"
    for source in [p for p in files if p != index] + [index]:
        target = public / source.relative_to(stage)
        target.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=target.parent, delete=False) as handle:
            temp = Path(handle.name)
        try:
            shutil.copy2(source, temp)
            os.replace(temp, target)
        finally:
            temp.unlink(missing_ok=True)
    if (public / "index.html").read_bytes() != index.read_bytes():
        raise RuntimeError("Live index differs from newly built index")
    print("Installed fresh frontend index and", len(files)-1, "build files")

def build_frontend(root):
    public = root / "backend/public"
    with tempfile.TemporaryDirectory(prefix="scriptorium-build-") as temp:
        stage = Path(temp) / "dist"
        subprocess.run(["npm", "run", "build", "--", "--outDir", str(stage)],
                       cwd=root / "frontend", check=True)
        install_build(stage, public)


if __name__ == "__main__":
    import datetime
    import argparse

    parser = argparse.ArgumentParser()
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()

    root = Path(__file__).resolve().parents[1]
    public = root / "backend/public"

    if not args.apply:
        print("Use --apply to build and deploy the frontend.")
        raise SystemExit(0)

    backup = Path.home() / (
        "scriptorium-frontend-backup-" +
        datetime.datetime.now().strftime("%Y%m%d-%H%M%S")
    )

    backup.mkdir(mode=0o700)
    shutil.copytree(public, backup / "public", symlinks=True)

    try:
        build_frontend(root)
    except BaseException:
        shutil.rmtree(public)
        shutil.copytree(backup / "public", public, symlinks=True)
        raise

    print("Deployment successful. Backup:", backup)

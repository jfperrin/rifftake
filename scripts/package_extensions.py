"""Build browser-specific unpacked extension archives without machine-local files."""
import json
import shutil
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "extension"
FILES = ("local.js", "worker.js", "split.js", "score.js", "youtube.js", "dock.js", "rifftake.png")


def package(browser):
    manifest = json.loads((SOURCE / "manifest.json").read_text())
    if browser == "Firefox":
        manifest["background"] = {"scripts": ["split.js", "worker.js"]}
        manifest["browser_specific_settings"] = {
            "gecko": {"id": "riffline@riffline.local", "strict_min_version": "128.0"}
        }
    target = ROOT / "public" / f"RiffTake-{browser}.zip"
    with ZipFile(target, "w") as archive:
        for name in ("manifest.json", *FILES):
            data = (json.dumps(manifest, indent=2, ensure_ascii=False).encode()
                    if name == "manifest.json" else (SOURCE / name).read_bytes())
            archive.writestr(ZipInfo(name), data, compress_type=ZIP_DEFLATED)
    # Keep download links from earlier installations working.
    shutil.copyfile(target, target.with_name(f"Riffline-{browser}.zip"))
    print(target.name)


if __name__ == "__main__":
    for browser in ("Chrome", "Firefox"):
        package(browser)

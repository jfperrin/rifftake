"""Build browser-specific unpacked extension archives without machine-local files."""
import argparse
import ipaddress
import json
import re
import shutil
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "extension"
FILES = ("local.js", "worker.js", "split.js", "score.js", "youtube.js", "dock.js", "rifftake.png")


def local_hosts():
    path = ROOT / "extension-hosts.local.json"
    if not path.exists():
        return []
    hosts = json.loads(path.read_text())
    if not isinstance(hosts, list):
        raise ValueError(f"{path.name} doit contenir une liste de noms de machines ou d’adresses IPv4.")
    for host in hosts:
        if not isinstance(host, str) or not 1 <= len(host) <= 253:
            raise ValueError(f"Hôte invalide dans {path.name}")
        if re.fullmatch(r"[0-9.]+", host):
            ipaddress.IPv4Address(host)
        elif not all(re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", label)
                     for label in host.split(".")):
            raise ValueError(f"Nom de machine invalide dans {path.name}")
    return list(dict.fromkeys(hosts))


def package(browser, *, store=False):
    manifest = json.loads((SOURCE / "manifest.json").read_text())
    if not store:
        local = next(script for script in manifest["content_scripts"] if "local.js" in script["js"])
        for host in local_hosts():
            if f"http://{host}/*" not in local["matches"]:
                local["matches"].append(f"http://{host}/*")
                local["include_globs"].append(f"http://{host}:5173/*")
    if browser == "Firefox":
        manifest["background"] = {"scripts": ["split.js", "worker.js"]}
        manifest["browser_specific_settings"] = {
            "gecko": {"id": "riffline@riffline.local", "strict_min_version": "128.0"}
        }
        if store:
            # The store build uses Firefox's built-in data consent at installation.
            manifest["browser_specific_settings"]["gecko"].update({
                "strict_min_version": "140.0",
                "data_collection_permissions": {"required": ["browsingActivity", "websiteActivity"]},
            })
    directory = ROOT / "downloads" / "stores" if store else ROOT / "public"
    directory.mkdir(parents=True, exist_ok=True)
    target = directory / f"RiffTake-{browser}.zip"
    with ZipFile(target, "w") as archive:
        for name in ("manifest.json", *FILES):
            data = (json.dumps(manifest, indent=2, ensure_ascii=False).encode()
                    if name == "manifest.json" else (SOURCE / name).read_bytes())
            archive.writestr(ZipInfo(name), data, compress_type=ZIP_DEFLATED)
    # Keep download links from earlier installations working.
    if not store:
        shutil.copyfile(target, target.with_name(f"Riffline-{browser}.zip"))
    print(target.relative_to(ROOT))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--stores", action="store_true", help="Build packages for submission to Mozilla and Google")
    args = parser.parse_args()
    for browser in ("Chrome", "Firefox"):
        package(browser, store=args.stores)

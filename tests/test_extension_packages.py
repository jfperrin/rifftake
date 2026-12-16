import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from zipfile import ZipFile

from scripts import package_extensions as packages


class ExtensionPackages(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.config = self.root / "extension-hosts.local.json"
        self.enterContext(patch.object(packages, "ROOT", self.root))

    def test_private_hosts_only_in_local_packages(self):
        self.config.write_text('["studio.local", "192.0.2.45", "studio.local"]')
        for browser in ("Chrome", "Firefox"):
            for store in (False, True):
                with self.subTest(browser=browser, store=store):
                    packages.package(browser, store=store)
                    folder = self.root / ("downloads/stores" if store else "public")
                    with ZipFile(folder / f"RiffTake-{browser}.zip") as archive:
                        manifest = json.loads(archive.read("manifest.json"))
                        self.assertNotIn(self.config.name, archive.namelist())
                    local = next(s for s in manifest["content_scripts"] if "local.js" in s["js"])
                    hosts = [] if store else ["studio.local", "192.0.2.45"]
                    self.assertCountEqual(local["matches"], [
                        f"http://{h}/*" for h in ["localhost", "127.0.0.1", *hosts]
                    ])
                    self.assertCountEqual(local["include_globs"], [
                        f"http://{h}:{p}/*" for h in ("localhost", "127.0.0.1") for p in (5173, 8787)
                    ] + [f"http://{h}:5173/*" for h in hosts])

    def test_missing_and_invalid_hosts(self):
        self.assertEqual(packages.local_hosts(), [])
        for bad in ["*", "*.local", "foo:5173", "http://foo", "a/b", "999.0.0.1", "", None]:
            with self.subTest(host=bad), self.assertRaises(ValueError):
                self.config.write_text(json.dumps([bad]))
                packages.local_hosts()

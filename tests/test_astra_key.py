import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from backend import astra_key


class LocalKeyTests(unittest.TestCase):
    def test_setup_rotation_and_removal_without_restarting(self):
        with tempfile.TemporaryDirectory() as home, patch.object(Path, "home", return_value=Path(home)), \
                patch.dict(os.environ, {"OPENAI_API_KEY": ""}):
            self.assertEqual(astra_key.api_key(), "")
            key = "sk-test-0123456789-abcdefghijk"
            astra_key.save_key(key)
            path = astra_key.key_path()
            self.assertEqual(path.stat().st_mode & 0o777, 0o600)
            self.assertEqual(astra_key.api_key(), key)
            for invalid in ("", "sk-invalid", key + "\nsome other text"):
                with self.assertRaises(ValueError):
                    astra_key.save_key(invalid)
                self.assertEqual(astra_key.api_key(), key)
            astra_key.save_key(key + "2")
            self.assertEqual(astra_key.api_key(), key + "2")
            with patch.dict(os.environ, {"OPENAI_API_KEY": "env"}):
                self.assertEqual(astra_key.api_key(), "env")
            path.chmod(0o644)
            self.assertEqual(astra_key.api_key(), "")
            path.unlink()
            self.assertEqual(astra_key.api_key(), "")

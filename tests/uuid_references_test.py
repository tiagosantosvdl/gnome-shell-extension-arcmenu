"""ArcMenu refers to itself and to Dash to Panel by their current UUIDs."""
import json
from pathlib import Path
import re
import unittest

ROOT = Path(__file__).resolve().parents[1]
OWN = "arcmenu@tiagosantosvdl.github.io"
DASH_TO_PANEL = "dash-to-panel@tiagosantosvdl.github.io"


class UuidReferencesTest(unittest.TestCase):
    def test_metadata_uuid(self):
        self.assertEqual(json.loads((ROOT / "metadata.json").read_text())["uuid"], OWN)

    def test_dash_to_panel_lookup_uses_its_current_uuid(self):
        constants = (ROOT / "src/constants.js").read_text()
        self.assertIn(f"export const DASH_TO_PANEL_UUID = '{DASH_TO_PANEL}';", constants)

    def test_settings_shortcut_opens_this_extension(self):
        constants = (ROOT / "src/constants.js").read_text()
        schema = (ROOT / "schemas/org.gnome.shell.extensions.arcmenu.gschema.xml").read_text()
        self.assertIn(f"ARCMENU_SETTINGS: 'gnome-extensions prefs {OWN}',", constants)
        self.assertIn(f"'id': 'gnome-extensions prefs {OWN}'", schema)

    def test_no_former_uuids_remain(self):
        sources = [*(ROOT / "src").rglob("*.js"), *(ROOT / "schemas").glob("*.xml"), ROOT / "Makefile"]
        for path in sources:
            with self.subTest(path=path.relative_to(ROOT)):
                self.assertIsNone(re.search(r"@tiagosantosvdl\.github\.com|@arcmenu\.com|@jderose9", path.read_text()))


if __name__ == "__main__":
    unittest.main()

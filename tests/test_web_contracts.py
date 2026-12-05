import ast
import os
import re
import unittest
import xml.etree.ElementTree as ET
from pathlib import Path
from unittest.mock import MagicMock, patch

import web_ui

ROOT = Path(__file__).resolve().parent.parent


class TestWebAndRepoContracts(unittest.TestCase):
    def test_python_modules_zero_duplicates_and_no_bare_except(self):
        py_files = [
            "main.py",
            "web_ui.py",
            "network_inspector.py",
            "reconnect_watchdog.py",
            "tool_installer.py",
            "device_profiles.py",
            "macros.py",
            "action_recorder.py",
            "build_exe.py",
        ]
        for rel in py_files:
            src = (ROOT / rel).read_text(encoding="utf-8")
            tree = ast.parse(src, filename=rel)
            for node in ast.walk(tree):
                if isinstance(node, ast.ClassDef):
                    seen = set()
                    for item in node.body:
                        if isinstance(item, (ast.FunctionDef, ast.AsyncFunctionDef)):
                            self.assertNotIn(item.name, seen, f"Duplicate {node.name}.{item.name} in {rel}")
                            seen.add(item.name)
                if isinstance(node, ast.ExceptHandler):
                    self.assertIsNotNone(node.type, f"Bare except found in {rel}:{node.lineno}")

    def test_adb_web_api_pywebview_com_safety(self):
        api = web_ui.ADBWebAPI()
        pub_non_callable = [k for k in dir(api) if not k.startswith("_") and not callable(getattr(api, k))]
        self.assertEqual(pub_non_callable, [], f"Public non-callable attrs break PyWebView: {pub_non_callable}")

    def test_app_settings_sanitization_bounds(self):
        clean = web_ui.AppSettingsStore.sanitize(
            {
                "theme": "invalid_theme_xyz",
                "toast_ms": 50,
                "adb_timeout": 9999,
                "hover_preview_delay_ms": -50,
                "compact_ui": 1,
            }
        )
        self.assertEqual(clean["theme"], "emerald")
        self.assertGreaterEqual(clean["toast_ms"], 1000)
        self.assertLessEqual(clean["adb_timeout"], 300)
        self.assertGreaterEqual(clean["hover_preview_delay_ms"], 100)
        self.assertIs(clean["compact_ui"], True)

    def test_frontend_html_js_api_contract(self):
        html = (ROOT / "web_assets" / "index.html").read_text(encoding="utf-8")
        js = (ROOT / "web_assets" / "app.js").read_text(encoding="utf-8")

        ids = re.findall(r'\bid="([^"]+)"', html)
        dup_ids = [x for x in set(ids) if ids.count(x) > 1]
        self.assertEqual(dup_ids, [], f"Duplicate HTML IDs: {dup_ids}")

        id_set = set(ids)
        dom_refs = set(re.findall(r'getElementById\(\s*"([^"]+)"\s*\)', js))
        missing_dom = sorted(x for x in dom_refs if x not in id_set and not x.startswith("dev-") and not x.startswith("page-"))
        self.assertEqual(missing_dom, [], f"app.js references missing HTML IDs: {missing_dom}")

        api = web_ui.ADBWebAPI()
        called_apis = sorted(set(re.findall(r'callApi\(\s*"([A-Za-z0-9_]+)"', js)))
        missing_apis = [m for m in called_apis if not callable(getattr(api, m, None))]
        self.assertEqual(missing_apis, [], f"app.js calls missing ADBWebAPI methods: {missing_apis}")

    def test_android_companion_manifest_and_kotlin_balance(self):
        manifest = ROOT / "android_companion" / "app" / "src" / "main" / "AndroidManifest.xml"
        ET.parse(manifest)
        kt_dir = ROOT / "android_companion" / "app" / "src" / "main" / "java"
        kt_files = sorted(kt_dir.rglob("*.kt"))
        self.assertGreaterEqual(len(kt_files), 6)
        for kf in kt_files:
            src = kf.read_text(encoding="utf-8")
            clean = re.sub(r'"(?:\\.|[^"\\])*"', '""', src)
            clean = re.sub(r"//.*", "", clean)
            clean = re.sub(r"/\*.*?\*/", "", clean, flags=re.S)
            self.assertEqual(clean.count("{"), clean.count("}"), f"Unbalanced braces in {kf.name}")
            self.assertEqual(clean.count("("), clean.count(")"), f"Unbalanced parens in {kf.name}")

    def test_long_mkv_and_phone_audio_recorders_and_graceful_stop(self):
        api = web_ui.ADBWebAPI()
        fake_adb = MagicMock()
        fake_adb.serial = "TEST_DEV"
        fake_adb.shell.return_value = "34"

        captured_calls = []

        def fake_spawn(args, title, **kwargs):
            captured_calls.append((args, title))
            return {"ok": True, "data": " ".join(args), "message": title}

        with patch.object(api, "_pinned_adb", return_value=fake_adb), patch.object(
            api, "_spawn_scrcpy", side_effect=fake_spawn
        ):
            r_long = api.scrcpy_record_long(silent_pc=True)
            r_aud = api.scrcpy_record_phone_audio(silent_pc=True)

        self.assertTrue(r_long["ok"])
        self.assertTrue(r_aud["ok"])
        long_args = captured_calls[0][0]
        aud_args = captured_calls[1][0]
        # On SDK 34 (Android 14), Auto mode picks playback + audio-dup + AAC for MKV
        self.assertIn("--audio-source=playback", long_args)
        self.assertIn("--audio-dup", long_args)
        self.assertIn("--audio-codec=aac", long_args)
        self.assertTrue(any(a.endswith(".mkv") for a in long_args))
        self.assertIn("--no-video", aud_args)
        self.assertIn("--audio-source=playback", aud_args)
        self.assertIn("--no-audio-playback", aud_args)
        self.assertTrue(any(a.endswith(".opus") for a in aud_args))


if __name__ == "__main__":
    unittest.main()

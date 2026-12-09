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

    def test_background_camera_snapshot_api_and_png_save(self):
        import base64
        import shutil
        import tempfile

        api = web_ui.ADBWebAPI()
        # 1a. Android 11 (API 30) WITHOUT Companion installed returns helpful Companion v2.1.0 error
        old_adb_no_comp = MagicMock()
        old_adb_no_comp.serial = "SM_A125F_NO_COMP"
        old_adb_no_comp.shell.side_effect = ["30", ""]
        with patch.object(api, "_pinned_adb", return_value=old_adb_no_comp):
            r_no_comp = api.capture_camera_snapshot("back")
        self.assertFalse(r_no_comp["ok"])
        self.assertIn("Companion v2.1.0", r_no_comp["error"])

        # 1b. Android 11 (API 30, e.g. SM-A125F) WITH Companion installed uses CameraCaptureService + JPEG pull
        tmp_dir_comp = tempfile.mkdtemp(prefix="adbpro_comp_cam_test_")
        try:
            old_adb_comp = MagicMock()
            old_adb_comp.serial = "SM_A125F"
            shell_cmds = []

            def fake_comp_shell(cmd, **kw):
                shell_cmds.append(cmd)
                if "ro.build.version.sdk" in cmd:
                    return "30"
                if cmd.startswith("pm path "):
                    return "package:/data/app/com.adbcontrol.companion/base.apk"
                if "am start-foreground-service" in cmd:
                    return "Starting service: Intent { cmp=com.adbcontrol.companion/.CameraCaptureService }"
                if "echo DONE" in cmd:
                    return "DONE"
                return ""

            def fake_comp_pull(remote, local):
                with open(local, "wb") as f:
                    f.write(b"\xff\xd8\xff\xe0" + b"\x11" * 1024 + b"\xff\xd9")

            old_adb_comp.shell.side_effect = fake_comp_shell
            old_adb_comp.pull.side_effect = fake_comp_pull

            with patch.object(api, "_pinned_adb", return_value=old_adb_comp), patch.object(
                api, "_save_root", return_value=tmp_dir_comp
            ):
                r_comp = api.capture_camera_snapshot("back")

            self.assertTrue(r_comp["ok"], r_comp.get("error"))
            self.assertEqual(r_comp["data"]["engine"], "companion_camera2")
            self.assertEqual(r_comp["data"]["mime"], "image/jpeg")
            self.assertTrue(r_comp["data"]["image_b64"])
            self.assertTrue(os.path.exists(r_comp["data"]["saved_path"]))
            self.assertTrue(any("pm grant com.adbcontrol.companion android.permission.CAMERA" in c for c in shell_cmds))
            self.assertTrue(any("com.adbcontrol.companion/.CameraCaptureService" in c for c in shell_cmds))
        finally:
            shutil.rmtree(tmp_dir_comp, ignore_errors=True)

        # 2. Android 14 (API 34) builds exact --video-source=camera --no-window --time-limit=2 command
        new_adb = MagicMock()
        new_adb.serial = "NEW_DEV"
        new_adb.shell.return_value = "34"
        seen_cmd = []

        def fake_run(cmd, **kw):
            seen_cmd.extend(cmd)
            rec_idx = cmd.index("--record") + 1
            with open(cmd[rec_idx], "wb") as f:
                f.write(b"\x00\x00\x00\x18ftypmp42" + b"0" * 2048)
            m = MagicMock()
            m.returncode = 0
            m.stdout = ""
            m.stderr = ""
            return m

        with patch.object(api, "_pinned_adb", return_value=new_adb), patch(
            "web_ui.subprocess.run", side_effect=fake_run
        ):
            r_ok = api.capture_camera_snapshot("front", "1280x720")
        self.assertTrue(r_ok["ok"])
        self.assertIn("--video-source=camera", seen_cmd)
        self.assertIn("--camera-facing=front", seen_cmd)
        self.assertIn("--no-window", seen_cmd)
        self.assertIn("--time-limit=2", seen_cmd)
        self.assertTrue(r_ok["data"]["video_b64"])

        # 3. save_camera_snapshot_png writes valid PNG cleanly
        tmp_dir = tempfile.mkdtemp(prefix="adbpro_cam_test_")
        try:
            png_bytes = b"\x89PNG\r\n\x1a\n" + b"\x00" * 32
            data_url = "data:image/png;base64," + base64.b64encode(png_bytes).decode("ascii")
            with patch.object(api, "_save_root", return_value=tmp_dir):
                saved = api.save_camera_snapshot_png(data_url, "cam_front_test.png")
            self.assertTrue(saved["ok"])
            self.assertTrue(os.path.exists(saved["data"]["path"]))
        finally:
            shutil.rmtree(tmp_dir, ignore_errors=True)


if __name__ == "__main__":
    unittest.main()

import unittest
from unittest.mock import patch

from main import ADB, ADBError


class TestADBCore(unittest.TestCase):
    def test_safe_rm_blocks_critical_paths(self):
        for bad in ("/", "/system", "/data", "/vendor", "/sdcard", "/storage/emulated/0", ""):
            with self.assertRaises(ADBError):
                ADB._assert_safe_rm_path(bad)
        # Normal user file must pass
        ADB._assert_safe_rm_path("/sdcard/Download/test_file.txt")
        ADB._assert_safe_rm_path("/data/local/tmp/sample.bin")

    def test_normalize_port_spec_variants(self):
        self.assertEqual(ADB._normalize_port_spec("8000"), "tcp:8000")
        self.assertEqual(ADB._normalize_port_spec(":5173"), "tcp:5173")
        self.assertEqual(ADB._normalize_port_spec("TCP:3000"), "tcp:3000")
        self.assertEqual(ADB._normalize_port_spec("http://localhost:8080/api"), "tcp:8080")
        self.assertEqual(ADB._normalize_port_spec("https://127.0.0.1:8443/"), "tcp:8443")
        self.assertEqual(ADB._normalize_port_spec("localabstract:scrcpy"), "localabstract:scrcpy")

        for invalid in ("", "0", "70000", "tcp:0", "tcp:99999"):
            with self.assertRaises(ADBError):
                ADB._normalize_port_spec(invalid)

    def test_arm64_evgrab_elf_structure(self):
        elf = ADB._build_arm64_evgrab_elf()
        self.assertIsInstance(elf, bytes)
        self.assertGreaterEqual(len(elf), 200)
        self.assertEqual(elf[:4], b"\x7fELF")
        self.assertEqual(elf[4], 2)  # 64-bit
        self.assertEqual(elf[5], 1)  # Little-endian
        self.assertEqual(int.from_bytes(elf[18:20], "little"), 183)  # EM_AARCH64

    def test_list_port_rules_multi_device_filter(self):
        adb = ADB(serial="192.168.0.105:5555")
        fwd_out = (
            "192.168.0.105:5555 tcp:9001 tcp:9001\n"
            "OTHER_DEV tcp:9002 tcp:9002\n"
        )
        rev_out = "host-11 tcp:8080 tcp:8080\n"

        def fake_run(args, **kwargs):
            if args == ["forward", "--list"]:
                return fwd_out
            if args == ["reverse", "--list"]:
                return rev_out
            return ""

        with patch.object(adb, "run", side_effect=fake_run), patch.object(
            ADB, "_probe_pc_tcp", return_value={"ipv4": True, "ipv6": False}
        ):
            res = adb.list_port_rules()
        self.assertEqual(len(res["forwards"]), 1)
        self.assertEqual(res["forwards"][0]["local"], "tcp:9001")
        self.assertEqual(res["forwards"][0]["open_on"], "pc")
        self.assertEqual(len(res["reverses"]), 1)
        self.assertEqual(res["reverses"][0]["phone_spec"], "tcp:8080")
        self.assertEqual(res["reverses"][0]["open_on"], "phone")
        self.assertEqual(res["reverses"][0]["status"], "listening")

    def test_search_files_filtering_and_dedup(self):
        adb = ADB(serial="TEST")
        fake_find = (
            "/sdcard/DCIM/photo1.jpg\n"
            "/sdcard/DCIM/photo1.jpg\n"
            "/sdcard/Download/app.apk\n"
            "/sdcard/Documents/report.pdf\n"
        )
        with patch.object(adb, "shell", return_value=fake_find):
            imgs = adb.search_files("photo", "/sdcard", file_type="image")
            apks = adb.search_files("", "/sdcard", file_type="apk")
        self.assertEqual(len(imgs), 1)
        self.assertEqual(imgs[0]["name"], "photo1.jpg")
        self.assertEqual(imgs[0]["parent_dir"], "/sdcard/DCIM")
        self.assertEqual(len(apks), 1)
        self.assertEqual(apks[0]["ext"], ".apk")

    def test_get_app_uid_pm_and_fallback(self):
        adb = ADB(serial="TEST")
        with patch.object(adb, "shell", return_value="package:com.demo.app uid:10245\n"):
            self.assertEqual(adb.get_app_uid("com.demo.app"), 10245)

        with patch.object(adb, "shell", side_effect=["", "Package [com.demo.app]\n  userId=10311\n"]):
            self.assertEqual(adb.get_app_uid("com.demo.app"), 10311)

        with patch.object(adb, "shell", return_value=""):
            with self.assertRaises(ADBError):
                adb.get_app_uid("com.missing.app")

    def test_root_uid_redirect_and_cleanup_commands(self):
        adb = ADB(serial="TEST")
        seen_cmds = []
        with patch.object(adb, "has_root", return_value=True), patch.object(
            adb, "root_shell", side_effect=lambda cmd, **kw: seen_cmds.append(cmd) or "OK"
        ):
            adb.setup_root_uid_redirect(10208, 8888, block_quic=True)
            adb.clear_root_uid_redirect()
        self.assertTrue(any("ADBPRO_CAP" in c and "--uid-owner 10208" in c and "--to-ports 8888" in c for c in seen_cmds))
        self.assertTrue(any("ADBPRO_QUIC" in c for c in seen_cmds))
        self.assertTrue(any("-X ADBPRO_CAP" in c for c in seen_cmds))

    def test_per_app_firewall_root_nonroot_and_safety_guard(self):
        adb = ADB(serial="TEST")
        # Core ADB / Companion package must be protected from accidental lockout
        with patch.object(adb, "get_app_uid", return_value=2000):
            with self.assertRaises(ADBError):
                adb.set_app_internet_blocked("com.android.shell", True)
        with patch.object(adb, "get_app_uid", return_value=10500):
            with self.assertRaises(ADBError):
                adb.set_app_internet_blocked("com.adbcontrol.companion", True)

        # Root mode applies isolated ADBPRO_FW iptables + ip6tables rules
        root_cmds = []

        def fake_root_shell(cmd, **kw):
            root_cmds.append(cmd)
            return "__FW_OK__\n-A ADBPRO_FW -m owner --uid-owner 10245 -j REJECT\n"

        with patch.object(adb, "has_root", return_value=True), patch.object(
            adb, "get_app_uid", return_value=10245
        ), patch.object(adb, "root_shell", side_effect=fake_root_shell), patch.object(
            adb, "shell", return_value="package:com.demo.net uid:10245\n"
        ):
            res = adb.set_app_internet_blocked("com.demo.net", True)
        self.assertEqual(res["mode"], "root")
        self.assertIn("com.demo.net", res["packages"])
        self.assertTrue(any("ADBPRO_FW" in c and "--uid-owner 10245" in c for c in root_cmds))

        # Non-Root mode falls back cleanly to Android cmd netpolicy
        shell_cmds = []

        def fake_shell(cmd, **kw):
            shell_cmds.append(cmd)
            if "list restrict-background-blacklist" in cmd:
                return "Restrict background blacklisted UIDs: 10300\n"
            if "pm list packages -U" in cmd:
                return "package:com.demo.bg uid:10300\n"
            return ""

        with patch.object(adb, "has_root", return_value=False), patch.object(
            adb, "get_app_uid", return_value=10300
        ), patch.object(adb, "shell", side_effect=fake_shell):
            res_nr = adb.set_app_internet_blocked("com.demo.bg", True)
        self.assertEqual(res_nr["mode"], "non_root")
        self.assertIn("com.demo.bg", res_nr["packages"])
        self.assertTrue(any("cmd netpolicy add restrict-background-blacklist 10300" in c for c in shell_cmds))

    def test_clear_app_cache_and_clear_data(self):
        adb = ADB(serial="TEST")
        # Path-traversal / malformed package rejected
        for bad_pkg in ("", "../etc", "com.bad;rm -rf /", "singleword"):
            with self.assertRaises(ADBError):
                adb.clear_app_cache(bad_pkg)
            with self.assertRaises(ADBError):
                adb.clear_data(bad_pkg)

        # Root clear_app_cache reports freed space
        with patch.object(adb, "has_root", return_value=True), patch.object(
            adb, "shell", return_value="__CACHE_OK__:4096:1024\n"
        ):
            r_root = adb.clear_app_cache("com.demo.app")
        self.assertEqual(r_root["mode"], "root")
        self.assertEqual(r_root["freed_kb"], 3072)
        self.assertEqual(r_root["freed_human"], "3.00 MB")

        # Non-Root Android 13+ native pm clear --cache-only
        with patch.object(adb, "has_root", return_value=False), patch.object(
            adb, "shell", return_value="Success\n"
        ):
            r_pm = adb.clear_app_cache("com.demo.app")
        self.assertEqual(r_pm["mode"], "pm_cache_only")

        # clear_data verifies Success output
        with patch.object(adb, "shell", return_value="Success"):
            self.assertEqual(adb.clear_data("com.demo.app"), "Success")
        with patch.object(adb, "shell", return_value="Failed"):
            with self.assertRaises(ADBError):
                adb.clear_data("com.demo.app")


if __name__ == "__main__":
    unittest.main()

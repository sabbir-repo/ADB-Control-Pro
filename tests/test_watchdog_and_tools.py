import os
import shutil
import tempfile
import unittest
import zipfile

from device_profiles import DeviceProfileStore, DeviceSimStore, _resolve_swipe_coords
from macros import MacroStore
from main import ADB
from reconnect_watchdog import AutoReconnectWatchdog, _extract_ipv4_from_mdns
from tool_installer import _safe_extract_zip, build_scrcpy_env


class _DummyMdnsInfo:
    def __init__(self, addrs):
        self._addrs = addrs
        self.addresses = []

    def parsed_addresses(self, version=None):
        if version is not None and "V4" in str(version):
            return [a for a in self._addrs if ":" not in a]
        return list(self._addrs)


class TestWatchdogToolsAndStores(unittest.TestCase):
    def setUp(self):
        self.tmp_dir = tempfile.mkdtemp(prefix="adbpro_unit_misc_")

    def tearDown(self):
        shutil.rmtree(self.tmp_dir, ignore_errors=True)

    def test_mdns_ipv4_extraction_skips_ipv6(self):
        info = _DummyMdnsInfo(["fe80::1234:5678", "192.168.0.105"])
        self.assertEqual(_extract_ipv4_from_mdns(info), "192.168.0.105")
        self.assertIsNone(_extract_ipv4_from_mdns(_DummyMdnsInfo(["fe80::1"])))

    def test_watchdog_multi_device_state_and_manual_disconnect(self):
        st_path = os.path.join(self.tmp_dir, "reconnect_state.json")
        wd = AutoReconnectWatchdog(ADB(), state_path=st_path)
        wd.remember_device("192.168.0.105:5555", model="SM-A125F")
        wd.remember_device("192.168.0.102:44321", model="TECNO KL4")

        wd2 = AutoReconnectWatchdog(ADB(), state_path=st_path)
        devs = wd2.state.get("devices", {})
        self.assertIn("192.168.0.105", devs)
        self.assertIn("192.168.0.102", devs)
        self.assertEqual(devs["192.168.0.105"]["model"], "SM-A125F")

        wd2.mark_manual_disconnect("192.168.0.105:5555")
        self.assertFalse(wd2._can_attempt_ip("192.168.0.105"))
        wd2.clear_manual_disconnect("192.168.0.105:5555")
        self.assertTrue(wd2._can_attempt_ip("192.168.0.105"))

    def test_tool_installer_zip_slip_blocked(self):
        bad_zip = os.path.join(self.tmp_dir, "evil.zip")
        with zipfile.ZipFile(bad_zip, "w") as zf:
            zf.writestr("../../escaped.txt", "pwned")
        out_dir = os.path.join(self.tmp_dir, "out")
        os.makedirs(out_dir, exist_ok=True)
        with self.assertRaises(RuntimeError):
            _safe_extract_zip(bad_zip, out_dir)

    def test_build_scrcpy_env_sets_adb(self):
        fake_adb = os.path.join(self.tmp_dir, "adb.exe")
        with open(fake_adb, "wb") as f:
            f.write(b"MZ")
        env = build_scrcpy_env(fake_adb)
        self.assertEqual(env.get("ADB"), fake_adb)

    def test_device_profile_and_sim_stores(self):
        p_path = os.path.join(self.tmp_dir, "profiles.json")
        store = DeviceProfileStore(p_path)
        store.upsert("fp/demo/1", {"name": "Demo Phone", "lock_type": "PIN", "unlock_value": "1234"})
        reloaded = DeviceProfileStore(p_path).get("fp/demo/1")
        self.assertIsNotNone(reloaded)
        self.assertEqual(reloaded["name"], "Demo Phone")

        sim_path = os.path.join(self.tmp_dir, "sims.json")
        s_store = DeviceSimStore(sim_path)
        s_store.set_slot_number("fp/demo/1", 1, "+8801700000000")
        self.assertEqual(DeviceSimStore(sim_path).get_for_device("fp/demo/1").get("1"), "+8801700000000")

        x1, y1, x2, y2 = _resolve_swipe_coords(ADB(), "540,1800,540,500")
        self.assertEqual((x1, y1, x2, y2), (540, 1800, 540, 500))

    def test_macro_store_persistence(self):
        m_path = os.path.join(self.tmp_dir, "macros.json")
        ms = MacroStore(m_path)
        ms.set_macro("TestFlow", [{"action": "wake", "arg": ""}, {"action": "wait", "arg": "0.5"}])
        self.assertIn("TestFlow", MacroStore(m_path).names())
        ms.delete_macro("TestFlow")
        self.assertNotIn("TestFlow", MacroStore(m_path).names())


if __name__ == "__main__":
    unittest.main()

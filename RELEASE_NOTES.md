# ⚡ ADB Control Pro `v1.1.1` — Recording, Graceful Stop & Companion `v2.0.1` Update

This release upgrades long-duration video/audio recording, adds graceful `scrcpy` file finalization, fixes ADB stderr error reporting & APK signature upgrades, and bundles both the **Windows Standalone `.exe`** and **Android Companion `v2.0.1` `.apk`** right in Release Assets!

## ✨ What's New in `v1.1.1`

- **⏹️ Graceful `scrcpy` Stop (`Safe Stop`):** 3-stage shutdown (`WM_CLOSE` → `CTRL_BREAK_EVENT` → 3s disk-flush wait → fallback force kill) so `.mp4`, `.mkv`, and `.opus` recordings finalize cleanly without corruption.
- **🎬 Unlimited Long Screen Rec (MKV) + 🔊 Phone Audio Only (.opus):**
  - Compact 720p / 30fps / 2M crash-proof `.mkv` with **AAC (`--audio-codec=aac`)** for full Windows Media Player & VLC compatibility.
  - Smart **Android 13+ `--audio-source=playback --audio-dup`** (captures internal audio while keeping phone speaker active) + full Audio Source dropdown (`Auto`, `Playback+Speaker`, `Output Only`, `Voice Call`, `Microphone`, `No Audio`) and 1-click **📂 Recordings** folder launcher.
- **📱 Android Companion `v2.0.1` (Attached as APK Asset!):**
  - **👑 Root Fixed Port `5555` Auto-Heal** + 1-Tap Root Full Setup + 15s Magisk prompt timeout + `/system/bin/su` direct resolver.
  - **Anti-Kill Persistence:** `WifiLock` + `WakeLock`, Exact Alarm revive, `onDestroy()` self-revive, and directed subnet UDP broadcast.
- **🔧 Reliability Fixes:**
  - `ADB.run()` & `ADB.run_global()` now preserve both `stdout` and `stderr` on failure (no more swallowed `INSTALL_FAILED_*` errors).
  - `install_companion_apk()` automatically handles `INSTALL_FAILED_UPDATE_INCOMPATIBLE` / signature mismatch by cleanly replacing old debug builds.
- **🧪 Automated Test Suite:** 24/24 unit, proxy, and full-stack contract tests passing in ~1.2s.

## 🚀 Quick Start
1. **Windows PC:** Download **`ADBControlPro_v1.1.1.exe`** from **Assets** below and double-click to run (no Python required).
2. **Android Phone (Optional Auto-Reconnect):** Download **`ADBControlCompanion_v2.0.1.apk`** from **Assets** below and install on your phone.

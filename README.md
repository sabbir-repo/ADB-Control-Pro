# ⚡ ADB Control Pro `v1.1.1`

[![Version](https://img.shields.io/badge/version-1.1.1-10b981.svg?style=for-the-badge)](https://github.com/sabbir-repo/ADB-Control-Pro/releases/latest)
[![License: GPL v3](https://img.shields.io/badge/License-GPLv3-blue.svg?style=for-the-badge)](LICENSE)
[![Platform](https://img.shields.io/badge/Platform-Windows%2010%2F11-0078D6.svg?style=for-the-badge)](https://github.com/sabbir-repo/ADB-Control-Pro/releases/latest)
[![Python](https://img.shields.io/badge/Python-3.10%2B-3776AB.svg?style=for-the-badge)](requirements.txt)

**ADB Control Pro** is an open-source, modern glassmorphism desktop suite for controlling Android smartphones over USB and Wi-Fi using **ADB** and **scrcpy** — featuring a built-in official ADB/scrcpy auto-installer, multi-device isolation, auto-reconnect watchdog + Android Companion v2.0, Total Silent Screen-Off Mirroring with Root Physical Touch Lock, Pro File Explorer with Deep Global Search & Phone-to-Phone Beam, ADB Port Forward/Reverse Manager, App Network Request Capture (HTTP/HTTPS Inspector), Visual UI Inspector, and Root (`su`) superpowers.

Developed by **[Sabbir Ahmmed](https://github.com/sabbir-repo)**

---

## 📥 Download Standalone Windows EXE (No Python Required)

> **[⬇️ Download `ADBControlPro_v1.1.1.exe` & Companion APK (GitHub Releases)](https://github.com/sabbir-repo/ADB-Control-Pro/releases/latest)**

Just double-click `ADBControlPro_v1.1.1.exe` on Windows 10/11! Missing **ADB** or **scrcpy**? The app automatically detects them and lets you **download & install official Platform Tools and scrcpy in 1 click** right from the built-in Settings Hub (no admin privileges required).

---

## ✨ Key Features (9 Focused Workspaces)

### 1. 🎮 Remote & Quick Controls
- **1-Click Smart Unlock** with live lock-screen state detection (never types PINs into open apps if already unlocked).
- **Hardware & System Keys**, Unicode text input, URL launcher, exact `(X, Y)` tap, and bidirectional PC ↔ Phone clipboard sync.
- **📱 SIM & Phone Number(s):** Detects active SIM slots/carriers, 1-click Copy in both the Home card and Top HUD pill, carrier USSD quick-dial (`*511#`, `*2#`, `*551#`), and per-device persistent saved numbers.
- **System Toggles:** Mobile Data, Bluetooth, Location, Brightness, Screen Timeout, **Flashlight** (instant hardware sysfs toggle on Rooted phones, Quick Settings fallback on non-root), plus **Airplane Mode** & **Hotspot** toggles.

### 2. 📶 Connections, Watchdog & Android Companion `v2.0.0`
- **Multi-Device Safe:** Seamlessly manage multiple USB and Wi-Fi phones simultaneously with pinned-serial isolation.
- **🛡️ Auto-Reconnect Watchdog:** Weak-Wi-Fi resilient heartbeat, zombie `offline` socket cleanup, **active IPv4 mDNS + LAN UDP Beacon + Port `5555` parallel scanner**, and live Wi-Fi RSSI (`dBm`) HUD signal indicator.
- **Android 11+ Wireless QR Pairing** & 1-click USB → Fixed TCP/IP `5555`.
- **Android Companion App `v2.0.0` (`android_companion/`):**
  - **👑 Root Fixed Port `5555` Auto-Heal** (`persist.adb.tcp.port=5555`) + 1-Tap Root Full Setup (self-grants permissions, Doze whitelist, disables Wi-Fi power-save).
  - **Anti-Kill Persistence:** `WifiLock` + `Partial WakeLock`, Exact Alarm revive, `onDestroy()` self-revive, directed subnet UDP broadcast, and `QUICKBOOT_POWERON` / Charger triggers.

### 3. 🖥️ Screen Mirroring, Camera, Mic & Capture
- **Total Silent Screen-Off Mirroring Studio (`-S`):** Mutes both PC (`--no-audio`) and Phone volumes/DND with automatic crash-safe volume restore on exit, plus full controls for Resolution (`360p` → `Original`), FPS (`15`–`120`), Bitrate (`500K`–`16M`), Audio, H.264/H.265, Stay Awake, Lock on Close, Always on Top, and Read-Only.
- **🔒 Physical Phone Touch Lock (`👑 Root`):** Optional checkbox that grabs the phone's physical touchscreen via an in-memory 260-byte AArch64 `EVIOCGRAB` ELF (works under `SELinux: Enforcing`) so only PC mouse/keyboard inputs work while mirroring — auto-releases instantly on exit or disconnect.
- **Background Camera** (Android 12+ Back/Front camera), **🎙️ Live Mic Listen / Recording** (Android 11+), Virtual Display (app-in-window), Multi-Device Mirroring, and Auto-Copy Screenshots.

### 4. 📁 Pro File Explorer, Deep Search & Phone-to-Phone Beam
- **Dynamic Clean UI:** Contextual selection bar glides in when items are selected; clickable breadcrumbs, Back/Forward history, 6 sort modes (default **Latest Modified First**), Copy (`Ctrl+C`), Cut (`Ctrl+X`), Paste (`Ctrl+V`), Duplicate, Rename (`F2`), New File, built-in **Text/Config Editor**, Properties, and Right-Click Context Menu.
- **🔎 Deep Global File Search:** Recursive `find` across `/sdcard`, current folder, or `/` Root with file-type filters (`image`, `video`, `audio`, `doc`, `apk`) and 1-click Jump / Download / Beam.
- **⚡ Phone-to-Phone Direct File Beam:** Transfer selected files/folders directly from Phone A → Phone B with live progress bar, cancel support, and optional `.apk` auto-install on the target phone.
- **Live Transfer Progress Bar + Hover Image Preview + Drag & Drop** + **👑 Root Mode** with Smart Root Fallback & destructive-path safety blocklist.

### 5. 📦 Apps, Bloatware Freezer & Permissions
- Filter by **Launcher Apps**, **User Installed**, **System / Bloatware**, or **❄️ Frozen / Disabled** with live status badges.
- **❄️ Pro App Freezer:** 1-click Freeze / Unfreeze bloatware apps (with critical Android package safety guard).
- Launch, Force Stop, APK Backup, Batch APK Install, Clear Data, Uninstall, and Runtime Permission Grant/Revoke.

### 6. 💬 Comms — Notifications, SMS/OTP & Calls
- Live Notification viewer with 1-click copy.
- **SMS & Auto-OTP Extractor** and **Call Logs + Quick Dialer** — automatically falls back to **👑 Root (`su`) + built-in SQLite reader** (`mmssms.db`, `calllog.db`, `telephony.db`) on rooted devices.

### 7. 🤖 Automation Studio — Macro, Recorder & Visual UI Inspector
- **Physical Action Recorder** (Fast Gesture, Smart UI Element, and Direct Activity modes) + Loop Sequencer.
- **🎯 Visual Live UI Inspector:** Interactive screenshot overlay with hover/click XML bounds inspection, live tap, and 1-click Smart/Coordinate Macro step picker.

### 8. 🔧 Monitor, Dev Tools, Port Manager & Network Capture
- **🔋 Live Battery Health, Wattage (`W`), Current (`mA`), Voltage (`V`), Temp (`°C`) & Real-Time SVG Graph.**
- **💻 Custom ADB & `👑 Root (su)` Shell**, Root Diagnostics, and Snapshot/Live Logcat Streamer.
- **🌐 ADB Port Forward & Reverse Manager:** Dynamic Phone ↔ PC labels, Quick Dev Presets (`:3000`, `:5173`, `:8000`, `:8080`, `:8081`), live server & IPv6-only status probe, 1-click `🧪 Test`, and `📱 Open Phone` / `💻 Open PC`.
- **🕵️ App Network Request Capture (HTTP / HTTPS Inspector):** Built-in local debugging proxy (`network_inspector.py`) with RFC 5280 Dev CA, **👑 Root Per-App `iptables --uid-owner` isolation**, 1-click zero-reboot System CA mount, DevTools Request/Response/Pretty JSON/Headers viewer, Copy as cURL, and JSON export.
- **🔑 Per-Device Unlock Profiles** keyed by `ro.build.fingerprint` (PIN, Password, Pattern, Custom Shell).

### 9. ⚙️ Persistent Settings Hub & Built-in Tool Installer
- **29 persisted preferences** (`app_settings.json`): Themes, Compact UI, Start Page, Console behavior, Toast duration, ADB timeout, Telemetry interval, Watchdog & Screen-Off defaults, Hover preview tuning, Export/Import JSON.
- **⚡ 1-Click Official ADB & scrcpy Installer (`tool_installer.py`):** Downloads official Google Platform Tools & Genymobile scrcpy directly into `tools/` with live progress, Zip-Slip protection, self-healing global PATH fallback, and 1-click Admin-free Windows User `PATH` registration.

---

## 🚀 Run From Source

```powershell
git clone https://github.com/sabbir-repo/ADB-Control-Pro.git
cd ADB-Control-Pro
python -m venv .venv
.\.venv\Scripts\activate
pip install -r requirements.txt

# Launch Modern Glassmorphism Desktop UI (PyWebView)
python web_ui.py

# Or Legacy Terminal CLI
python main.py
```

---

## 🧪 Run Automated Test Suite

```powershell
python -m unittest discover -s tests -v
```

---

## 🏗️ Build Native Windows EXE (Nuitka)

```powershell
pip install nuitka
python build_exe.py
```
The compiled standalone executable will be generated at `dist_nuitka/ADBControlPro_v1.1.1.exe`.

---

## 🔒 Privacy & Local Data Safety

Sensitive & machine-local files are **strictly excluded via `.gitignore`**:
- `device_profiles.json` (saved unlock PINs/patterns)
- `device_sim_numbers.json` (saved SIM phone numbers)
- `reconnect_state.json`, `app_settings.json`, `macros.json`
- `ca_certs/` (your locally generated Dev CA private key & certificates)
- `tools/`, `screenshots/`, `recordings/`, and `*.apk`

---

## 📜 License

This project is licensed under the **GNU General Public License v3.0 (GPL-3.0)** — see the [LICENSE](LICENSE) file for full details.

Copyright © 2026 **[Sabbir Ahmmed](https://github.com/sabbir-repo)**

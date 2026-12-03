# ⚡ ADB Control Pro `v1.1.0` — Major Feature & Reliability Release

Modern glassmorphism desktop suite for controlling Android phones over USB & Wi-Fi via **ADB** and **scrcpy** — now with built-in tool auto-installer, App Network Request Capture, Port Manager, Phone-to-Phone Beam, Physical Touch Lock, Companion v2.0, and full Automated Test Suite.

## ✨ What's New in `v1.1.0`

- **🕵️ App Network Request Capture (HTTP / HTTPS Inspector):** Built-in local debugging proxy (`network_inspector.py`) with RFC 5280 Dev CA, **👑 Root Per-App `iptables --uid-owner` isolation**, 1-click zero-reboot System CA mount, DevTools Pretty JSON / Headers / cURL viewer, and JSON export.
- **🌐 ADB Port Forward & Reverse Manager:** Dynamic `Phone ↔ PC` labels, Quick Dev Presets (`:3000`, `:5173`, `:8000`, `:8080`, `:8081`), live server & IPv6-only status probe, 1-click `🧪 Test`, and `📱 Open Phone` / `💻 Open PC`.
- **⚡ Phone-to-Phone Direct File Beam:** Transfer files/folders directly from Phone A → Phone B with live progress, cancel support, Smart Root Fallback, and optional `.apk` auto-install.
- **🔎 Deep Global File Search & Pro File Explorer Upgrade:** Recursive search across `/sdcard`, current folder, or `/` Root; default Latest-First sort, Copy/Cut/Paste/Duplicate/Rename, built-in Text Editor, clickable breadcrumbs, Right-Click Context Menu, and contextual Selection Bar.
- **🔒 Physical Phone Touch Lock (`👑 Root`) & Total Silent Screen-Off Mirroring:** In-memory 260-byte AArch64 `EVIOCGRAB` ELF touchscreen lock (works under `SELinux: Enforcing`, crash-safe auto-unlock) + total PC & Phone audio mute with automatic volume restore on exit.
- **⚡ 1-Click Official ADB & scrcpy Auto-Installer + 29-Setting Persistent Hub:** Downloads official Platform Tools & scrcpy directly into `tools/` with Zip-Slip protection, self-healing global PATH fallback, and Admin-free Windows User PATH setup.
- **📱 Android Companion `v2.0.0` (Root Fixed `:5555` + Anti-Kill):** Root auto-5555 persistence, 1-Tap Root Full Setup, `WifiLock` + `WakeLock`, Exact Alarm + `onDestroy()` revive, directed subnet UDP broadcast, and upgraded active IPv4 mDNS Watchdog.
- **🧪 Automated Test Suite (`tests/`):** 23 unit, proxy, and full-stack contract tests passing in ~1.2s.

## 🚀 Quick Start
1. Download **`ADBControlPro_v1.1.0.exe`** from **Assets** below.
2. Double-click to launch (no Python required — missing `adb`/`scrcpy` can be installed in 1 click inside **⚙️ Settings**).
3. Connect your Android phone via USB or Wi-Fi and enjoy!

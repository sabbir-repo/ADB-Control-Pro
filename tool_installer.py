#!/usr/bin/env python3
"""
Built-in Auto-Downloader & Installer for Android Platform Tools (ADB) and scrcpy (Windows).
Uses ONLY Python standard library (`urllib`, `zipfile`, `json`, `shutil`, `winreg`) so it
requires zero extra dependencies and works identically from source or Nuitka native EXE.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import tempfile
import threading
import time
import urllib.error
import urllib.request
import zipfile
from typing import Callable, Dict, List, Optional, Tuple

ADB_WINDOWS_ZIP_URL = "https://dl.google.com/android/repository/platform-tools-latest-windows.zip"
SCRCPY_LATEST_API_URL = "https://api.github.com/repos/Genymobile/scrcpy/releases/latest"
USER_AGENT = "ADB-Control-Pro/1.0.0 (+https://github.com/sabbir-repo/ADB-Control-Pro)"

ProgressCB = Callable[[str, int, int, float, float], None]  # (stage, done_b, total_b, pct, speed_bps)


def _format_bytes(n: float) -> str:
    n = max(0.0, float(n))
    for unit in ("B", "KB", "MB", "GB"):
        if n < 1024.0 or unit == "GB":
            return f"{n:.1f} {unit}" if unit != "B" else f"{int(n)} B"
        n /= 1024.0
    return f"{n:.1f} GB"


def managed_adb_path(base_dir: str) -> str:
    exe = "adb.exe" if os.name == "nt" else "adb"
    return os.path.join(base_dir, "tools", "platform-tools", exe)


def managed_scrcpy_path(base_dir: str) -> str:
    exe = "scrcpy.exe" if os.name == "nt" else "scrcpy"
    return os.path.join(base_dir, "tools", "scrcpy", exe)


def _probe_binary(binary: str, ver_args: List[str]) -> Tuple[bool, str, str]:
    """Checks if a binary is executable and returns (ok, resolved_path, first_version_line)."""
    cand = (binary or "").strip()
    if not cand:
        return False, "", ""
    resolved = cand if os.path.isfile(cand) else (shutil.which(cand) or "")
    if not resolved:
        return False, "", ""
    try:
        out = subprocess.check_output(
            [resolved] + ver_args,
            text=True,
            errors="replace",
            timeout=6,
            creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
        )
        first = next((ln.strip() for ln in (out or "").splitlines() if ln.strip()), "OK")
        return True, resolved, first
    except Exception:
        return False, resolved, ""


def resolve_tool_status(base_dir: str, cfg_adb: str = "adb", cfg_scrcpy: str = "scrcpy") -> Dict[str, dict]:
    """
    Detects availability of ADB and scrcpy in priority order:
      1. Explicit configured path (if user specified a custom file)
      2. App-managed local folder (`<base_dir>/tools/...`)
      3. System PATH (`shutil.which`)
    """
    m_adb = managed_adb_path(base_dir)
    m_scrcpy = managed_scrcpy_path(base_dir)

    adb_candidates: List[Tuple[str, bool]] = []
    if cfg_adb and cfg_adb.lower() not in ("adb", "adb.exe"):
        adb_candidates.append((cfg_adb, os.path.abspath(cfg_adb).lower() == os.path.abspath(m_adb).lower()))
    adb_candidates.append((m_adb, True))
    adb_candidates.append(("adb", False))

    scrcpy_candidates: List[Tuple[str, bool]] = []
    if cfg_scrcpy and cfg_scrcpy.lower() not in ("scrcpy", "scrcpy.exe"):
        scrcpy_candidates.append((cfg_scrcpy, os.path.abspath(cfg_scrcpy).lower() == os.path.abspath(m_scrcpy).lower()))
    scrcpy_candidates.append((m_scrcpy, True))
    scrcpy_candidates.append(("scrcpy", False))

    def _find(cands: List[Tuple[str, bool]], ver_args: List[str]) -> dict:
        for path_cand, is_managed in cands:
            ok, resolved, ver = _probe_binary(path_cand, ver_args)
            if ok:
                return {"installed": True, "path": resolved, "version": ver, "managed": is_managed}
        return {"installed": False, "path": "", "version": "", "managed": False}

    return {
        "adb": _find(adb_candidates, ["version"]),
        "scrcpy": _find(scrcpy_candidates, ["--version"]),
    }


def build_scrcpy_env(adb_binary: str) -> Dict[str, str]:
    """
    Builds a child environment for `scrcpy` that forces `ADB=<exact adb.exe>` so scrcpy
    never conflicts with a different adb version bundled inside its folder or system PATH.
    """
    env = dict(os.environ)
    cand = (adb_binary or "adb").strip()
    resolved = cand if os.path.isfile(cand) else (shutil.which(cand) or "")
    if resolved and os.path.isfile(resolved):
        env["ADB"] = resolved
        adb_dir = os.path.dirname(resolved)
        cur_path = env.get("PATH", "")
        if adb_dir.lower() not in cur_path.lower():
            env["PATH"] = f"{adb_dir}{os.pathsep}{cur_path}"
    return env


def _safe_extract_zip(zip_path: str, dest_dir: str) -> None:
    """Safely extracts a ZIP archive while preventing Zip-Slip directory traversal."""
    real_dest = os.path.realpath(dest_dir)
    os.makedirs(real_dest, exist_ok=True)
    with zipfile.ZipFile(zip_path, "r") as zf:
        for member in zf.infolist():
            target = os.path.realpath(os.path.join(real_dest, member.filename))
            if not (target == real_dest or target.startswith(real_dest + os.sep)):
                raise RuntimeError(f"Unsafe ZIP entry blocked: {member.filename}")
            zf.extract(member, real_dest)


def _download_file(
    url: str,
    dest_path: str,
    stage: str,
    progress_cb: Optional[ProgressCB] = None,
    cancel_ev: Optional[threading.Event] = None,
    timeout: int = 30,
) -> int:
    """Streams a URL to disk with live progress callbacks and instant cancellation."""
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    part_path = dest_path + ".part"
    done = 0
    t0 = time.monotonic()
    last_emit = 0.0
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            total = int(resp.headers.get("Content-Length") or 0)
            with open(part_path, "wb") as f:
                while True:
                    if cancel_ev is not None and cancel_ev.is_set():
                        raise RuntimeError("ডাউনলোড বাতিল (Cancel) করা হয়েছে।")
                    chunk = resp.read(65536)
                    if not chunk:
                        break
                    f.write(chunk)
                    done += len(chunk)
                    now = time.monotonic()
                    if progress_cb and (now - last_emit >= 0.12 or (total and done >= total)):
                        elapsed = max(0.05, now - t0)
                        pct = (done * 100.0 / total) if total > 0 else 0.0
                        progress_cb(stage, done, total, pct, done / elapsed)
                        last_emit = now
        os.replace(part_path, dest_path)
        if progress_cb:
            elapsed = max(0.05, time.monotonic() - t0)
            progress_cb(stage, done, done, 100.0, done / elapsed)
        return done
    except Exception:
        try:
            if os.path.exists(part_path):
                os.remove(part_path)
        except OSError:
            pass
        raise


def _resolve_latest_scrcpy_url() -> Tuple[str, str]:
    """Queries GitHub Releases API for the latest Windows 64-bit scrcpy ZIP download URL."""
    req = urllib.request.Request(
        SCRCPY_LATEST_API_URL,
        headers={
            "User-Agent": USER_AGENT,
            "Accept": "application/vnd.github+json",
        },
    )
    with urllib.request.urlopen(req, timeout=20) as resp:
        payload = json.loads(resp.read().decode("utf-8", errors="replace"))
    tag = str(payload.get("tag_name") or "latest")
    assets = payload.get("assets") or []
    # Prefer win64 zip; fallback to win32 zip
    for pattern in ("win64", "win32"):
        for asset in assets:
            name = str(asset.get("name") or "").lower()
            dl = str(asset.get("browser_download_url") or "")
            if name.endswith(".zip") and pattern in name and dl:
                return dl, tag
    raise RuntimeError("GitHub Releases-এ Windows-এর জন্য scrcpy ZIP অ্যাসেট পাওয়া যায়নি।")


def _stop_process_if_locked(exe_name: str, adb_path_hint: str = "") -> None:
    """Stops running daemon/window cleanly on Windows before replacing managed binaries."""
    if os.name != "nt":
        return
    if exe_name.lower() == "adb.exe":
        if adb_path_hint and os.path.isfile(adb_path_hint):
            try:
                subprocess.run(
                    [adb_path_hint, "kill-server"],
                    capture_output=True,
                    timeout=5,
                    creationflags=subprocess.CREATE_NO_WINDOW,
                )
            except Exception:
                pass
        try:
            subprocess.run(
                ["taskkill", "/IM", "adb.exe", "/F"],
                capture_output=True,
                timeout=5,
                creationflags=subprocess.CREATE_NO_WINDOW,
            )
        except Exception:
            pass
        time.sleep(0.4)
    elif exe_name.lower() == "scrcpy.exe":
        try:
            subprocess.run(
                ["taskkill", "/IM", "scrcpy.exe", "/F"],
                capture_output=True,
                timeout=5,
                creationflags=subprocess.CREATE_NO_WINDOW,
            )
        except Exception:
            pass
        time.sleep(0.3)


def _replace_tree_safe(src_dir: str, dst_dir: str) -> None:
    """Replaces dst_dir with src_dir cleanly on Windows."""
    os.makedirs(os.path.dirname(dst_dir), exist_ok=True)
    backup_dir = dst_dir + f".old_{int(time.time())}"
    moved_old = False
    try:
        if os.path.exists(dst_dir):
            os.replace(dst_dir, backup_dir)
            moved_old = True
        shutil.move(src_dir, dst_dir)
        if moved_old:
            shutil.rmtree(backup_dir, ignore_errors=True)
    except Exception:
        if moved_old and not os.path.exists(dst_dir) and os.path.exists(backup_dir):
            try:
                os.replace(backup_dir, dst_dir)
            except OSError:
                pass
        raise


def install_adb(
    base_dir: str,
    progress_cb: Optional[ProgressCB] = None,
    cancel_ev: Optional[threading.Event] = None,
) -> dict:
    """Downloads & installs official Google Android Platform Tools (`adb.exe`) into `<base_dir>/tools/platform-tools`."""
    if os.name != "nt":
        raise RuntimeError("বিল্ট-ইন অটো-ইনস্টলার বর্তমানে Windows-এর জন্য তৈরি।")

    target_dir = os.path.join(base_dir, "tools", "platform-tools")
    target_exe = managed_adb_path(base_dir)
    os.makedirs(os.path.join(base_dir, "tools"), exist_ok=True)

    with tempfile.TemporaryDirectory(prefix="adb_dl_", dir=os.path.join(base_dir, "tools")) as td:
        zip_file = os.path.join(td, "platform-tools.zip")
        _download_file(ADB_WINDOWS_ZIP_URL, zip_file, "Downloading ADB (Platform Tools)...", progress_cb, cancel_ev)

        if progress_cb:
            progress_cb("Extracting ADB Platform Tools...", 0, 0, 96.0, 0.0)
        extract_dir = os.path.join(td, "ext")
        _safe_extract_zip(zip_file, extract_dir)

        src_pt = os.path.join(extract_dir, "platform-tools")
        if not os.path.isfile(os.path.join(src_pt, "adb.exe")):
            raise RuntimeError("ডাউনলোড করা ZIP ফাইলে adb.exe পাওয়া যায়নি।")

        if os.path.exists(target_exe):
            _stop_process_if_locked("adb.exe", target_exe)
        _replace_tree_safe(src_pt, target_dir)

    ok, resolved, ver = _probe_binary(target_exe, ["version"])
    if not ok:
        raise RuntimeError(f"ADB এক্সট্র্যাক্ট হয়েছে কিন্তু রান করা যায়নি: {target_exe}")
    return {"tool": "adb", "path": resolved, "version": ver}


def install_scrcpy(
    base_dir: str,
    progress_cb: Optional[ProgressCB] = None,
    cancel_ev: Optional[threading.Event] = None,
) -> dict:
    """Downloads & installs the latest official Genymobile scrcpy release into `<base_dir>/tools/scrcpy`."""
    if os.name != "nt":
        raise RuntimeError("বিল্ট-ইন অটো-ইনস্টলার বর্তমানে Windows-এর জন্য তৈরি।")

    if progress_cb:
        progress_cb("Checking latest scrcpy release on GitHub...", 0, 0, 2.0, 0.0)
    dl_url, tag = _resolve_latest_scrcpy_url()

    target_dir = os.path.join(base_dir, "tools", "scrcpy")
    target_exe = managed_scrcpy_path(base_dir)
    os.makedirs(os.path.join(base_dir, "tools"), exist_ok=True)

    with tempfile.TemporaryDirectory(prefix="scrcpy_dl_", dir=os.path.join(base_dir, "tools")) as td:
        zip_file = os.path.join(td, "scrcpy.zip")
        _download_file(dl_url, zip_file, f"Downloading scrcpy {tag}...", progress_cb, cancel_ev)

        if progress_cb:
            progress_cb(f"Extracting scrcpy {tag}...", 0, 0, 96.0, 0.0)
        extract_dir = os.path.join(td, "ext")
        _safe_extract_zip(zip_file, extract_dir)

        # Locate inner folder containing scrcpy.exe (usually scrcpy-win64-vX.Y.Z/)
        found_dir = ""
        for root, _dirs, files in os.walk(extract_dir):
            if any(f.lower() == "scrcpy.exe" for f in files):
                found_dir = root
                break
        if not found_dir:
            raise RuntimeError("ডাউনলোড করা ZIP ফাইলে scrcpy.exe পাওয়া যায়নি।")

        if os.path.exists(target_exe):
            _stop_process_if_locked("scrcpy.exe")
        _replace_tree_safe(found_dir, target_dir)

    ok, resolved, ver = _probe_binary(target_exe, ["--version"])
    if not ok:
        raise RuntimeError(f"scrcpy এক্সট্র্যাক্ট হয়েছে কিন্তু রান করা যায়নি: {target_exe}")
    return {"tool": "scrcpy", "path": resolved, "version": ver, "tag": tag}


def add_tools_to_user_path(base_dir: str) -> dict:
    """
    Safely appends managed `tools/platform-tools` and `tools/scrcpy` directories to the
    current user's Windows PATH (`HKCU\\Environment`) — zero Admin rights, zero 1024-char truncation!
    """
    if os.name != "nt":
        raise RuntimeError("Windows User PATH আপডেট শুধু Windows-এ কাজ করে।")

    import ctypes
    import winreg

    candidate_dirs = [
        os.path.join(base_dir, "tools", "platform-tools"),
        os.path.join(base_dir, "tools", "scrcpy"),
    ]
    existing_dirs = [os.path.abspath(d) for d in candidate_dirs if os.path.isdir(d)]
    if not existing_dirs:
        raise RuntimeError("আগে অ্যাপ থেকে ADB বা scrcpy ইনস্টল করুন — `tools/` ফোল্ডার এখনো তৈরি হয়নি।")

    with winreg.OpenKey(winreg.HKEY_CURRENT_USER, r"Environment", 0, winreg.KEY_READ | winreg.KEY_WRITE) as key:
        try:
            current_val, reg_type = winreg.QueryValueEx(key, "Path")
        except FileNotFoundError:
            current_val, reg_type = "", winreg.REG_EXPAND_SZ

        parts = [p.strip() for p in str(current_val or "").split(";") if p.strip()]
        seen_lower = {os.path.normcase(os.path.normpath(p)) for p in parts}
        added: List[str] = []
        for d in existing_dirs:
            norm = os.path.normcase(os.path.normpath(d))
            if norm not in seen_lower:
                parts.append(d)
                seen_lower.add(norm)
                added.append(d)

        if added:
            new_val = ";".join(parts)
            winreg.SetValueEx(key, "Path", 0, reg_type if reg_type in (winreg.REG_SZ, winreg.REG_EXPAND_SZ) else winreg.REG_EXPAND_SZ, new_val)
            # Also update current process PATH immediately
            os.environ["PATH"] = ";".join(added) + ";" + os.environ.get("PATH", "")
            # Notify Windows Explorer / future terminals of Environment change
            try:
                HWND_BROADCAST = 0xFFFF
                WM_SETTINGCHANGE = 0x001A
                SMTO_ABORTIFHUNG = 0x0002
                ctypes.windll.user32.SendMessageTimeoutW(
                    HWND_BROADCAST, WM_SETTINGCHANGE, 0, "Environment", SMTO_ABORTIFHUNG, 2000, None
                )
            except Exception:
                pass

    return {"added": added, "checked": existing_dirs}

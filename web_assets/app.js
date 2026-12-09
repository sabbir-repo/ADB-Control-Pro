/* ADB Control Pro — PyWebView Frontend Controller */

const state = {
  apps: [],
  _appsFiltered: [],
  explorerEntries: [],
  explorerSelected: null,
  notifications: [],
  sms: [],
  calls: [],
  sims: [],
  primaryPhone: "",
  lastSimSerial: "",
  profiles: [],
  settings: {
    theme: "emerald",
    compact_ui: false,
    start_page: "remote",
    console_open: true,
    toast_ms: 3000,
    adb_timeout: 30,
    auto_start_watchdog: true,
    watchdog_keepalive: true,
    telemetry_interval_sec: 12,
    default_tcpip_port: 5555,
    auto_detect_sim: true,
    soff_res: "720",
    soff_fps: "30",
    soff_bitrate: "2M",
    soff_audio: "silent_all",
    soff_codec: "h264",
    soff_stay_awake: true,
    soff_power_off_close: false,
    soff_always_top: false,
    soff_read_only: false,
    screenshot_auto_copy: true,
    save_dir: "",
    explorer_home: "/sdcard",
    hover_preview_enabled: true,
    hover_preview_delay_ms: 1000,
    hover_preview_max_mb: 5,
    confirm_delete: true,
    adb_path: "adb",
    scrcpy_path: "scrcpy",
  },
  macros: {},
  macroSteps: [],
  recording: false,
  paused: false,
  recPollTimer: null,
  telemetryTimer: null,
};

function api() {
  if (!window.pywebview || !window.pywebview.api) {
    throw new Error("PyWebView API not ready yet.");
  }
  return window.pywebview.api;
}

function esc(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function nowTime() {
  return new Date().toLocaleTimeString("en-GB", { hour12: false });
}

const MAX_CONSOLE_ENTRIES = 400;

function logConsole(title, body = "", isErr = false) {
  const el = document.getElementById("console-body");
  if (!el) return;
  const div = document.createElement("div");
  div.className = "log-entry";
  div.innerHTML = `<div class="${isErr ? "log-err" : "log-head"}">[${nowTime()}] ${esc(title)}</div>${body ? `<div>${esc(body)}</div>` : ""}`;
  el.appendChild(div);
  while (el.childElementCount > MAX_CONSOLE_ENTRIES) {
    el.removeChild(el.firstElementChild);
  }
  el.scrollTop = el.scrollHeight;
}

function toast(msg, isErr = false) {
  const stack = document.getElementById("toast-stack");
  const t = document.createElement("div");
  t.className = "toast" + (isErr ? " err" : "");
  t.textContent = (isErr ? "❌ " : "✔ ") + msg;
  stack.appendChild(t);
  const dur = Math.max(1000, Number((state.settings && state.settings.toast_ms) || 3000));
  setTimeout(() => {
    t.style.opacity = "0";
    t.style.transform = "translateX(20px)";
    t.style.transition = "all 0.25s ease";
    setTimeout(() => t.remove(), 260);
  }, dur);
}

async function callApi(fnName, args = [], label = "", showToast = true, logErrors = true) {
  if (state._unloading) return null;
  try {
    const res = await api()[fnName](...args);
    if (state._unloading) return null;
    if (!res || !res.ok) {
      const err = (res && res.error) || "Unknown error";
      if (logErrors) logConsole(`❌ ${label || fnName}`, err, true);
      if (showToast) toast(err, true);
      return null;
    }
    if (label || res.message) {
      const body = typeof res.data === "string" ? res.data : "";
      logConsole(`✔ ${label || res.message}`, body);
      if (showToast && res.message) toast(res.message);
    }
    return res.data;
  } catch (e) {
    if (logErrors) logConsole(`❌ ${label || fnName}`, e.message || String(e), true);
    if (showToast) toast(e.message || String(e), true);
    return null;
  }
}

/* ─── Navigation, Themes & Console ─── */
function switchPage(pageId, btn) {
  document.querySelectorAll(".page").forEach((p) => p.classList.remove("active"));
  document.querySelectorAll(".nav-btn").forEach((b) => b.classList.remove("active"));
  const page = document.getElementById("page-" + pageId);
  if (page) page.classList.add("active");
  if (btn) btn.classList.add("active");
  if (pageId === "dev") {
    loadProfiles();
    if (typeof renderBatteryGraph === "function") renderBatteryGraph();
    const portsPane = document.getElementById("dev-ports");
    if (portsPane && portsPane.style.display !== "none") loadPortRules(false);
    const netPane = document.getElementById("dev-netcap");
    if (netPane && netPane.style.display !== "none") initNetcapTab();
  }
  if (pageId === "macro") loadMacros();
  if (pageId === "settings") {
    loadAppSettings(false);
    refreshToolsStatus();
  }
}

function switchComms(sub, btn) {
  const wrap = btn ? btn.closest(".subtabs") : null;
  if (wrap) wrap.querySelectorAll(".subtab-btn").forEach((b) => b.classList.remove("active"));
  if (btn) btn.classList.add("active");
  const n = document.getElementById("comms-notif");
  const s = document.getElementById("comms-sms");
  const c = document.getElementById("comms-calls");
  if (n) n.style.display = sub === "notif" ? "block" : "none";
  if (s) s.style.display = sub === "sms" ? "flex" : "none";
  if (c) c.style.display = sub === "calls" ? "flex" : "none";
}

function switchDevTab(sub, btn) {
  const wrap = btn ? btn.closest(".subtabs") : null;
  if (wrap) wrap.querySelectorAll(".subtab-btn").forEach((b) => b.classList.remove("active"));
  if (btn) btn.classList.add("active");
  ["monitor", "shell", "ports", "netcap", "profiles"].forEach((k) => {
    const el = document.getElementById("dev-" + k);
    if (el) el.style.display = k === sub ? "flex" : "none";
  });
  if (sub === "profiles") loadProfiles();
  if (sub === "ports") loadPortRules();
  if (sub === "netcap") initNetcapTab();
  if (sub === "monitor" && typeof renderBatteryGraph === "function") renderBatteryGraph();
}

function setTheme(name, dotEl, persistToBackend = true) {
  document.body.setAttribute("data-theme", name);
  localStorage.setItem("adb_theme", name);
  document.querySelectorAll(".theme-dot").forEach((d) => d.classList.remove("active"));
  const targetDot = dotEl || document.querySelector(`.theme-dot[data-theme="${name}"]`);
  if (targetDot) targetDot.classList.add("active");
  const selTheme = document.getElementById("set-theme");
  if (selTheme) selTheme.value = name;
  if (state.settings) state.settings.theme = name;
  if (persistToBackend && window.pywebview && window.pywebview.api && window.pywebview.api.save_settings) {
    callApi("save_settings", [{ theme: name }], "", false, false);
  }
}

function toggleConsole() {
  document.getElementById("console-drawer").classList.toggle("collapsed");
}
function clearConsole() {
  document.getElementById("console-body").innerHTML = "";
}
function _getConsoleSelectedText() {
  const body = document.getElementById("console-body");
  if (!body || !window.getSelection) return "";
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return "";
  const txt = sel.toString();
  if (!txt) return "";
  const aIn = sel.anchorNode && body.contains(sel.anchorNode);
  const fIn = sel.focusNode && body.contains(sel.focusNode);
  return aIn || fIn ? txt : "";
}
function copyConsole() {
  const selected = _getConsoleSelectedText();
  if (selected) {
    navigator.clipboard.writeText(selected);
    toast("📋 সিলেক্টেড কনসোল টেক্সট কপি হয়েছে!");
    return;
  }
  const allTxt = document.getElementById("console-body")?.innerText || "";
  if (!allTxt.trim()) return toast("কনসোল খালি আছে।", true);
  navigator.clipboard.writeText(allTxt);
  toast("📋 পুরো কনসোল কপি হয়েছে!");
}

/* ─── Devices & Live Telemetry HUD ─── */
function _formatDeviceOption(d) {
  const conn = d.connection || (String(d.serial || "").includes(":") ? "Wi-Fi" : "USB");
  const model = (d.model || "").trim();
  const stateTag = d.state === "device" ? conn : `${conn} • ${d.state}`;
  return model ? `📱 ${model} — ${d.serial} [${stateTag}]` : `${d.serial} [${stateTag}]`;
}

function clearDeviceScopedUI() {
  // Apps tab
  state.apps = [];
  if (state.blockedNetSet) state.blockedNetSet.clear();
  if (typeof _syncFirewallBadgeUI === "function") _syncFirewallBadgeUI();
  const appsTbody = document.getElementById("apps-tbody");
  if (appsTbody) appsTbody.innerHTML = "";
  const appsCount = document.getElementById("apps-count");
  if (appsCount) appsCount.textContent = "0 apps";
  const selPkg = document.getElementById("sel-pkg");
  if (selPkg) selPkg.value = "";

  // File Explorer tab
  state.explorerEntries = [];
  state.explorerSelected = null;
  if (state.explorerSelectedSet) state.explorerSelectedSet.clear();
  state.explorerAnchorIdx = -1;
  state._expFiltered = [];
  state.explorerClipboard = { mode: "", paths: [] };
  state.explorerHistory = [];
  state.explorerHistIdx = -1;
  state.searchResults = [];
  state.portRules = [];
  if (typeof _syncClipboardUI === "function") _syncClipboardUI();
  if (typeof _updateExpNavUI === "function") _updateExpNavUI();
  if (typeof _syncExplorerSelectionUI === "function") _syncExplorerSelectionUI();
  const expCrumbs = document.getElementById("exp-breadcrumbs");
  if (expCrumbs) expCrumbs.innerHTML = "";
  const searchWrap = document.getElementById("exp-search-results-wrap");
  if (searchWrap) searchWrap.style.display = "none";
  const portsTb = document.getElementById("ports-tbody");
  if (portsTb) portsTb.innerHTML = "";
  const portsCnt = document.getElementById("ports-count");
  if (portsCnt) portsCnt.textContent = "0 rules";
  const expTbody = document.getElementById("exp-tbody");
  if (expTbody) expTbody.innerHTML = "";
  const expCount = document.getElementById("exp-count");
  if (expCount) expCount.textContent = "0 / 0 items";
  const expPath = document.getElementById("exp-path");
  if (expPath) expPath.value = "/sdcard";

  // Comms & Monitor tabs
  state.notifications = [];
  state.sms = [];
  state.calls = [];
  state.sims = [];
  state.primaryPhone = "";
  state.lastSimSerial = "";
  ["notif-tbody", "sms-tbody", "calls-tbody"].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.innerHTML = "";
  });
  const hudPhonePill = document.getElementById("hud-phone-pill");
  if (hudPhonePill) hudPhonePill.style.display = "none";
  const hudRootPill = document.getElementById("hud-root-pill");
  if (hudRootPill) hudRootPill.style.display = "none";
  const expRoot = document.getElementById("exp-root-mode");
  if (expRoot) expRoot.checked = false;
  const expRootJumps = document.getElementById("exp-root-jumps");
  if (expRootJumps) expRootJumps.style.display = "none";
  const shellRoot = document.getElementById("shell-root");
  if (shellRoot) shellRoot.checked = false;
  const lockTouch = document.getElementById("scrcpy-lock-touch");
  if (lockTouch) lockTouch.checked = false;
  const simCards = document.getElementById("sim-cards");
  if (simCards) simCards.innerHTML = `<div class="muted">🔄 SIM তথ্য লোড হচ্ছে...</div>`;
  const commsSim = document.getElementById("comms-sim-strip");
  if (commsSim) {
    commsSim.innerHTML = "";
    commsSim.style.display = "none";
  }
  const monOut = document.getElementById("monitor-out");
  if (monOut) monOut.textContent = "";
  state.batHistory = [];
  if (state.thumbCache) state.thumbCache.clear();
  if (typeof onExpHoverLeave === "function") onExpHoverLeave();
  if (typeof renderBatteryGraph === "function") renderBatteryGraph();
}

async function refreshDevices(skipTelemetry = false) {
  if (state.refreshingDevices) return;
  state.refreshingDevices = true;
  try {
    const data = await callApi("list_devices", [], "", false, false);
    if (!data) return;
    const sel = document.getElementById("device-select");
    const prevSelected = state.selectedSerial || sel.value || "";
    state.onlineDevices = (data.devices || []).filter((d) => d.state === "device");
    sel.innerHTML = "";
    if (!data.devices.length) {
      sel.innerHTML = `<option value="">No Devices Found</option>`;
    } else {
      for (const d of data.devices) {
        const opt = document.createElement("option");
        opt.value = d.serial;
        opt.textContent = _formatDeviceOption(d);
        if (d.serial === data.selected) opt.selected = true;
        sel.appendChild(opt);
      }
    }
    const nextSelected = data.selected || "";
    if (prevSelected && nextSelected && prevSelected !== nextSelected) {
      clearDeviceScopedUI();
    }
    state.selectedSerial = nextSelected;
    if (!skipTelemetry) {
      await refreshTelemetry();
    }
    if (nextSelected && state.lastSimSerial !== nextSelected && state.settings.auto_detect_sim !== false) {
      loadPhoneNumbers(true);
    }
  } finally {
    state.refreshingDevices = false;
  }
}

async function onSelectDevice() {
  const serial = document.getElementById("device-select").value;
  const prev = state.selectedSerial || "";
  await callApi("select_device", [serial], "Select Device", true);
  if (serial !== prev) {
    clearDeviceScopedUI();
    state.selectedSerial = serial;
  }
  await refreshTelemetry();
  if (serial && state.settings.auto_detect_sim !== false) loadPhoneNumbers(true);
  const devPage = document.getElementById("page-dev");
  const portsPane = document.getElementById("dev-ports");
  if (devPage && devPage.classList.contains("active") && portsPane && portsPane.style.display !== "none") {
    loadPortRules(false);
  }
}

async function refreshTelemetry() {
  const data = await callApi("device_telemetry", [], "", false, false);
  const dot = document.getElementById("hud-dot");
  const modelEl = document.getElementById("hud-model");
  const rootPill = document.getElementById("hud-root-pill");
  const batPill = document.getElementById("hud-bat-pill");
  const connPill = document.getElementById("hud-conn-pill");
  if (!data || !data.connected) {
    // On transient Wi-Fi timeout, keep existing HUD pill instead of flickering offline
    if (data && data.timeout) return;
    dot.classList.remove("online");
    modelEl.textContent = "Offline / No Device";
    if (rootPill) rootPill.style.display = "none";
    batPill.style.display = "none";
    connPill.style.display = "none";
    return;
  }
  dot.classList.add("online");
  modelEl.textContent = `${data.model} • Android ${data.android}`;
  if (rootPill) rootPill.style.display = data.rooted ? "inline-flex" : "none";
  if (data.battery !== null && data.battery !== undefined) {
    batPill.style.display = "inline-flex";
    const tmp = data.temp !== null ? ` • ${data.temp}°C` : "";
    document.getElementById("hud-bat").textContent = `${data.battery}%${data.charging ? " ⚡" : ""}${tmp}`;
  }
  connPill.style.display = "inline-flex";
  let connText = data.connection || "ADB";
  if (data.wifi_rssi !== null && data.wifi_rssi !== undefined) {
    const q = data.wifi_quality === "Weak" ? " ⚠️ Weak" : "";
    connText += ` (${data.wifi_rssi} dBm${q})`;
    connPill.style.borderColor = data.wifi_quality === "Weak" ? "#f59e0b" : "";
  } else {
    connPill.style.borderColor = "";
  }
  document.getElementById("hud-conn").textContent = connText;
}

/* ─── Device Tab Actions ─── */
async function connectWifi() {
  const target = document.getElementById("wifi-ip").value.trim();
  await callApi("connect_wifi", [target], "Connect Wi-Fi");
  refreshDevices();
}
async function disconnectDevice() {
  await callApi("disconnect_device", [], "Disconnect");
  refreshDevices();
}
async function restartAdb() {
  await callApi("restart_adb", [], "Restart ADB");
  refreshDevices();
}
async function rebootDevice() {
  if (!confirm("ডিভাইসটি রিবুট করতে চান?")) return;
  await callApi("reboot_device", [], "Reboot");
}
async function runShell() {
  const cmd = document.getElementById("shell-cmd").value;
  const asRoot = !!document.getElementById("shell-root")?.checked;
  await callApi("exec_shell", [cmd, asRoot], asRoot ? `👑 Root Shell: ${cmd}` : `Shell: ${cmd}`, false);
}
async function checkRootStatus() {
  const data = await callApi("check_root_status", [], "Root Status Check", true);
  if (!data) return;
  if (data.summary) logConsole("👑 Root Diagnostics", data.summary);
  const rootPill = document.getElementById("hud-root-pill");
  if (rootPill && data.status) {
    rootPill.style.display = data.status.rooted ? "inline-flex" : "none";
  }
}
async function runShellDirect(cmd) {
  await callApi("exec_shell", [cmd], cmd, false);
}
async function sendKey(code) { await callApi("keyevent", [code], code, false); }
async function sendText() {
  const txt = document.getElementById("inp-text").value;
  if (!txt) return;
  await callApi("send_text", [txt], "Send Text");
}
async function sendTap() {
  const x = parseInt(document.getElementById("tap-x").value || "0", 10);
  const y = parseInt(document.getElementById("tap-y").value || "0", 10);
  await callApi("tap", [x, y], `Tap (${x},${y})`, false);
}
async function wakeUnlock() { await callApi("wake_unlock", [], "Wake & Swipe"); }
async function openUrl() {
  const url = document.getElementById("inp-url").value.trim();
  if (url) await callApi("open_url", [url], "Open URL");
}
async function pullClipboard() {
  const txt = await callApi("pull_clipboard", [], "Phone Clipboard");
  if (txt) {
    await navigator.clipboard.writeText(txt);
    toast("ফোনের ক্লিপবোর্ড পিসিতে কপি হয়েছে!");
  }
}
async function pushClipboard() {
  try {
    const txt = await navigator.clipboard.readText();
    if (!txt) return toast("পিসির ক্লিপবোর্ড খালি!", true);
    await callApi("push_clipboard", [txt], "PC → Phone Clipboard");
  } catch (e) {
    toast("Clipboard read permission denied.", true);
  }
}

/* ─── Apps Tab (Launcher, User, System Bloatware, Freezer & Internet Firewall) ─── */
state.blockedNetSet = new Set();
state.firewallMode = "";

function _syncFirewallBadgeUI() {
  const n = state.blockedNetSet ? state.blockedNetSet.size : 0;
  const badge = document.getElementById("apps-fw-badge");
  const btn = document.getElementById("btn-unblock-all-net");
  if (badge) {
    if (n > 0) {
      const mTag = state.firewallMode === "root" ? "👑" : "📱";
      badge.textContent = `${mTag} 🚫 ${n} Net Blocked`;
      badge.style.display = "inline-flex";
    } else {
      badge.style.display = "none";
    }
  }
  if (btn) btn.style.display = n > 0 ? "inline-flex" : "none";
}

async function refreshBlockedInternetApps() {
  const fw = await callApi("list_blocked_internet_apps", [], "", false, false);
  if (fw) {
    state.firewallMode = fw.mode || "";
    state.blockedNetSet = new Set(fw.packages || []);
    _syncFirewallBadgeUI();
  }
}

async function loadApps() {
  const mode = document.getElementById("app-mode")?.value || "launcher";
  const fetchMode = mode === "net_blocked" ? "launcher" : mode;
  const [data] = await Promise.all([
    callApi("list_launcher_apps", [fetchMode], `Load Apps (${mode})`),
    refreshBlockedInternetApps(),
  ]);
  if (!data) return;
  state.apps = data;
  renderApps();
}

function renderApps() {
  const mode = document.getElementById("app-mode")?.value || "launcher";
  const q = (document.getElementById("app-filter").value || "").toLowerCase();
  const tbody = document.getElementById("apps-tbody");
  const blocked = state.blockedNetSet || new Set();
  let baseList = state.apps;
  if (mode === "net_blocked") {
    const known = new Set(state.apps.map((a) => a.package));
    const extras = Array.from(blocked)
      .filter((pkg) => !known.has(pkg))
      .map((pkg) => ({ name: pkg.split(".").pop() || pkg, package: pkg, disabled: false, is_system: false }));
    baseList = state.apps.concat(extras);
  }
  const filtered = baseList.filter((a) => {
    if (mode === "net_blocked" && !blocked.has(a.package)) return false;
    return !q || a.name.toLowerCase().includes(q) || a.package.toLowerCase().includes(q);
  });
  state._appsFiltered = filtered;
  document.getElementById("apps-count").textContent = `${filtered.length} apps`;
  if (!filtered.length) {
    tbody.innerHTML = `<tr><td colspan="3" class="muted" style="text-align:center;padding:14px;">${
      mode === "net_blocked" ? "কোনো অ্যাপের ইন্টারনেট বর্তমানে ব্লক করা নেই।" : "কোনো অ্যাপ পাওয়া যায়নি।"
    }</td></tr>`;
    return;
  }
  tbody.innerHTML = filtered
    .map((a, i) => {
      const statusBadge = a.disabled
        ? `<span class="badge badge-frozen">❄️ Frozen</span>`
        : a.is_system
          ? `<span class="badge badge-warn">System</span>`
          : `<span class="badge">Active</span>`;
      const fwBadge = blocked.has(a.package)
        ? ` <span class="badge badge-danger">🚫 Net Blocked</span>`
        : "";
      return `<tr onclick="selectAppIdx(${i}, this)"><td><strong>${esc(a.name)}</strong></td><td class="mono muted">${esc(a.package)}</td><td>${statusBadge}${fwBadge}</td></tr>`;
    })
    .join("");
}

async function setAppInternetBlock(block) {
  const pkg = document.getElementById("sel-pkg").value.trim();
  if (!pkg) return toast("প্রথমে একটি অ্যাপ সিলেক্ট করুন।", true);
  const res = await callApi(
    "set_app_internet_blocked",
    [pkg, !!block],
    block ? `Block Net: ${pkg}` : `Unblock Net: ${pkg}`
  );
  if (res) {
    state.firewallMode = res.mode || "";
    state.blockedNetSet = new Set(res.packages || []);
    _syncFirewallBadgeUI();
    renderApps();
  }
}

async function clearAllNetBlocks() {
  if (!confirm("ব্লক করা সব অ্যাপের ইন্টারনেট আবার চালু করবেন?")) return;
  const res = await callApi("clear_all_internet_blocks", [], "Unblock All Net");
  if (res) {
    state.blockedNetSet = new Set();
    _syncFirewallBadgeUI();
    renderApps();
  }
}
async function freezeApp(freeze) {
  const pkg = document.getElementById("sel-pkg").value.trim();
  if (!pkg) return toast("প্রথমে একটি অ্যাপ সিলেক্ট করুন।", true);
  if (freeze && !confirm(`'${pkg}' অ্যাপটি ফ্রিজ (Disable) করতে চান?\n(পরে যেকোনো সময় '🔥 Unfreeze' দিয়ে চালু করতে পারবেন)`)) return;
  const res = await callApi("freeze_app", [pkg, !!freeze], freeze ? `Freeze ${pkg}` : `Unfreeze ${pkg}`);
  if (res !== null) loadApps();
}
function selectAppIdx(i, tr) {
  const app = (state._appsFiltered || [])[i];
  if (!app) return;
  document.querySelectorAll("#apps-tbody tr").forEach((r) => r.classList.remove("selected"));
  tr.classList.add("selected");
  document.getElementById("sel-pkg").value = app.package;
}
async function installApk() { await callApi("install_apk_dialog", [], "Install APK"); }
async function appAction(kind) {
  const pkg = document.getElementById("sel-pkg").value.trim();
  if (!pkg) return toast("প্রথমে একটি অ্যাপ সিলেক্ট করুন।", true);
  if (kind === "uninstall" && !confirm(`'${pkg}' আনইনস্টল করবেন?`)) return;
  if (kind === "clear" && !confirm(`সতর্কতা: '${pkg}'-এর সব ডেটা ও লগইন মুছে যাবে!\nশুধু ক্যাশ মুছতে চাইলে '🧽 Clear Cache' ব্যবহার করুন।\n\nআপনি কি নিশ্চিতভাবে Clear Data করতে চান?`)) return;
  const map = {
    launch: "launch_app",
    stop: "force_stop",
    clear_cache: "clear_app_cache",
    clear: "clear_data",
    uninstall: "uninstall_app",
  };
  await callApi(map[kind], [pkg], `${kind}: ${pkg}`);
}
async function permAction(mode) {
  const pkg = document.getElementById("sel-pkg").value.trim();
  const perm = document.getElementById("perm-select").value;
  if (!pkg) return toast("প্রথমে একটি অ্যাপ সিলেক্ট করুন।", true);
  await callApi("permission_action", [pkg, perm, mode], `Perm ${mode}`);
}

/* ─── Interactive File Explorer ─── */
function fileIcon(name, type) {
  if (type === "dir") return "📁";
  const ext = (name.split(".").pop() || "").toLowerCase();
  if (["jpg", "jpeg", "png", "webp", "gif", "heic"].includes(ext)) return "🖼️";
  if (["mp4", "mkv", "mov", "avi", "webm"].includes(ext)) return "🎬";
  if (["mp3", "wav", "m4a", "aac", "ogg"].includes(ext)) return "🎵";
  if (ext === "apk") return "📦";
  if (["zip", "rar", "7z", "tar", "gz"].includes(ext)) return "🗜️";
  return "📄";
}
state.explorerSelectedSet = new Set();
state.explorerAnchorIdx = -1;

function _getSelectedExpItems() {
  const list = state._expFiltered || [];
  return list.filter((e) => state.explorerSelectedSet.has(e.path));
}

function _syncExplorerSelectionUI() {
  const list = state._expFiltered || [];
  document.querySelectorAll("#exp-tbody tr").forEach((tr) => {
    const idx = parseInt(tr.getAttribute("data-idx") || "-1", 10);
    const item = list[idx];
    if (item && state.explorerSelectedSet.has(item.path)) {
      tr.classList.add("selected");
    } else {
      tr.classList.remove("selected");
    }
  });
  const selectedItems = _getSelectedExpItems();
  state.explorerSelected = selectedItems.length ? selectedItems[selectedItems.length - 1] : null;
  const selSuffix = selectedItems.length > 0 ? ` • ${selectedItems.length} selected` : "";
  const cntEl = document.getElementById("exp-count");
  if (cntEl) cntEl.textContent = `${list.length} / ${state.explorerEntries.length} items${selSuffix}`;

  // Dynamic Contextual Action Bar — smoothly shown ONLY when 1+ items are selected!
  const selBar = document.getElementById("exp-sel-bar");
  const selBadge = document.getElementById("exp-sel-badge");
  const btnRen = document.getElementById("btn-sel-rename");
  const btnPrev = document.getElementById("btn-sel-preview");
  if (selBar) {
    if (selectedItems.length > 0) {
      selBar.classList.add("open");
      if (selBadge) selBadge.textContent = `${selectedItems.length} selected`;
      const single = selectedItems.length === 1 ? selectedItems[0] : null;
      if (btnRen) btnRen.style.display = single ? "inline-flex" : "none";
      if (btnPrev) btnPrev.style.display = (single && single.type !== "dir" && isImageName(single.name)) ? "inline-flex" : "none";
    } else {
      selBar.classList.remove("open");
    }
  }
}

function explorerClearSelection() {
  state.explorerSelectedSet.clear();
  state.explorerAnchorIdx = -1;
  _syncExplorerSelectionUI();
}

state.explorerClipboard = { mode: "", paths: [] };
state.explorerHistory = [];
state.explorerHistIdx = -1;
state.editingTextPath = "";
state.propPath = "";

function _updateExpNavUI() {
  const bBack = document.getElementById("btn-exp-back");
  const bFwd = document.getElementById("btn-exp-fwd");
  if (bBack) bBack.disabled = state.explorerHistIdx <= 0;
  if (bFwd) bFwd.disabled = state.explorerHistIdx < 0 || state.explorerHistIdx >= state.explorerHistory.length - 1;
}

state._crumbPaths = [];

function _renderBreadcrumbs(pathStr) {
  const box = document.getElementById("exp-breadcrumbs");
  if (!box) return;
  const clean = (pathStr || "/").replace(/\/+$/, "") || "/";
  const parts = clean === "/" ? [] : clean.split("/").filter(Boolean);
  let acc = "";
  state._crumbPaths = ["/"];
  const crumbs = [`<span class="exp-crumb mono" onclick="explorerCrumbIdx(0)">/</span>`];
  for (const part of parts) {
    acc += "/" + part;
    const idx = state._crumbPaths.length;
    state._crumbPaths.push(acc);
    crumbs.push(`<span class="muted">›</span><span class="exp-crumb mono" onclick="explorerCrumbIdx(${idx})">${esc(part)}</span>`);
  }
  box.innerHTML = crumbs.join("");
}

function explorerCrumbIdx(idx) {
  const p = (state._crumbPaths || [])[idx];
  if (p) explorerGo(p);
}

function _syncClipboardUI() {
  const clip = state.explorerClipboard || { mode: "", paths: [] };
  const bar = document.getElementById("exp-clip-bar");
  const badge = document.getElementById("exp-clip-badge");
  const btnPaste = document.getElementById("btn-exp-paste");
  const hasItems = !!(clip.mode && clip.paths && clip.paths.length);
  if (bar) bar.style.display = hasItems ? "flex" : "none";
  if (badge && hasItems) {
    const ico = clip.mode === "cut" ? "✂️ Cut" : "📄 Copied";
    badge.textContent = `${ico}: ${clip.paths.length} item${clip.paths.length > 1 ? "s" : ""}`;
  }
  if (btnPaste) {
    btnPaste.style.display = hasItems ? "inline-flex" : "none";
    btnPaste.disabled = !hasItems;
  }
}

function explorerClearClipboard() {
  state.explorerClipboard = { mode: "", paths: [] };
  _syncClipboardUI();
  renderExplorer();
}

function _isExplorerRoot() {
  return !!document.getElementById("exp-root-mode")?.checked;
}
function onToggleExplorerRoot() {
  const on = _isExplorerRoot();
  const jumps = document.getElementById("exp-root-jumps");
  if (jumps) jumps.style.display = on ? "flex" : "none";
  const cur = document.getElementById("exp-path")?.value || (on ? "/" : "/sdcard");
  explorerGo(cur);
}
async function explorerGo(dirPath, pushHist = true) {
  hideExpCtxMenu();
  const useRoot = _isExplorerRoot();
  const data = await callApi("list_dir", [dirPath || (state.settings && state.settings.explorer_home) || "/sdcard", useRoot], "", false);
  if (!data) return;
  document.getElementById("exp-path").value = data.path;
  document.getElementById("exp-filter").value = "";
  state.explorerEntries = data.entries || [];
  state.explorerSelected = null;
  state.explorerSelectedSet.clear();
  state.explorerAnchorIdx = -1;
  if (pushHist) {
    const curHist = state.explorerHistory[state.explorerHistIdx];
    if (curHist !== data.path) {
      state.explorerHistory = state.explorerHistory.slice(0, state.explorerHistIdx + 1);
      state.explorerHistory.push(data.path);
      if (state.explorerHistory.length > 40) state.explorerHistory.shift();
      state.explorerHistIdx = state.explorerHistory.length - 1;
    }
  }
  _updateExpNavUI();
  _renderBreadcrumbs(data.path);
  renderExplorer();
}
function explorerBack() {
  if (state.explorerHistIdx <= 0) return;
  state.explorerHistIdx -= 1;
  explorerGo(state.explorerHistory[state.explorerHistIdx], false);
}
function explorerForward() {
  if (state.explorerHistIdx >= state.explorerHistory.length - 1) return;
  state.explorerHistIdx += 1;
  explorerGo(state.explorerHistory[state.explorerHistIdx], false);
}
function explorerUp() {
  const cur = (document.getElementById("exp-path").value || "/sdcard").replace(/\/+$/, "");
  if (!cur || cur === "/") return explorerGo("/");
  const idx = cur.lastIndexOf("/");
  explorerGo(idx <= 0 ? "/" : cur.slice(0, idx));
}

function toggleExpSort(col) {
  const sel = document.getElementById("exp-sort");
  if (!sel) return;
  const cur = sel.value || "latest";
  if (col === "modified") sel.value = cur === "latest" ? "oldest" : "latest";
  else if (col === "name") sel.value = cur === "name_asc" ? "name_desc" : "name_asc";
  else if (col === "size") sel.value = cur === "size_desc" ? "size_asc" : "size_desc";
  renderExplorer();
}

function _sortExplorerList(items) {
  const mode = document.getElementById("exp-sort")?.value || "latest";
  const icoName = document.getElementById("sort-ico-name");
  const icoSize = document.getElementById("sort-ico-size");
  const icoMod = document.getElementById("sort-ico-modified");
  if (icoName) icoName.textContent = mode === "name_asc" ? "▲" : mode === "name_desc" ? "▼" : "";
  if (icoSize) icoSize.textContent = mode === "size_asc" ? "▲" : mode === "size_desc" ? "▼" : "";
  if (icoMod) icoMod.textContent = mode === "latest" ? "▼" : mode === "oldest" ? "▲" : "";

  const cmp = (a, b) => {
    if (mode === "latest") {
      const m = String(b.modified || "").localeCompare(String(a.modified || ""));
      return m !== 0 ? m : (a.order || 0) - (b.order || 0);
    }
    if (mode === "oldest") {
      const m = String(a.modified || "").localeCompare(String(b.modified || ""));
      return m !== 0 ? m : (b.order || 0) - (a.order || 0);
    }
    if (mode === "name_asc") return String(a.name || "").localeCompare(String(b.name || ""), undefined, { sensitivity: "base" });
    if (mode === "name_desc") return String(b.name || "").localeCompare(String(a.name || ""), undefined, { sensitivity: "base" });
    if (mode === "size_desc") return (b.size_bytes || 0) - (a.size_bytes || 0);
    if (mode === "size_asc") return (a.size_bytes || 0) - (b.size_bytes || 0);
    return 0;
  };
  const dirs = items.filter((x) => x.type === "dir").sort(cmp);
  const files = items.filter((x) => x.type !== "dir").sort(cmp);
  return dirs.concat(files);
}

function renderExplorer() {
  onExpHoverLeave();
  const q = (document.getElementById("exp-filter").value || "").toLowerCase();
  const tbody = document.getElementById("exp-tbody");
  const filtered = state.explorerEntries.filter((e) => !q || e.name.toLowerCase().includes(q));
  const list = _sortExplorerList(filtered);
  state._expFiltered = list;
  // Prune any selections no longer visible after filtering
  const visiblePaths = new Set(list.map((e) => e.path));
  for (const p of Array.from(state.explorerSelectedSet)) {
    if (!visiblePaths.has(p)) state.explorerSelectedSet.delete(p);
  }
  const cutSet =
    state.explorerClipboard && state.explorerClipboard.mode === "cut"
      ? new Set(state.explorerClipboard.paths || [])
      : new Set();

  tbody.innerHTML = list
    .map((e, i) => {
      const ico = fileIcon(e.name, e.type);
      const clsList = [];
      if (state.explorerSelectedSet.has(e.path)) clsList.push("selected");
      if (cutSet.has(e.path)) clsList.push("exp-cut-row");
      const clsAttr = clsList.length ? ` class="${clsList.join(" ")}"` : "";
      const hoverAttrs =
        e.type !== "dir" && isImageName(e.name)
          ? ` onmouseenter="onExpHoverEnter(${i}, event)" onmousemove="onExpHoverMove(event)" onmouseleave="onExpHoverLeave()"`
          : "";
      return `<tr data-idx="${i}"${clsAttr} onclick="selectExp(${i}, this, event)" oncontextmenu="onExpContextMenu(${i}, event)" ondblclick="dblClickExp(${i})"${hoverAttrs}>
        <td>${ico} ${esc(e.name)}</td>
        <td class="mono muted">${esc(e.size)}</td>
        <td class="mono muted">${esc(e.modified)}</td>
      </tr>`;
    })
    .join("");
  _syncExplorerSelectionUI();
  _syncClipboardUI();
}

/* ─── Explorer Copy / Cut / Paste / Duplicate / New File / Text Editor / Properties / Context Menu ─── */
function explorerCopy() {
  const sel = _getSelectedExpItems();
  if (!sel.length) return toast("কপি করার জন্য কমপক্ষে ১টি ফাইল/ফোল্ডার সিলেক্ট করুন।", true);
  state.explorerClipboard = { mode: "copy", paths: sel.map((it) => it.path) };
  _syncClipboardUI();
  renderExplorer();
  toast(`📄 ${sel.length}টি আইটেম কপি হয়েছে — টার্গেট ফোল্ডারে গিয়ে Paste (Ctrl+V) করুন।`);
}

function explorerCut() {
  const sel = _getSelectedExpItems();
  if (!sel.length) return toast("কাট করার জন্য কমপক্ষে ১টি ফাইল/ফোল্ডার সিলেক্ট করুন।", true);
  state.explorerClipboard = { mode: "cut", paths: sel.map((it) => it.path) };
  _syncClipboardUI();
  renderExplorer();
  toast(`✂️ ${sel.length}টি আইটেম কাট হয়েছে — টার্গেট ফোল্ডারে গিয়ে Paste (Ctrl+V) করুন।`);
}

async function explorerPaste() {
  const clip = state.explorerClipboard || { mode: "", paths: [] };
  if (!clip.mode || !clip.paths.length) return toast("ক্লিপবোর্ডে কোনো ফাইল কপি/কাট করা নেই।", true);
  const cur = (document.getElementById("exp-path").value || "/sdcard").trim() || "/sdcard";
  const useRoot = _isExplorerRoot();
  if (clip.mode === "copy") {
    const res = await callApi("copy_paths", [clip.paths, cur, useRoot], `Copy → ${cur}`);
    if (res !== null) explorerGo(cur, false);
  } else {
    const res = await callApi("move_paths", [clip.paths, cur, useRoot], `Move → ${cur}`);
    if (res !== null) {
      state.explorerClipboard = { mode: "", paths: [] };
      _syncClipboardUI();
      explorerGo(cur, false);
    }
  }
}

async function explorerDuplicate() {
  const sel = _getSelectedExpItems();
  if (!sel.length) return toast("ডুপ্লিকেট করার জন্য আইটেম সিলেক্ট করুন।", true);
  const cur = (document.getElementById("exp-path").value || "/sdcard").trim() || "/sdcard";
  const res = await callApi("copy_paths", [sel.map((it) => it.path), cur, _isExplorerRoot()], "Duplicate");
  if (res !== null) explorerGo(cur, false);
}

async function explorerNewFile() {
  const name = prompt("নতুন ফাইলের নাম লিখুন (যেমন: notes.txt বা config.json):");
  if (!name || !name.trim()) return;
  const cur = (document.getElementById("exp-path").value || "/sdcard").replace(/\/+$/, "");
  const full = cur === "/" ? `/${name.trim()}` : `${cur}/${name.trim()}`;
  const res = await callApi("write_text_file", [full, "", _isExplorerRoot()], `New File: ${name.trim()}`);
  if (res !== null) explorerGo(cur || "/", false);
}

function isTextFileName(name) {
  const low = String(name || "").toLowerCase();
  if (["hosts", "build.prop", "fstab", "init.rc"].includes(low)) return true;
  const ext = low.split(".").pop() || "";
  return ["txt", "json", "xml", "log", "sh", "prop", "conf", "cfg", "ini", "csv", "md", "yml", "yaml", "html", "css", "js", "py", "kt", "java"].includes(ext);
}

async function explorerEditText() {
  const sel = _getSelectedExpItems();
  if (sel.length !== 1 || sel[0].type === "dir") {
    return toast("টেক্সট দেখার/এডিট করার জন্য ঠিক ১টি ফাইল সিলেক্ট করুন।", true);
  }
  const item = sel[0];
  const data = await callApi("read_text_file", [item.path, _isExplorerRoot()], `Read: ${item.name}`, false);
  if (!data) return;
  state.editingTextPath = item.path;
  document.getElementById("text-edit-title").textContent = `📝 ${item.path}`;
  document.getElementById("text-edit-body").value = data.content || "";
  document.getElementById("text-edit-modal").classList.add("open");
}

async function saveRemoteTextFile() {
  if (!state.editingTextPath) return;
  const content = document.getElementById("text-edit-body").value || "";
  const res = await callApi("write_text_file", [state.editingTextPath, content, _isExplorerRoot()], "Save File");
  if (res !== null) {
    document.getElementById("text-edit-modal").classList.remove("open");
    const cur = document.getElementById("exp-path").value || "/sdcard";
    explorerGo(cur, false);
  }
}

async function explorerProperties() {
  const sel = _getSelectedExpItems();
  const target = sel.length ? sel[sel.length - 1].path : (document.getElementById("exp-path").value || "/sdcard");
  const data = await callApi("path_info", [target, _isExplorerRoot()], "Properties", false);
  if (!data) return;
  state.propPath = data.path;
  document.getElementById("prop-title").textContent = `ℹ️ Properties — ${data.name}`;
  document.getElementById("prop-body").textContent =
    `Path: ${data.path}\nDisk Usage: ${data.du_size || "-"}\nEntry: ${data.ls}\n\n${data.stat}`;
  document.getElementById("prop-modal").classList.add("open");
}

function onExpContextMenu(i, e) {
  e.preventDefault();
  e.stopPropagation();
  const list = state._expFiltered || [];
  const item = list[i];
  if (item && !state.explorerSelectedSet.has(item.path)) {
    state.explorerSelectedSet.clear();
    state.explorerSelectedSet.add(item.path);
    state.explorerAnchorIdx = i;
    _syncExplorerSelectionUI();
  }
  const menu = document.getElementById("exp-ctx-menu");
  if (!menu) return;
  menu.classList.add("open");
  const mw = menu.offsetWidth || 200;
  const mh = menu.offsetHeight || 310;
  let x = e.clientX;
  let y = e.clientY;
  if (x + mw > window.innerWidth - 8) x = Math.max(8, window.innerWidth - mw - 8);
  if (y + mh > window.innerHeight - 8) y = Math.max(8, window.innerHeight - mh - 8);
  menu.style.left = `${x}px`;
  menu.style.top = `${y}px`;
}

function hideExpCtxMenu() {
  const menu = document.getElementById("exp-ctx-menu");
  if (menu) menu.classList.remove("open");
}

document.addEventListener("click", hideExpCtxMenu);

function expCtxAction(act) {
  hideExpCtxMenu();
  const item = state.explorerSelected;
  if (act === "open") {
    if (!item) return;
    if (item.type === "dir") explorerGo(item.path);
    else if (isImageName(item.name)) explorerPreview();
    else if (isTextFileName(item.name)) explorerEditText();
    else explorerDownload();
  } else if (act === "edit") explorerEditText();
  else if (act === "copy") explorerCopy();
  else if (act === "cut") explorerCut();
  else if (act === "paste") explorerPaste();
  else if (act === "duplicate") explorerDuplicate();
  else if (act === "rename") explorerRename();
  else if (act === "copypath") { if (item) copyText(item.path); }
  else if (act === "download") explorerDownload();
  else if (act === "beam") openBeamModal();
  else if (act === "info") explorerProperties();
  else if (act === "delete") explorerDelete();
}

/* ─── Deep Global File Search ─── */
state.searchResults = [];
state.beamPendingItems = [];
state.portRules = [];

function toggleDeepSearch(forceState) {
  const drawer = document.getElementById("exp-search-drawer");
  const btn = document.getElementById("btn-deep-search");
  if (!drawer) return;
  const open = typeof forceState === "boolean" ? forceState : !drawer.classList.contains("open");
  drawer.classList.toggle("open", open);
  if (btn) btn.classList.toggle("btn-blue", open);
  if (open) {
    const inp = document.getElementById("exp-search-q");
    if (inp) setTimeout(() => inp.focus(), 60);
  }
}

async function runDeepSearch() {
  const q = (document.getElementById("exp-search-q")?.value || "").trim();
  const scope = document.getElementById("exp-search-scope")?.value || "sdcard";
  const ftype = document.getElementById("exp-search-type")?.value || "all";
  const curPath = (document.getElementById("exp-path")?.value || "/sdcard").trim();
  const rootDir = scope === "root" ? "/" : scope === "current" ? curPath : "/sdcard";
  const useRoot = scope === "root" || _isExplorerRoot();

  const meta = document.getElementById("exp-search-meta");
  if (meta) meta.textContent = `⏳ '${rootDir}' এর ভেতর খোঁজা হচ্ছে...`;

  const data = await callApi("search_files", [q, rootDir, ftype, useRoot], "Deep File Search", false);
  if (!data) {
    if (meta) meta.textContent = "❌ সার্চ সম্পন্ন হয়নি।";
    return;
  }
  const items = data.items || [];
  state.searchResults = items;
  if (meta) meta.textContent = `✔ ${items.length}টি ফাইল পাওয়া গেছে (${rootDir})`;

  const wrap = document.getElementById("exp-search-results-wrap");
  const tb = document.getElementById("exp-search-tbody");
  if (!wrap || !tb) return;
  if (!items.length) {
    wrap.style.display = "none";
    return;
  }
  wrap.style.display = "block";
  tb.innerHTML = items
    .map(
      (it, i) => `<tr>
      <td>${fileIcon(it.name, "file")} <strong>${esc(it.name)}</strong></td>
      <td class="mono muted">${esc(it.parent_dir)}</td>
      <td>
        <button class="btn btn-sm" onclick="searchJumpIdx(${i})" title="ফোল্ডারে যান">📂 Open</button>
        <button class="btn btn-accent btn-sm" onclick="searchDownloadIdx(${i})" title="পিসিতে ডাউনলোড">⬇️</button>
        <button class="btn btn-blue btn-sm" onclick="searchBeamIdx(${i})" title="অন্য ফোনে পাঠান">⚡</button>
      </td>
    </tr>`
    )
    .join("");
}

async function searchJumpIdx(i) {
  const it = (state.searchResults || [])[i];
  if (!it) return;
  await explorerGo(it.parent_dir || "/sdcard");
  state.explorerSelectedSet.clear();
  state.explorerSelectedSet.add(it.path);
  renderExplorer();
  toast(`📂 পাওয়া গেছে: ${it.name}`);
}

async function searchDownloadIdx(i) {
  const it = (state.searchResults || [])[i];
  if (!it) return;
  const res = await callApi("download_item_dialog", [it.path, false, _isExplorerRoot()], "Download");
  if (res && res.started) startTransferPoll();
}

function searchBeamIdx(i) {
  const it = (state.searchResults || [])[i];
  if (!it) return;
  openBeamModal([{ path: it.path, is_dir: false, name: it.name }]);
}

/* ─── Phone-to-Phone Direct File Beam ─── */
function openBeamModal(customItems = null) {
  const items = Array.isArray(customItems)
    ? customItems
    : _getSelectedExpItems().map((it) => ({ path: it.path, is_dir: it.type === "dir", name: it.name }));
  if (!items.length) return toast("Beam করার জন্য কমপক্ষে ১টি ফাইল/ফোল্ডার সিলেক্ট করুন।", true);

  const others = (state.onlineDevices || []).filter((d) => d.serial !== state.selectedSerial);
  if (!others.length) {
    return toast("Phone-to-Phone Beam-এর জন্য কমপক্ষে ২টি ফোন একসাথে কানেক্ট থাকা প্রয়োজন।", true);
  }

  state.beamPendingItems = items;
  const sel = document.getElementById("beam-target");
  if (sel) {
    sel.innerHTML = others.map((d) => `<option value="${esc(d.serial)}">${esc(_formatDeviceOption(d))}</option>`).join("");
  }
  const sum = document.getElementById("beam-summary");
  if (sum) {
    const names = items.slice(0, 3).map((x) => x.name).join(", ");
    const more = items.length > 3 ? ` + আরও ${items.length - 3}টি` : "";
    sum.textContent = `মোট ${items.length}টি আইটেম (${names}${more}) সরাসরি টার্গেট ফোনে পাঠানো হবে।`;
  }
  document.getElementById("beam-modal").classList.add("open");
}

async function startBeamTransfer() {
  const target = (document.getElementById("beam-target")?.value || "").trim();
  const dest = (document.getElementById("beam-dest")?.value || "/sdcard/Download").trim() || "/sdcard/Download";
  const autoInstall = !!document.getElementById("beam-install-apk")?.checked;
  if (!target) return toast("টার্গেট ফোন সিলেক্ট করুন।", true);
  document.getElementById("beam-modal").classList.remove("open");
  const res = await callApi(
    "beam_items_to_device",
    [state.beamPendingItems || [], target, dest, _isExplorerRoot(), autoInstall],
    `Beam → ${target}`
  );
  if (res && res.started) startTransferPoll();
}

/* ─── ADB Port Forward & Reverse Manager ─── */
function syncPortDirectionUI() {
  const dir = document.getElementById("port-dir")?.value || "reverse";
  const lLbl = document.getElementById("port-local-lbl");
  const rLbl = document.getElementById("port-remote-lbl");
  const lInp = document.getElementById("port-local");
  const rInp = document.getElementById("port-remote");
  const hint = document.getElementById("port-dir-hint");
  if (dir === "reverse") {
    if (lLbl) lLbl.textContent = "📱 Phone Port";
    if (rLbl) rLbl.textContent = "💻 PC Port";
    if (lInp) lInp.placeholder = "Phone (e.g. 8000)";
    if (rInp) rInp.placeholder = "PC (e.g. 8000)";
    if (hint) {
      hint.innerHTML =
        `💡 <strong>Reverse:</strong> আগে PC-তে আপনার লোকাল সার্ভার (<code>127.0.0.1:PORT</code>) চালু রাখুন — তারপর ফোনের ব্রাউজারে <code>http://localhost:PORT</code> ওপেন করলে PC-র সার্ভার দেখাবে।`;
    }
  } else {
    if (lLbl) lLbl.textContent = "💻 PC Port";
    if (rLbl) rLbl.textContent = "📱 Phone Port";
    if (lInp) lInp.placeholder = "PC (e.g. 8000)";
    if (rInp) rInp.placeholder = "Phone (e.g. 8000)";
    if (hint) {
      hint.innerHTML =
        `💡 <strong>Forward:</strong> ফোনে কোনো লোকাল সার্ভার/পোর্ট চালু থাকলে PC-র ব্রাউজারে <code>http://localhost:PORT</code> ওপেন করে সরাসরি অ্যাক্সেস করতে পারবেন।`;
    }
  }
}

function _renderPortRules(data) {
  const fwds = (data && data.forwards) || [];
  const revs = (data && data.reverses) || [];
  const all = revs.concat(fwds);
  state.portRules = all;
  const cnt = document.getElementById("ports-count");
  if (cnt) cnt.textContent = `${all.length} rules`;
  const tb = document.getElementById("ports-tbody");
  if (!tb) return;
  if (!all.length) {
    tb.innerHTML = `<tr><td colspan="4" class="muted" style="text-align:center;padding:14px;">কোনো অ্যাক্টিভ Port Forward বা Reverse রুল নেই। উপরে পোর্ট দিয়ে <strong>➕ Add Tunnel</strong> অথবা Quick Dev Preset ক্লিক করুন।</td></tr>`;
    return;
  }
  tb.innerHTML = all
    .map((r, i) => {
      const isRev = r.direction === "reverse";
      const badge = isRev
        ? `<span class="badge">⬅️ Reverse</span>`
        : `<span class="badge badge-warn">➡️ Forward</span>`;
      const route = isRev
        ? `📱 <strong>${esc(r.phone_spec || r.local)}</strong> <span class="muted">→</span> 💻 <span class="muted">${esc(r.pc_spec || r.remote)}</span>`
        : `💻 <strong>${esc(r.pc_spec || r.local)}</strong> <span class="muted">→</span> 📱 <span class="muted">${esc(r.phone_spec || r.remote)}</span>`;
      const stCls = r.status === "listening" ? "badge" : r.status === "ipv6_only" ? "badge badge-warn" : "badge";
      const stStyle = r.status === "idle" ? ' style="background:rgba(148,163,184,0.16);color:var(--muted);"' : "";
      const statusHtml = `<span class="${stCls}"${stStyle}>${esc(r.status_label || "Active")}</span>`;
      const openBtn = r.url
        ? `<button class="btn btn-accent btn-sm" onclick="openPortUrlIdx(${i})" title="${isRev ? "ফোনের ব্রাউজারে ওপেন করুন" : "PC-র ব্রাউজারে ওপেন করুন"}">${isRev ? "📱 Open Phone" : "💻 Open PC"}</button>`
        : "";
      const copyBtn = r.url
        ? `<button class="btn btn-sm" onclick="copyText('${esc(r.url)}')" title="Copy ${esc(r.url)}">📋 URL</button>`
        : "";
      return `<tr>
        <td>${badge}</td>
        <td class="mono">${route}</td>
        <td>${statusHtml}</td>
        <td>
          ${openBtn}
          <button class="btn btn-blue btn-sm" onclick="testPortRuleIdx(${i})" title="টানেল ও সার্ভার লাইভ টেস্ট করুন">🧪 Test</button>
          ${copyBtn}
          <button class="btn btn-danger btn-sm" onclick="removePortRuleIdx(${i})" title="রুল ডিলিট করুন">🗑️</button>
        </td>
      </tr>`;
    })
    .join("");
}

async function loadPortRules(showFeedback = false) {
  syncPortDirectionUI();
  const data = await callApi("list_port_rules", [], showFeedback ? "Port Rules" : "", !!showFeedback, true);
  if (data) _renderPortRules(data);
}

async function addPortRule() {
  const dir = document.getElementById("port-dir")?.value || "reverse";
  const loc = (document.getElementById("port-local")?.value || "").trim();
  const rem = (document.getElementById("port-remote")?.value || "").trim();
  const data = await callApi("add_port_rule", [dir, loc, rem], `Port ${dir}`);
  if (data) _renderPortRules(data);
}

async function applyPortPreset(dir, port) {
  const dEl = document.getElementById("port-dir");
  const lEl = document.getElementById("port-local");
  const rEl = document.getElementById("port-remote");
  if (dEl) dEl.value = dir;
  if (lEl) lEl.value = String(port);
  if (rEl) rEl.value = String(port);
  syncPortDirectionUI();
  await addPortRule();
}

async function testPortRuleIdx(i) {
  const r = (state.portRules || [])[i];
  if (!r) return;
  const res = await callApi("test_port_rule", [r.direction, r.local, r.remote], `Test ${r.direction} ${r.local}`);
  if (res && res.rules) _renderPortRules(res.rules);
}

async function openPortUrlIdx(i) {
  const r = (state.portRules || [])[i];
  if (!r || !r.url) return;
  await callApi("open_port_url", [r.direction, r.url], `Open ${r.url}`);
}

async function removePortRuleIdx(i) {
  const r = (state.portRules || [])[i];
  if (!r) return;
  const data = await callApi("remove_port_rule", [r.direction, r.local], `Remove ${r.direction}`);
  if (data) _renderPortRules(data);
}

async function clearPortRules() {
  if (!confirm("সব Port Forward ও Reverse রুল ক্লিয়ার করবেন?")) return;
  const data = await callApi("clear_port_rules", ["all"], "Clear Ports");
  if (data) _renderPortRules(data);
}

/* ─── App Network Request Capture (HTTP/HTTPS Inspector) ─── */
state.netcapItems = [];
state.netcapLastId = 0;
state.netcapRunning = false;
state.netcapPollTimer = null;
state.netcapQuickFilter = "all";
state.netcapSelectedId = null;
state.netcapSelectedDetail = null;
state.netcapDetailTab = "res";
state.netcapAppsLoadedFor = "";

function _fmtNetBytes(n) {
  const b = Number(n || 0);
  if (b <= 0) return "0 B";
  if (b < 1024) return `${b} B`;
  if (b < 1048576) return `${(b / 1024).toFixed(1)} KB`;
  return `${(b / 1048576).toFixed(2)} MB`;
}

function _prettyJsonIfPossible(txt) {
  const s = (txt || "").trim();
  if (!s) return "";
  if ((s.startsWith("{") && s.endsWith("}")) || (s.startsWith("[") && s.endsWith("]"))) {
    try {
      return JSON.stringify(JSON.parse(s), null, 2);
    } catch (_) {
      return txt;
    }
  }
  return txt;
}

function _applyNetcapStatusUI(st) {
  if (!st) return;
  state.netcapRunning = !!st.running;
  const badge = document.getElementById("netcap-status-badge");
  const btn = document.getElementById("btn-netcap-toggle");
  const caBadge = document.getElementById("netcap-ca-badge");
  const rmCaBtn = document.getElementById("btn-netcap-remove-ca");
  const rootCb = document.getElementById("netcap-root-uid");

  if (badge) {
    if (st.running) {
      const modeLbl = st.capture_mode === "root_uid"
        ? `🔴 Capturing (${st.target_app || "UID"} :${st.port})`
        : `🔴 Capturing (Proxy :${st.port})`;
      badge.textContent = modeLbl;
      badge.className = "badge";
      badge.style.background = "rgba(239,68,68,0.22)";
      badge.style.color = "#f87171";
    } else {
      badge.textContent = "Idle";
      badge.className = "badge";
      badge.style.background = "";
      badge.style.color = "";
    }
  }
  if (btn) {
    if (st.running) {
      btn.textContent = "⏹️ Stop Capture";
      btn.className = "btn btn-danger";
    } else {
      btn.textContent = "▶️ Start Capture";
      btn.className = "btn btn-accent";
    }
  }
  if (caBadge && typeof st.ca_system_installed === "boolean") {
    if (st.ca_system_installed) {
      caBadge.textContent = `🟢 System CA (${st.ca_hash || "OK"})`;
      caBadge.className = "badge";
    } else if (st.ca_user_installed) {
      caBadge.textContent = `🟡 User CA Installed`;
      caBadge.className = "badge badge-warn";
    } else {
      caBadge.textContent = "⚠️ CA Not Installed";
      caBadge.className = "badge badge-warn";
    }
  }
  if (rmCaBtn && typeof st.ca_system_installed === "boolean") {
    rmCaBtn.style.display = st.ca_system_installed ? "inline-flex" : "none";
  }
  if (rootCb && typeof st.has_root === "boolean" && !st.running && !rootCb.dataset.touched) {
    rootCb.checked = !!st.has_root;
  }
  if (st.running) {
    startNetcapPoll();
  } else {
    stopNetcapPoll();
  }
}

async function initNetcapTab() {
  await refreshNetcapStatus(false);
  if (state.selectedSerial && state.netcapAppsLoadedFor !== state.selectedSerial) {
    loadNetcapApps(false);
  }
}

async function refreshNetcapStatus(showFeedback = false) {
  const st = await callApi("network_capture_status", [], showFeedback ? "Network Status" : "", !!showFeedback, false);
  if (st) _applyNetcapStatusUI(st);
}

async function loadNetcapApps(showFeedback = true) {
  const data = await callApi("list_launcher_apps", ["launcher"], showFeedback ? "Load Apps" : "", !!showFeedback, false);
  const dl = document.getElementById("netcap-app-list");
  if (!dl || !data) return;
  const list = Array.isArray(data) ? data : (data.apps || []);
  state.netcapAppsLoadedFor = state.selectedSerial || "loaded";
  dl.innerHTML = list
    .map((a) => {
      const pkg = typeof a === "string" ? a : (a.package || a.pkg || "");
      const lbl = typeof a === "string" ? a : (a.label ? `${a.label} (${pkg})` : pkg);
      return `<option value="${esc(pkg)}">${esc(lbl)}</option>`;
    })
    .join("");
  if (showFeedback) toast(`📱 ${list.length}টি অ্যাপ লোড হয়েছে — তালিকা থেকে বেছে নিন।`);
}

async function toggleNetcapCapture() {
  const rootCb = document.getElementById("netcap-root-uid");
  if (rootCb) rootCb.dataset.touched = "1";
  if (state.netcapRunning) {
    const st = await callApi("stop_network_capture", [], "Stop Capture");
    if (st) _applyNetcapStatusUI(st);
    return;
  }
  const pkg = (document.getElementById("netcap-app")?.value || "").trim();
  const port = parseInt(document.getElementById("netcap-port")?.value || "8888", 10) || 8888;
  const decrypt = !!document.getElementById("netcap-decrypt")?.checked;
  const rootUid = !!document.getElementById("netcap-root-uid")?.checked;
  const blockQuic = !!document.getElementById("netcap-block-quic")?.checked;

  const st = await callApi("start_network_capture", [pkg, port, decrypt, rootUid, blockQuic], "Start Capture");
  if (st) {
    _applyNetcapStatusUI(st);
    startNetcapPoll();
  }
}

function startNetcapPoll() {
  if (state.netcapPollTimer) return;
  state.netcapPollTimer = setInterval(async () => {
    const res = await callApi("poll_network_capture", [state.netcapLastId], "", false, false);
    if (!res) return;
    if (res.status && !res.status.running && state.netcapRunning) {
      _applyNetcapStatusUI(res.status);
    }
    const items = res.items || [];
    if (items.length) {
      for (const it of items) {
        state.netcapItems.push(it);
        if (it.id > state.netcapLastId) state.netcapLastId = it.id;
      }
      if (state.netcapItems.length > 500) {
        state.netcapItems = state.netcapItems.slice(-500);
      }
      renderNetcapTable();
    }
  }, 650);
}

function stopNetcapPoll() {
  if (state.netcapPollTimer) {
    clearInterval(state.netcapPollTimer);
    state.netcapPollTimer = null;
  }
}

function setNetcapQuickFilter(mode, btn) {
  state.netcapQuickFilter = mode || "all";
  const wrap = document.getElementById("netcap-chips");
  if (wrap) wrap.querySelectorAll(".chip-btn").forEach((b) => b.classList.remove("active"));
  if (btn) btn.classList.add("active");
  renderNetcapTable();
}

function renderNetcapTable() {
  const tb = document.getElementById("netcap-tbody");
  const cnt = document.getElementById("netcap-count");
  if (!tb) return;
  const q = (document.getElementById("netcap-filter")?.value || "").trim().toLowerCase();
  const qf = state.netcapQuickFilter || "all";

  const filtered = (state.netcapItems || []).filter((it) => {
    if (qf === "GET" && it.method !== "GET") return false;
    if (qf === "POST" && it.method !== "POST") return false;
    if (qf === "json" && !(it.content_type || "").toLowerCase().includes("json")) return false;
    if (qf === "err" && !(it.mode === "TLS_ERR" || it.status >= 400 || it.error)) return false;
    if (q) {
      const hay = `${it.method} ${it.status} ${it.host} ${it.path} ${it.content_type} ${it.mode}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  if (cnt) cnt.textContent = `${filtered.length} / ${state.netcapItems.length} reqs`;
  if (!filtered.length) {
    tb.innerHTML = `<tr><td colspan="7" class="muted" style="text-align:center;padding:16px;">${
      state.netcapRunning
        ? "⏳ লাইভ ক্যাপচার চালু আছে — ফোনের অ্যাপ ব্যবহার করুন বা '🔄 Relaunch App' ক্লিক করুন..."
        : "কোনো ক্যাপচার করা রিকোয়েস্ট নেই।"
    }</td></tr>`;
    return;
  }

  // Show newest requests at the top!
  const rows = filtered.slice().reverse();
  tb.innerHTML = rows
    .map((it) => {
      const m = (it.method || "").toUpperCase();
      let mCls = "m-tun";
      if (it.mode === "TLS_ERR") mCls = "m-tls";
      else if (m === "GET") mCls = "m-get";
      else if (m === "POST") mCls = "m-post";
      else if (m === "PUT" || m === "PATCH") mCls = "m-put";
      else if (m === "DELETE") mCls = "m-del";

      const st = Number(it.status || 0);
      let stCls = "st-ok";
      let stTxt = st ? String(st) : "TLS";
      if (it.mode === "TLS_ERR" || st >= 400 || st === 0) stCls = "st-err";
      else if (st >= 300) stCls = "st-redir";

      const selCls = state.netcapSelectedId === it.id ? "netcap-row-sel" : "";
      const pathDisp = `${it.host || ""}${it.path || "/"}`;
      return `<tr class="${selCls}" style="cursor:pointer;" onclick="selectNetcapEntry(${it.id})">
        <td class="mono muted">${esc(it.ts)}</td>
        <td><span class="netcap-m ${mCls}">${esc(it.mode === "TLS_ERR" ? "TLS ERR" : m)}</span></td>
        <td><span class="netcap-st ${stCls}">${esc(stTxt)}</span></td>
        <td class="mono netcap-path" title="${esc(it.url)}"><strong>${esc(it.host)}</strong><span class="muted">${esc(it.path)}</span></td>
        <td class="muted" style="font-size:11px;">${esc((it.content_type || it.mode || "").slice(0, 22))}</td>
        <td class="mono muted">${esc(_fmtNetBytes(it.res_size))}</td>
        <td class="mono muted">${esc(it.duration_ms)} ms</td>
      </tr>`;
    })
    .join("");
}

async function selectNetcapEntry(id) {
  state.netcapSelectedId = id;
  renderNetcapTable();
  const detail = await callApi("get_network_request_detail", [id], "", false, true);
  if (!detail) return;
  state.netcapSelectedDetail = detail;
  const panel = document.getElementById("netcap-detail-panel");
  const title = document.getElementById("netcap-detail-title");
  const meta = document.getElementById("netcap-detail-meta");
  if (title) title.textContent = `${detail.method} ${detail.url}`;
  if (meta) {
    meta.textContent = `Status: ${detail.status || "TLS Error"} • Mode: ${detail.mode} • Type: ${detail.content_type || "-"} • Req: ${_fmtNetBytes(detail.req_size)} • Res: ${_fmtNetBytes(detail.res_size)} • ${detail.duration_ms} ms`;
  }
  if (panel) panel.classList.add("open");
  _renderNetcapDetailContent();
}

function switchNetcapDetailTab(tab, btn) {
  state.netcapDetailTab = tab || "res";
  const wrap = document.getElementById("netcap-detail-tabs");
  if (wrap) wrap.querySelectorAll(".chip-btn").forEach((b) => b.classList.remove("active"));
  if (btn) btn.classList.add("active");
  _renderNetcapDetailContent();
}

function _renderNetcapDetailContent() {
  const pre = document.getElementById("netcap-detail-body");
  const d = state.netcapSelectedDetail;
  if (!pre || !d) return;
  const tab = state.netcapDetailTab || "res";
  if (tab === "res") {
    pre.textContent = _prettyJsonIfPossible(d.res_body) || (d.error ? `Error: ${d.error}` : "(Empty Response Body)");
  } else if (tab === "req") {
    pre.textContent = _prettyJsonIfPossible(d.req_body) || "(Empty Request Body)";
  } else if (tab === "hdr") {
    const reqH = (d.req_headers || []).map(([k, v]) => `${k}: ${v}`).join("\n") || "(None)";
    const resH = (d.res_headers || []).map(([k, v]) => `${k}: ${v}`).join("\n") || "(None)";
    pre.textContent = `=== REQUEST HEADERS ===\n${reqH}\n\n=== RESPONSE HEADERS ===\n${resH}`;
  } else if (tab === "curl") {
    pre.textContent = d.curl || "";
  }
}

function closeNetcapDetail() {
  state.netcapSelectedId = null;
  state.netcapSelectedDetail = null;
  const panel = document.getElementById("netcap-detail-panel");
  if (panel) panel.classList.remove("open");
  renderNetcapTable();
}

function copyNetcapUrl() {
  if (state.netcapSelectedDetail && state.netcapSelectedDetail.url) {
    copyText(state.netcapSelectedDetail.url);
  }
}

function copyNetcapCurl() {
  if (state.netcapSelectedDetail && state.netcapSelectedDetail.curl) {
    copyText(state.netcapSelectedDetail.curl);
  }
}

async function clearNetcapItems() {
  await callApi("clear_network_capture", [], "Clear Capture");
  state.netcapItems = [];
  state.netcapLastId = 0;
  closeNetcapDetail();
  renderNetcapTable();
}

async function exportNetcapJson() {
  await callApi("export_network_capture_dialog", [], "Export Capture");
}

async function installNetcapCa(asRoot) {
  const res = await callApi("install_network_ca", [!!asRoot], asRoot ? "Install System CA" : "Push User CA");
  if (res && res.status) _applyNetcapStatusUI(res.status);
}

async function removeNetcapCa() {
  const st = await callApi("remove_network_ca", [], "Remove System CA");
  if (st) _applyNetcapStatusUI(st);
}

async function relaunchNetcapApp() {
  const pkg = (document.getElementById("netcap-app")?.value || "").trim();
  if (!pkg) return toast("আগে Target App ফিল্ডে একটি অ্যাপ সিলেক্ট করুন।", true);
  await callApi("relaunch_captured_app", [pkg], `Relaunch ${pkg}`);
}
function selectExp(i, tr, e) {
  const list = state._expFiltered || [];
  const item = list[i];
  if (!item) return;
  const ctrl = !!(e && (e.ctrlKey || e.metaKey));
  const shift = !!(e && e.shiftKey);

  if (shift && state.explorerAnchorIdx >= 0) {
    const start = Math.min(state.explorerAnchorIdx, i);
    const end = Math.max(state.explorerAnchorIdx, i);
    if (!ctrl) state.explorerSelectedSet.clear();
    for (let k = start; k <= end; k++) {
      if (list[k]) state.explorerSelectedSet.add(list[k].path);
    }
  } else if (ctrl) {
    if (state.explorerSelectedSet.has(item.path)) {
      state.explorerSelectedSet.delete(item.path);
    } else {
      state.explorerSelectedSet.add(item.path);
    }
    state.explorerAnchorIdx = i;
  } else {
    state.explorerSelectedSet.clear();
    state.explorerSelectedSet.add(item.path);
    state.explorerAnchorIdx = i;
  }
  _syncExplorerSelectionUI();
}
function explorerSelectAll() {
  const list = state._expFiltered || [];
  if (!list.length) return;
  if (state.explorerSelectedSet.size === list.length) {
    state.explorerSelectedSet.clear();
  } else {
    list.forEach((item) => state.explorerSelectedSet.add(item.path));
  }
  _syncExplorerSelectionUI();
}
document.addEventListener("keydown", (e) => {
  const mod = e.ctrlKey || e.metaKey;
  const k = e.key.toLowerCase();

  // Always let text selection copy (e.g. Console / Monitor / Properties) work cleanly with Ctrl+C!
  const selObj = window.getSelection ? window.getSelection() : null;
  const selText = selObj ? selObj.toString() : "";
  if (mod && k === "c" && selText) {
    const consoleSel = _getConsoleSelectedText();
    if (consoleSel) {
      e.preventDefault();
      navigator.clipboard.writeText(consoleSel);
      toast("📋 সিলেক্টেড কনসোল টেক্সট কপি হয়েছে!");
    }
    return;
  }

  // Never trigger File Explorer shortcuts if a modal is open or user is selecting inside Console
  if (document.querySelector(".modal-backdrop.open")) return;
  const drawer = document.getElementById("console-drawer");
  if (drawer && selObj && selObj.anchorNode && drawer.contains(selObj.anchorNode)) return;

  const page = document.getElementById("page-files");
  if (!page || !page.classList.contains("active")) return;
  if (e.key === "Escape") {
    hideExpCtxMenu();
    return;
  }
  const tag = ((document.activeElement && document.activeElement.tagName) || "").toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
  if (mod && k === "a") { e.preventDefault(); explorerSelectAll(); }
  else if (mod && k === "c") { e.preventDefault(); explorerCopy(); }
  else if (mod && k === "x") { e.preventDefault(); explorerCut(); }
  else if (mod && k === "v") { e.preventDefault(); explorerPaste(); }
  else if (e.key === "F2") { e.preventDefault(); explorerRename(); }
  else if (e.key === "Delete") { e.preventDefault(); explorerDelete(); }
  else if (e.key === "Backspace") { e.preventDefault(); explorerUp(); }
});
function isImageName(name) {
  const ext = (String(name || "").split(".").pop() || "").toLowerCase();
  return ["jpg", "jpeg", "png", "webp", "gif", "bmp"].includes(ext);
}

/* ─── Hover Image Preview with Instant Cancel & Lightweight Canvas Thumbnail Cache ─── */
state.thumbCache = new Map();
state.hoverTimer = null;
state.hoverPath = "";
state.hoverLoading = false;

function _makeThumbDataUrl(dataUrl, maxDim = 260) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const w = img.naturalWidth || maxDim;
        const h = img.naturalHeight || maxDim;
        const scale = Math.min(1, maxDim / Math.max(w, h));
        const cw = Math.max(1, Math.round(w * scale));
        const ch = Math.max(1, Math.round(h * scale));
        const canvas = document.createElement("canvas");
        canvas.width = cw;
        canvas.height = ch;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, cw, ch);
        resolve(canvas.toDataURL("image/jpeg", 0.72));
      } catch (_) {
        resolve(dataUrl);
      }
    };
    img.onerror = () => resolve(dataUrl);
    img.src = dataUrl;
  });
}

function _positionHoverCard(e) {
  const card = document.getElementById("hover-preview");
  if (!card || !e) return;
  const pad = 16;
  const cardW = card.offsetWidth || 264;
  const cardH = card.offsetHeight || 280;
  let x = e.clientX + pad;
  let y = e.clientY + pad;
  if (x + cardW > window.innerWidth - 10) x = Math.max(10, e.clientX - cardW - pad);
  if (y + cardH > window.innerHeight - 10) y = Math.max(10, window.innerHeight - cardH - 10);
  card.style.left = `${x}px`;
  card.style.top = `${y}px`;
}

function _showHoverCard(e, dataUrl, metaText) {
  const card = document.getElementById("hover-preview");
  const img = document.getElementById("hover-preview-img");
  const meta = document.getElementById("hover-preview-meta");
  if (!card || !img || !meta) return;
  if (dataUrl) {
    img.src = dataUrl;
    img.style.display = "block";
  } else {
    img.style.display = "none";
  }
  meta.textContent = metaText;
  card.classList.add("open");
  _positionHoverCard(e);
}

function onExpHoverEnter(i, e) {
  if (state.settings && state.settings.hover_preview_enabled === false) return;
  const item = (state._expFiltered || [])[i];
  if (!item || item.type === "dir" || !isImageName(item.name)) return;
  if (state.hoverTimer) {
    clearTimeout(state.hoverTimer);
    state.hoverTimer = null;
  }
  if (state.hoverLoading) {
    callApi("cancel_preview", [], "", false, false);
  }
  state.hoverPath = item.path;
  const lastEvent = { clientX: e.clientX, clientY: e.clientY };

  const cached = state.thumbCache.get(item.path);
  if (cached) {
    _showHoverCard(lastEvent, cached.data_url, `${item.name}${cached.size ? ` • ${cached.size}` : ""}`);
    return;
  }

  const delayMs = Math.max(150, Number((state.settings && state.settings.hover_preview_delay_ms) || 1000));
  const maxMb = Math.max(1, Number((state.settings && state.settings.hover_preview_max_mb) || 5));

  state.hoverTimer = setTimeout(async () => {
    if (state.hoverPath !== item.path) return;
    state.hoverLoading = true;
    _showHoverCard(lastEvent, "", `⏳ Loading ${item.name}...`);
    const data = await callApi("preview_remote_image", [item.path, maxMb, _isExplorerRoot()], "", false, false);
    state.hoverLoading = false;
    if (state.hoverPath !== item.path || (data && data.cancelled)) return;
    if (!data || !data.data_url) {
      _showHoverCard(lastEvent, "", `ℹ️ ডাবল-ক্লিক করে ফুল প্রিভিউ দেখুন (${item.size || item.name})`);
      return;
    }
    const thumbUrl = await _makeThumbDataUrl(data.data_url, 260);
    if (state.hoverPath !== item.path) return;
    if (state.thumbCache.size >= 40) {
      const oldestKey = state.thumbCache.keys().next().value;
      state.thumbCache.delete(oldestKey);
    }
    const entry = { data_url: thumbUrl, size: data.size || item.size || "" };
    state.thumbCache.set(item.path, entry);
    _showHoverCard(lastEvent, entry.data_url, `${item.name}${entry.size ? ` • ${entry.size}` : ""}`);
  }, delayMs);
}

function onExpHoverMove(e) {
  const card = document.getElementById("hover-preview");
  if (card && card.classList.contains("open")) {
    _positionHoverCard(e);
  }
}

function onExpHoverLeave() {
  if (state.hoverTimer) {
    clearTimeout(state.hoverTimer);
    state.hoverTimer = null;
  }
  if (state.hoverLoading) {
    state.hoverLoading = false;
    callApi("cancel_preview", [], "", false, false);
  }
  state.hoverPath = "";
  const card = document.getElementById("hover-preview");
  if (card) card.classList.remove("open");
}
function dblClickExp(i) {
  const item = (state._expFiltered || [])[i];
  if (!item) return;
  state.explorerSelected = item;
  if (item.type === "dir") explorerGo(item.path);
  else if (isImageName(item.name)) explorerPreview();
  else if (isTextFileName(item.name)) explorerEditText();
  else explorerDownload();
}

/* ─── Live Transfer Progress Bar & Cancel ─── */
function startTransferPoll() {
  const box = document.getElementById("xfer-box");
  if (box) box.classList.add("active");
  if (state.xferTimer) return;
  state.xferTimer = setInterval(async () => {
    const st = await callApi("poll_transfer_progress", [], "", false, false);
    if (!st) return;
    const lbl = document.getElementById("xfer-label");
    const meta = document.getElementById("xfer-meta");
    const fill = document.getElementById("xfer-fill");
    if (lbl) lbl.textContent = `⏳ ${st.label || "Transferring..."}`;
    if (meta) meta.textContent = `${st.pct || 0}% • ${st.done || "0 B"} / ${st.total || "?"} • ${st.speed || "0 B/s"}`;
    if (fill) fill.style.width = `${Math.min(100, Math.max(0, st.pct || 0))}%`;

    if (!st.active) {
      clearInterval(state.xferTimer);
      state.xferTimer = null;
      if (st.error) {
        logConsole("❌ Transfer", st.error, true);
        toast(st.error, true);
      } else if (st.finished_msg) {
        logConsole("✔ Transfer", st.finished_msg);
        toast(st.finished_msg);
        if (st.refresh_dir) explorerGo(st.refresh_dir, false);
      }
      setTimeout(() => {
        if (!state.xferTimer && box) box.classList.remove("active");
      }, 1500);
    }
  }, 260);
}
async function cancelTransfer() {
  await callApi("cancel_transfer", [], "Cancel Transfer");
}
async function explorerDownload() {
  const selected = _getSelectedExpItems();
  if (!selected.length) return toast("ডাউনলোডের জন্য একটি বা একাধিক ফাইল/ফোল্ডার সিলেক্ট করুন।", true);
  if (selected.length === 1) {
    const it = selected[0];
    const res = await callApi("download_item_dialog", [it.path, it.type === "dir", _isExplorerRoot()], "Download");
    if (res && res.started) startTransferPoll();
    return;
  }
  const payload = selected.map((it) => ({ path: it.path, is_dir: it.type === "dir", name: it.name }));
  const res = await callApi("download_items_dialog", [payload, _isExplorerRoot()], `Download (${selected.length} items)`);
  if (res && res.started) startTransferPoll();
}
async function explorerUpload() {
  const cur = document.getElementById("exp-path").value || "/sdcard";
  const res = await callApi("upload_here_dialog", [cur, _isExplorerRoot()], "Upload");
  if (res && res.started) startTransferPoll();
}
async function explorerPreview() {
  if (!state.explorerSelected || state.explorerSelected.type === "dir") {
    return toast("প্রিভিউ করার জন্য একটি ইমেজ ফাইল সিলেক্ট করুন।", true);
  }
  const data = await callApi("preview_remote_image", [state.explorerSelected.path, 15, _isExplorerRoot()], "Image Preview", false);
  if (!data || !data.data_url) return;
  document.getElementById("shot-title").textContent = `🖼️ ${data.filename}${data.size ? ` (${data.size})` : ""}`;
  const camTools = document.getElementById("shot-cam-tools");
  if (camTools) camTools.style.display = "none";
  document.getElementById("shot-img").src = data.data_url;
  document.getElementById("shot-modal").classList.add("open");
}

function initDropZone() {
  const dz = document.getElementById("drop-zone");
  if (!dz) return;
  ["dragenter", "dragover"].forEach((ev) => {
    dz.addEventListener(ev, (e) => {
      e.preventDefault();
      e.stopPropagation();
      dz.classList.add("dragover");
    });
  });
  ["dragleave", "drop"].forEach((ev) => {
    dz.addEventListener(ev, (e) => {
      e.preventDefault();
      e.stopPropagation();
      dz.classList.remove("dragover");
    });
  });
  dz.addEventListener("drop", async (e) => {
    const files = Array.from((e.dataTransfer && e.dataTransfer.files) || []);
    if (!files.length) return;
    const f = files[0];
    if (f.size > 150 * 1024 * 1024) {
      return toast("Drag & Drop ফাইল ১৫০ MB-এর বেশি — 'Upload Here' বাটন ব্যবহার করুন।", true);
    }
    const cur = document.getElementById("exp-path").value || "/sdcard/Download";
    toast(`📥 Reading ${f.name}...`);
    const reader = new FileReader();
    reader.onload = async () => {
      const res = await callApi("upload_dropped_file", [cur, f.name, String(reader.result || ""), _isExplorerRoot()], `Drop: ${f.name}`);
      if (res && res.started) startTransferPoll();
    };
    reader.onerror = () => toast("ফাইল পড়া যায়নি।", true);
    reader.readAsDataURL(f);
  });
}
async function explorerNewFolder() {
  const name = prompt("নতুন ফোল্ডারের নাম লিখুন:");
  if (!name || !name.trim()) return;
  const cur = (document.getElementById("exp-path").value || "/sdcard").replace(/\/+$/, "");
  const full = cur === "/" ? `/${name.trim()}` : `${cur}/${name.trim()}`;
  const res = await callApi("mkdir", [full, _isExplorerRoot()], "Create Folder");
  if (res !== null) explorerGo(cur || "/", false);
}
async function explorerRename() {
  const selected = _getSelectedExpItems();
  if (selected.length !== 1) return toast("রিনেম করার জন্য ঠিক ১টি আইটেম সিলেক্ট করুন।", true);
  const item = selected[0];
  const newName = prompt("নতুন নাম লিখুন:", item.name);
  if (!newName || !newName.trim() || newName.trim() === item.name) return;
  const cur = (document.getElementById("exp-path").value || "/sdcard").replace(/\/+$/, "");
  const dst = cur === "/" ? `/${newName.trim()}` : `${cur}/${newName.trim()}`;
  const res = await callApi("rename_path", [item.path, dst, _isExplorerRoot()], "Rename");
  if (res !== null) explorerGo(cur || "/", false);
}
async function explorerDelete() {
  const selected = _getSelectedExpItems();
  if (!selected.length) return toast("ডিলিট করার জন্য আইটেম সিলেক্ট করুন।", true);
  const cur = document.getElementById("exp-path").value || (state.settings && state.settings.explorer_home) || "/sdcard";
  const useRoot = _isExplorerRoot();
  const askConfirm = !(state.settings && state.settings.confirm_delete === false);
  if (selected.length === 1) {
    if (askConfirm && !confirm(`আপনি কি নিশ্চিতভাবে ডিলিট করতে চান?\n${selected[0].path}`)) return;
    const res = await callApi("delete_path", [selected[0].path, useRoot], "Delete");
    if (res !== null) explorerGo(cur, false);
    return;
  }
  const preview = selected.slice(0, 5).map((it) => `• ${it.name}`).join("\n");
  const extra = selected.length > 5 ? `\n... এবং আরও ${selected.length - 5}টি` : "";
  if (askConfirm && !confirm(`আপনি কি নিশ্চিতভাবে মোট ${selected.length}টি আইটেম ডিলিট করতে চান?\n\n${preview}${extra}`)) return;
  const res = await callApi("delete_paths", [selected.map((it) => it.path), useRoot], `Delete (${selected.length} items)`);
  if (res !== null) explorerGo(cur, false);
}
async function takeScreenshot() {
  const data = await callApi("take_screenshot", [], "Screenshot");
  if (!data || !data.data_url) return;
  document.getElementById("shot-title").textContent = `📸 ${data.filename}`;
  const camTools = document.getElementById("shot-cam-tools");
  if (camTools) camTools.style.display = "none";
  document.getElementById("shot-img").src = data.data_url;
  document.getElementById("shot-modal").classList.add("open");
}

/* ─── Monitor, Screen Share & Controls ─── */
async function runMonitor(kind) {
  const data = await callApi("monitor_query", [kind], `Monitor: ${kind}`, false);
  if (data !== null) document.getElementById("monitor-out").textContent = data || "(No output)";
}
function applyScrcpyPreset() {
  const val = document.getElementById("scrcpy-preset").value;
  if (val) {
    document.getElementById("scrcpy-custom").value = val;
  }
}
function _getScreenOffOpts() {
  return {
    res: document.getElementById("soff-res")?.value || "720",
    fps: document.getElementById("soff-fps")?.value || "30",
    bitrate: document.getElementById("soff-bitrate")?.value || "2M",
    audio: document.getElementById("soff-audio")?.value || "silent_all",
    codec: document.getElementById("soff-codec")?.value || "h264",
    stay_awake: !!document.getElementById("soff-stay")?.checked,
    power_off_close: !!document.getElementById("soff-lock")?.checked,
    always_top: !!document.getElementById("soff-top")?.checked,
    read_only: !!document.getElementById("soff-ro")?.checked,
    lock_touch: !!document.getElementById("scrcpy-lock-touch")?.checked,
  };
}
function updateScreenOffPreview() {
  const o = _getScreenOffOpts();
  const parts = ["-S"];
  if (o.res !== "orig") parts.push(`-m ${o.res}`);
  parts.push(`--max-fps ${o.fps}`, `-b ${o.bitrate}`);
  if (o.audio === "silent_all" || o.audio === "off") parts.push("--no-audio");
  else parts.push(`--audio-bit-rate=${o.audio}`);
  if (o.codec === "h265") parts.push("--video-codec=h265");
  if (o.stay_awake) parts.push("-w");
  if (o.power_off_close) parts.push("--power-off-on-close");
  if (o.always_top) parts.push("--always-on-top");
  if (o.read_only) parts.push("-n");
  if (o.audio === "silent_all") parts.push(" [🔇 Phone+PC Silent]");
  const el = document.getElementById("soff-cmd-preview");
  if (el) el.textContent = parts.join(" ");
}
async function launchScreenOffMirror() {
  const opts = _getScreenOffOpts();
  await callApi("start_screen_off_scrcpy", [opts], "Screen-Off Mirror");
}
async function startScrcpy(mode) {
  const custom = document.getElementById("scrcpy-custom").value || "";
  const lockTouch = !!document.getElementById("scrcpy-lock-touch")?.checked;
  await callApi("start_scrcpy", [mode, custom, lockTouch], `scrcpy (${mode})`);
}
async function stopScrcpy() { await callApi("stop_scrcpy", [], "Stop scrcpy"); }
async function launchVirtualDisplay() {
  const pkg = document.getElementById("vd-pkg").value.trim();
  const size = document.getElementById("vd-size").value;
  await callApi("launch_virtual_display", [pkg, size], "Virtual Display");
}
async function sysToggle(kind, val) { await callApi("system_toggle", [kind, val], `Control: ${kind}`); }

/* ─── Profiles ─── */
async function loadProfiles() {
  const data = await callApi("list_profiles", [], "", false);
  if (!data) return;
  const lk = document.getElementById("prof-lock");
  const pr = document.getElementById("prof-proc");
  if (!lk.options.length) {
    lk.innerHTML = data.lock_types.map((t) => `<option>${esc(t)}</option>`).join("");
    pr.innerHTML = data.unlock_processes.map((t) => `<option>${esc(t)}</option>`).join("");
  }
  state.profiles = data.profiles || [];
  const tbody = document.getElementById("prof-tbody");
  tbody.innerHTML = state.profiles
    .map(
      (p, i) => `<tr onclick="fillProfileIdx(${i})">
      <td><strong>${esc(p.name)}</strong></td>
      <td>${esc(p.lock_type)}</td>
      <td class="muted">${esc(p.unlock_process)}</td>
      <td><button class="btn btn-danger btn-sm" onclick="event.stopPropagation();deleteProfileIdx(${i})">🗑️</button></td>
    </tr>`
    )
    .join("");
}
function fillProfileIdx(i) {
  const p = (state.profiles || [])[i];
  if (p) fillProfile(p);
}
function fillProfile(p) {
  document.getElementById("prof-fp").value = p.fingerprint || "";
  document.getElementById("prof-name").value = p.name || "";
  document.getElementById("prof-lock").value = p.lock_type || "PIN";
  document.getElementById("prof-proc").value = p.unlock_process || "";
  document.getElementById("prof-val").value = p.unlock_value || "";
  document.getElementById("prof-coords").value = p.swipe_coords || "auto";
}
async function detectProfile() {
  const data = await callApi("detect_profile", [], "Detect Device Profile");
  if (!data) return;
  if (data.profile) fillProfile(data.profile);
  else {
    document.getElementById("prof-fp").value = data.fingerprint || "";
    document.getElementById("prof-name").value = data.model || "";
  }
}
async function saveProfile() {
  const prof = {
    fingerprint: document.getElementById("prof-fp").value.trim(),
    name: document.getElementById("prof-name").value.trim(),
    lock_type: document.getElementById("prof-lock").value,
    unlock_process: document.getElementById("prof-proc").value,
    unlock_value: document.getElementById("prof-val").value,
    swipe_coords: document.getElementById("prof-coords").value.trim() || "auto",
  };
  await callApi("save_profile", [prof], "Save Profile");
  loadProfiles();
}
async function deleteProfileIdx(i) {
  const p = (state.profiles || [])[i];
  if (!p) return;
  await deleteProfile(p.fingerprint);
}
async function deleteProfile(fp) {
  if (!confirm("প্রোফাইলটি ডিলিট করবেন?")) return;
  await callApi("delete_profile", [fp], "Delete Profile");
  loadProfiles();
}
async function oneClickUnlock() { await callApi("one_click_unlock", [], "1-Click Unlock"); }

/* ─── Comms (Notifications, SMS/OTP & Calls) ─── */
async function loadNotifications() {
  const items = await callApi("list_notifications", [], "Notifications");
  if (!items) return;
  state.notifications = items;
  document.getElementById("notif-tbody").innerHTML = items
    .map(
      (n, i) => `<tr onclick="copyNotifIdx(${i})">
      <td class="mono muted">${esc(n.package)}</td>
      <td><strong>${esc(n.title)}</strong></td>
      <td>${esc(n.text)}</td>
    </tr>`
    )
    .join("");
}
function copyNotifIdx(i) {
  const n = (state.notifications || [])[i];
  if (n) copyText(n.text || n.title || "");
}
async function loadSms() {
  const items = await callApi("list_sms", [], "SMS Inbox");
  if (!items) return;
  state.sms = items;
  document.getElementById("sms-tbody").innerHTML = items
    .map(
      (s, i) => `<tr onclick="copySmsIdx(${i})">
      <td><strong>${esc(s.address)}</strong></td>
      <td>${s.otp ? `<span class="badge">${esc(s.otp)}</span>` : "-"}</td>
      <td>${esc(s.body)}</td>
      <td class="mono muted">${esc(s.date)}</td>
    </tr>`
    )
    .join("");
}
function copySmsIdx(i) {
  const s = (state.sms || [])[i];
  if (s) copyText(s.otp || s.body || "");
}
async function loadCalls() {
  const items = await callApi("list_call_logs", [], "Call Logs");
  if (!items) return;
  state.calls = items;
  document.getElementById("calls-tbody").innerHTML = items
    .map(
      (c, i) => `<tr onclick="pickCallIdx(${i})">
      <td class="mono"><strong>${esc(c.number)}</strong></td>
      <td>${esc(c.name)}</td>
      <td>${esc(c.type)}</td>
      <td class="mono muted">${esc(c.duration)}</td>
      <td class="mono muted">${esc(c.date)}</td>
    </tr>`
    )
    .join("");
}
function pickCallIdx(i) {
  const c = (state.calls || [])[i];
  if (c) document.getElementById("dial-num").value = c.number || "";
}
async function dialNumber() {
  const n = document.getElementById("dial-num").value.trim();
  if (n) await callApi("dial_number", [n], `Dial ${n}`);
}
async function callAction(act) { await callApi("call_action", [act], `Call ${act}`); }
function copyText(txt) {
  navigator.clipboard.writeText(txt);
  toast(`কপি হয়েছে: ${txt.slice(0, 36)}`);
}

/* ─── Device SIM & Phone Number(s) ─── */
function renderSimCards(sims) {
  state.sims = Array.isArray(sims) ? sims : [];
  const primary = state.sims.find((s) => s.number && String(s.number).trim())?.number || "";
  state.primaryPhone = primary;

  // 1. Update Top HUD quick-copy pill
  const hudPill = document.getElementById("hud-phone-pill");
  const hudVal = document.getElementById("hud-phone");
  if (hudPill && hudVal) {
    if (primary) {
      hudVal.textContent = primary;
      hudPill.style.display = "inline-flex";
    } else {
      hudPill.style.display = "none";
    }
  }

  // 2. Render Remote & Controls SIM card grid
  const wrap = document.getElementById("sim-cards");
  if (wrap) {
    if (!state.sims.length) {
      wrap.innerHTML = `<div class="muted">কোনো Active SIM পাওয়া যায়নি। চাইলে ডানপাশের "➕ Add Number" দিয়ে এই ফোনের নম্বর সেভ করে রাখতে পারেন।</div>`;
    } else {
      wrap.innerHTML = state.sims
        .map((s, i) => {
          const num = (s.number || "").trim();
          const srcLabel = s.source ? `<span class="badge">${esc(s.source)}</span>` : "";
          const hint = s.redacted
            ? "Android সিকিউরিটি নম্বর হাইড করেছে — USSD দিয়ে দেখে একবার সেভ করুন"
            : "SIM কার্ডে নম্বর সেভ নেই — USSD দিয়ে দেখে একবার সেভ করুন";
          const ussdBtn = s.ussd
            ? `<button class="btn btn-sm" onclick="dialUssdIdx(${i})" title="ফোনে ${esc(s.ussd)} ডায়াল করে নম্বর দেখুন">📞 ${esc(s.ussd)}</button>`
            : "";
          return `<div class="sim-card">
            <div class="sim-info">
              <div class="sim-meta">
                <span class="badge">SIM ${esc(s.slot)}</span>
                <strong>${esc(s.carrier || ("SIM " + s.slot))}</strong>
                ${srcLabel}
              </div>
              ${
                num
                  ? `<div class="sim-num mono">${esc(num)}</div>`
                  : `<div class="sim-num empty">${esc(hint)}</div>`
              }
            </div>
            <div class="sim-actions">
              ${num ? `<button class="btn btn-accent btn-sm" onclick="copySimIdx(${i})">📋 Copy</button>` : ussdBtn}
              <button class="btn btn-sm" onclick="editSimIdx(${i})" title="নম্বর সেভ/এডিট করুন">✏️ ${num ? "Edit" : "Save"}</button>
            </div>
          </div>`;
        })
        .join("");
    }
  }

  // 3. Render compact strip in Comms → Calls & Dialer
  const strip = document.getElementById("comms-sim-strip");
  if (strip) {
    const withNum = state.sims
      .map((s, i) => ({ s, i }))
      .filter(({ s }) => (s.number || "").trim());
    if (withNum.length) {
      strip.style.display = "flex";
      strip.innerHTML =
        `<span class="muted">My Number:</span>` +
        withNum
          .map(
            ({ s, i }) =>
              `<button class="btn btn-sm" onclick="copySimIdx(${i})" title="Click to copy">📱 SIM ${esc(s.slot)} (${esc(s.carrier)}): <span class="mono">${esc(s.number)}</span> 📋</button>`
          )
          .join("");
    } else {
      strip.innerHTML = "";
      strip.style.display = "none";
    }
  }
}

async function loadPhoneNumbers(silent = false) {
  const expectedSerial = state.selectedSerial || "";
  const data = await callApi("get_phone_numbers", [], silent ? "" : "Detect SIM & Phone Number", !silent, !silent);
  if (!data) return;
  if (expectedSerial && state.selectedSerial && state.selectedSerial !== expectedSerial) return;
  state.lastSimSerial = data.serial || expectedSerial;
  renderSimCards(data.sims || []);
}

function copyPrimaryPhone() {
  if (state.primaryPhone) copyText(state.primaryPhone);
}

function copySimIdx(i) {
  const s = (state.sims || [])[i];
  if (s && s.number) copyText(s.number);
}

async function dialUssdIdx(i) {
  const s = (state.sims || [])[i];
  if (s && s.ussd) {
    await callApi("dial_number", [s.ussd], `USSD ${s.ussd}`);
  }
}

async function editSimIdx(i) {
  const s = (state.sims || [])[i];
  if (!s) return;
  await editSimNumber(s.slot, s.number || "", s.carrier || "");
}

async function editSimNumber(slot = 1, currentVal = "", carrier = "") {
  const label = carrier ? `SIM ${slot} (${carrier})` : `SIM ${slot}`;
  const val = prompt(
    `${label}-এর মোবাইল নম্বর লিখুন (এই ডিভাইসের জন্য স্থায়ীভাবে সেভ থাকবে; খালি রেখে OK দিলে মুছে যাবে):`,
    currentVal || ""
  );
  if (val === null) return;
  const data = await callApi("save_phone_number", [Number(slot) || 1, val.trim()], `Save ${label} Number`);
  if (data && data.sims) {
    renderSimCards(data.sims);
  }
}

/* ─── Macros & Physical Action Recorder ─── */
async function loadMacros() {
  const data = await callApi("list_macros", [], "", false);
  if (!data) return;
  state.macros = data.macros || {};
  const sel = document.getElementById("macro-select");
  const prev = sel.value;
  sel.innerHTML = (data.names || []).map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join("");
  if (prev && state.macros[prev]) sel.value = prev;
  if (!state.recording && sel.value && !state.macroSteps.length) {
    onSelectMacro();
  }
}
function onSelectMacro() {
  const name = document.getElementById("macro-select").value;
  document.getElementById("macro-name").value = name;
  state.macroSteps = JSON.parse(JSON.stringify(state.macros[name] || []));
  renderMacroSteps();
}
function renderMacroSteps() {
  document.getElementById("macro-step-count").textContent = `${state.macroSteps.length} steps`;
  document.getElementById("macro-tbody").innerHTML = state.macroSteps
    .map(
      (s, i) => `<tr>
      <td class="mono muted">${i + 1}</td>
      <td><span class="badge">${esc(s.action)}</span></td>
      <td class="mono">${esc(s.arg || "")}</td>
      <td class="muted">${esc(s.note || "")}</td>
      <td>
        <button class="btn btn-sm" onclick="moveStep(${i},-1)">⬆</button>
        <button class="btn btn-sm" onclick="moveStep(${i},1)">⬇</button>
        <button class="btn btn-danger btn-sm" onclick="removeStep(${i})">✕</button>
      </td>
    </tr>`
    )
    .join("");
}
function addMacroStep() {
  const action = document.getElementById("step-act").value;
  const arg = document.getElementById("step-arg").value.trim();
  state.macroSteps.push({ action, arg, note: "" });
  document.getElementById("step-arg").value = "";
  renderMacroSteps();
}
function removeStep(i) { state.macroSteps.splice(i, 1); renderMacroSteps(); }
function moveStep(i, dir) {
  const j = i + dir;
  if (j < 0 || j >= state.macroSteps.length) return;
  [state.macroSteps[i], state.macroSteps[j]] = [state.macroSteps[j], state.macroSteps[i]];
  renderMacroSteps();
}
function clearMacroSteps() { state.macroSteps = []; renderMacroSteps(); }

async function saveMacro() {
  const name = (document.getElementById("macro-name").value || "").trim();
  if (!name) return toast("ম্যাক্রোর নাম দিন।", true);
  await callApi("save_macro", [name, state.macroSteps], "Save Macro");
  await loadMacros();
  document.getElementById("macro-select").value = name;
}
async function deleteMacro() {
  const name = (document.getElementById("macro-name").value || "").trim();
  if (!name || !confirm(`'${name}' ডিলিট করবেন?`)) return;
  await callApi("delete_macro", [name], "Delete Macro");
  state.macroSteps = [];
  await loadMacros();
  renderMacroSteps();
}
async function runMacro() {
  const loop = parseInt(document.getElementById("macro-loop").value || "1", 10);
  await callApi("run_macro", [state.macroSteps, loop], `Run Macro (x${loop})`);
}
async function stopMacro() { await callApi("stop_macro", [], "Stop Macro"); }

async function toggleRecording() {
  const btn = document.getElementById("btn-rec");
  const pauseBtn = document.getElementById("btn-rec-pause");
  const badge = document.getElementById("rec-badge");
  const statusEl = document.getElementById("rec-status");

  if (state.recording) {
    await callApi("stop_recording", [], "Stop Recording");
    state.recording = false;
    state.paused = false;
    if (state.recPollTimer) clearInterval(state.recPollTimer);
    btn.textContent = "🔴 Start Recording";
    pauseBtn.disabled = true;
    pauseBtn.textContent = "⏸️ Pause";
    badge.style.display = "none";
    statusEl.textContent = `⏹️ Stopped — মোট ${state.macroSteps.length}টি স্টেপ রেডি।`;
    return;
  }

  const mode = document.getElementById("rec-mode").value;
  const waits = document.getElementById("rec-waits").checked;
  const apps = document.getElementById("rec-apps").checked;
  const res = await callApi("start_recording", [mode, waits, apps], "Start Recording");
  if (!res) return;

  state.recording = true;
  state.paused = false;
  btn.textContent = "⏹️ Stop Recording";
  pauseBtn.disabled = false;
  badge.style.display = "inline-flex";
  document.getElementById("rec-badge-txt").textContent = "REC";
  statusEl.textContent = `🔴 Recording (${mode}) | ${res.screen}`;

  state.recPollTimer = setInterval(async () => {
    const p = await callApi("poll_recorder_events", [], "", false);
    if (!p || !p.events || !p.events.length) return;
    let changed = false;
    for (const ev of p.events) {
      if (ev.kind === "step") {
        state.macroSteps.push(ev.step);
        logConsole("Recorded", ev.log);
        changed = true;
      } else if (ev.kind === "replace") {
        while (state.macroSteps.length && state.macroSteps[state.macroSteps.length - 1].action === "wait") {
          state.macroSteps.pop();
        }
        if (state.macroSteps.length && ["tap", "tap_text"].includes(state.macroSteps[state.macroSteps.length - 1].action)) {
          state.macroSteps[state.macroSteps.length - 1] = ev.step;
        } else {
          state.macroSteps.push(ev.step);
        }
        logConsole("Recorded", ev.log);
        changed = true;
      } else if (ev.kind === "status") {
        statusEl.textContent = ev.message;
        logConsole("Recorder", ev.message);
      }
    }
    if (changed) {
      renderMacroSteps();
      const box = document.querySelector("#page-macro .table-box");
      if (box) box.scrollTop = box.scrollHeight;
    }
  }, 260);
}

async function togglePauseRecording() {
  const res = await callApi("toggle_pause_recording", [], "Recorder Pause");
  if (!res) return;
  state.paused = !!res.paused;
  document.getElementById("btn-rec-pause").textContent = state.paused ? "▶️ Resume" : "⏸️ Pause";
  document.getElementById("rec-badge-txt").textContent = state.paused ? "PAUSED" : "REC";
}

/* ─── Full Parity Handlers (Logs, Apps, Files, Monitor, scrcpy, WiFi & Live) ─── */
async function saveConsole() {
  const txt = document.getElementById("console-body").innerText || "";
  await callApi("save_console_dialog", [txt], "Save Console");
}
async function checkConnection() { await callApi("check_connection", [], "Check Connection"); }
async function waitDevice() {
  toast("ডিভাইসের জন্য অপেক্ষা করা হচ্ছে...");
  await callApi("wait_device", [], "Wait Device");
  refreshDevices();
}
async function fetchLogs() {
  const lines = parseInt(document.getElementById("log-lines").value || "150", 10);
  const mode = document.getElementById("log-mode").value;
  const kw = document.getElementById("log-kw").value;
  await callApi("fetch_logs", [lines, mode, kw], `Logcat (${mode})`, false);
  toast("Logcat কনসোলে লোড হয়েছে!");
}

async function batchInstallApk() { await callApi("batch_install_dialog", [], "Batch Install APKs"); }
async function currentActivity() { await callApi("current_activity", [], "Current Activity"); }
async function packageInfo() {
  const pkg = document.getElementById("sel-pkg").value.trim();
  if (!pkg) return toast("প্রথমে একটি অ্যাপ সিলেক্ট করুন।", true);
  await callApi("package_info", [pkg], `Info: ${pkg}`, false);
  toast("Package Info কনসোলে লোড হয়েছে!");
}
async function backupApk() {
  const pkg = document.getElementById("sel-pkg").value.trim();
  if (!pkg) return toast("প্রথমে একটি অ্যাপ সিলেক্ট করুন।", true);
  await callApi("backup_apk_dialog", [pkg], "Backup APK");
}

async function burstScreenshots() { await callApi("burst_screenshots", [3], "Burst Screenshots"); }
async function recordScreen() {
  const sec = parseInt(document.getElementById("rec-sec").value || "10", 10);
  toast(`🎥 ${sec}s স্ক্রিন রেকর্ডিং শুরু হচ্ছে...`);
  await callApi("record_screen", [sec], "Record Screen");
}
async function syncFolder(dir) {
  const rem = document.getElementById("exp-path").value.trim() || "/sdcard/Download";
  const res = await callApi("sync_folder_dialog", [rem, dir], `Sync Folder (${dir})`);
  if (res && res.started) startTransferPoll();
}
function startAutoSyncPollLoop() {
  if (state.autoSyncTimer) return;
  state.autoSyncTimer = setInterval(async () => {
    const res = await callApi("poll_auto_sync", [], "", false, false);
    if (!res) return;
    if (res.events && res.events.length) {
      logConsole("Auto-Sync", res.events.join("\n"));
    }
    if (!res.active) stopAutoSyncPollLoop();
  }, 1200);
}
function stopAutoSyncPollLoop() {
  if (state.autoSyncTimer) {
    clearInterval(state.autoSyncTimer);
    state.autoSyncTimer = null;
  }
}
async function toggleAutoSync() {
  const rem = document.getElementById("exp-path").value.trim() || "/sdcard/Download";
  const res = await callApi("toggle_auto_sync", [rem], "Auto-Sync Watch");
  if (!res) return;
  const btn = document.getElementById("btn-autosync");
  btn.textContent = res.active ? "⏹️ Stop Auto-Sync" : "👁️ Auto-Sync Watch";
  btn.className = res.active ? "btn btn-danger" : "btn btn-blue";
  if (res.active) startAutoSyncPollLoop();
  else stopAutoSyncPollLoop();
}

async function appsWithSize() {
  const data = await callApi("apps_with_size", [], "Apps & APK Paths", false);
  if (data !== null) document.getElementById("monitor-out").textContent = data;
}
function toggleLivePerf() {
  const btn = document.getElementById("btn-live-perf");
  if (state.livePerfTimer) {
    clearInterval(state.livePerfTimer);
    state.livePerfTimer = null;
    btn.textContent = "▶️ Start Live Monitor";
    btn.className = "btn btn-accent btn-sm";
    toast("Live Performance Monitor বন্ধ হয়েছে।");
    return;
  }
  btn.textContent = "⏹️ Stop Live Monitor";
  btn.className = "btn btn-danger btn-sm";
  const tick = async () => {
    const snap = await callApi("perf_snapshot", [], "", false);
    if (snap) document.getElementById("monitor-out").textContent = snap;
  };
  tick();
  state.livePerfTimer = setInterval(tick, 3000);
  toast("Live Performance Monitor চালু হয়েছে!");
}

async function multiDeviceScrcpy() { await callApi("multi_device_scrcpy", [], "Multi-Device scrcpy"); }
function _getRecAudioSrc() { return document.getElementById("rec-audio-src")?.value || "auto"; }
async function scrcpyRecord() { await callApi("scrcpy_record_dialog", [_getRecAudioSrc()], "scrcpy Record"); }
async function scrcpyRecordLong() { await callApi("scrcpy_record_long", [false, _getRecAudioSrc()], "Long Screen Rec (MKV)"); }
async function scrcpyRecordPhoneAudio() { await callApi("scrcpy_record_phone_audio", [true, _getRecAudioSrc()], "Record Phone Audio"); }
async function scrcpyRecordMic() { await callApi("scrcpy_record_mic", [], "Record Phone Mic"); }
async function openRecordingsFolder() { await callApi("open_recordings_folder", [], "Open Recordings"); }
async function openScreenshotsFolder() { await callApi("open_screenshots_folder", [], "Open Screenshots"); }

/* ─── Background Camera Photo Snapshot (Back / Front, Android 12+) ─── */
state.camSnap = { facing: "back", filename: "", rawCanvas: null, angle: 0, dataUrl: "" };

function _renderRotatedCameraCanvas() {
  const src = state.camSnap.rawCanvas;
  if (!src) return "";
  const deg = ((state.camSnap.angle % 360) + 360) % 360;
  const swap = deg === 90 || deg === 270;
  const out = document.createElement("canvas");
  out.width = swap ? src.height : src.width;
  out.height = swap ? src.width : src.height;
  const ctx = out.getContext("2d");
  ctx.translate(out.width / 2, out.height / 2);
  ctx.rotate((deg * Math.PI) / 180);
  ctx.drawImage(src, -src.width / 2, -src.height / 2);
  const url = out.toDataURL("image/png");
  state.camSnap.dataUrl = url;
  const img = document.getElementById("shot-img");
  if (img) img.src = url;
  return url;
}

function _extractFrameFromMp4Base64(b64) {
  return new Promise((resolve, reject) => {
    try {
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const blobUrl = URL.createObjectURL(new Blob([bytes], { type: "video/mp4" }));
      const vid = document.createElement("video");
      vid.muted = true;
      vid.playsInline = true;
      vid.preload = "auto";
      vid.src = blobUrl;

      let done = false;
      const cleanup = () => {
        URL.revokeObjectURL(blobUrl);
        vid.src = "";
      };
      const timer = setTimeout(() => {
        if (!done) {
          done = true;
          cleanup();
          reject(new Error("ভিডিও ফ্রেম ডিকোড টাইমআউট হয়েছে।"));
        }
      }, 8000);

      const grab = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        const w = vid.videoWidth || 1280;
        const h = vid.videoHeight || 720;
        const c = document.createElement("canvas");
        c.width = w;
        c.height = h;
        c.getContext("2d").drawImage(vid, 0, 0, w, h);
        cleanup();
        resolve(c);
      };

      vid.onloadeddata = () => {
        const dur = Number.isFinite(vid.duration) ? vid.duration : 0;
        if (dur > 0.35) {
          vid.onseeked = grab;
          try {
            vid.currentTime = Math.max(0.1, dur - 0.15);
          } catch (_) {
            grab();
          }
        } else {
          grab();
        }
      };
      vid.onerror = () => {
        if (!done) {
          done = true;
          clearTimeout(timer);
          cleanup();
          reject(new Error("ক্যামেরা ভিডিও ফ্রেম ডিকোড করা যায়নি।"));
        }
      };
    } catch (err) {
      reject(err);
    }
  });
}

function _loadImageToCanvas(dataUrl) {
  return new Promise((resolve, reject) => {
    const im = new Image();
    im.onload = () => {
      const c = document.createElement("canvas");
      c.width = im.naturalWidth || 1280;
      c.height = im.naturalHeight || 720;
      c.getContext("2d").drawImage(im, 0, 0);
      resolve(c);
    };
    im.onerror = () => reject(new Error("ক্যামেরা ইমেজ লোড করা যায়নি।"));
    im.src = dataUrl;
  });
}

async function captureCameraPhoto(facing = "back") {
  const btnId = facing === "front" ? "btn-cam-snap-front" : "btn-cam-snap-back";
  const btn = document.getElementById(btnId);
  const origTxt = btn ? btn.textContent : "";
  if (btn) {
    btn.disabled = true;
    btn.textContent = "⏳ Capturing...";
  }
  toast(`📸 ${facing === "front" ? "Front" : "Back"} ক্যামেরা থেকে ব্যাকগ্রাউন্ডে ছবি তোলা হচ্ছে (~2s)...`);
  try {
    const res = await callApi("capture_camera_snapshot", [facing, "1280x720"], `Camera Photo (${facing})`, false);
    if (!res) return;

    let rawCanvas = null;
    let initAngle = 0;
    let alreadySaved = false;

    if (res.image_b64) {
      // Android 8-11 Companion Camera2 crisp JPEG (already saved to screenshots/ & oriented!)
      const mime = res.mime || "image/jpeg";
      const srcUrl = `data:${mime};base64,${res.image_b64}`;
      rawCanvas = await _loadImageToCanvas(srcUrl);
      initAngle = 0;
      alreadySaved = !!res.saved_path;
    } else if (res.video_b64) {
      // Android 12+ scrcpy MP4 frame extraction
      rawCanvas = await _extractFrameFromMp4Base64(res.video_b64);
      initAngle = facing === "front" ? 270 : 90;
    } else {
      return;
    }

    state.camSnap = {
      facing,
      filename: res.filename || `cam_${facing}.png`,
      rawCanvas,
      angle: initAngle,
      dataUrl: "",
    };
    const dataUrl = _renderRotatedCameraCanvas();
    const titleEl = document.getElementById("shot-title");
    if (titleEl) titleEl.textContent = `📸 ${facing === "front" ? "Front" : "Back"} Camera Photo — ${state.camSnap.filename}`;
    const camTools = document.getElementById("shot-cam-tools");
    if (camTools) camTools.style.display = "flex";
    const modal = document.getElementById("shot-modal");
    if (modal) modal.classList.add("open");
    if (alreadySaved) {
      toast(`📸 ফটো সেভ হয়েছে: screenshots/${state.camSnap.filename}`);
    } else {
      await callApi("save_camera_snapshot_png", [dataUrl, state.camSnap.filename], "Save Camera Photo");
    }
  } catch (e) {
    toast(e.message || String(e), true);
    logConsole("❌ Camera Photo", e.message || String(e), true);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = origTxt;
    }
  }
}

function rotateCameraPhoto() {
  if (!state.camSnap.rawCanvas) return;
  state.camSnap.angle = (state.camSnap.angle + 90) % 360;
  _renderRotatedCameraCanvas();
}

async function saveCurrentCameraPhoto() {
  if (!state.camSnap.dataUrl) return;
  await callApi("save_camera_snapshot_png", [state.camSnap.dataUrl, state.camSnap.filename], "Save Camera Photo");
}

async function retakeCameraPhoto() {
  await captureCameraPhoto(state.camSnap.facing || "back");
}
async function scrcpySessions() { await callApi("scrcpy_sessions", [], "scrcpy Sessions"); }
async function checkScrcpy() { await callApi("check_scrcpy", [], "Check scrcpy"); }

/* ─── WiFi & Live Tab ─── */
async function pairWifiManual() {
  const ip = document.getElementById("pair-ip").value.trim();
  const code = document.getElementById("pair-code").value.trim();
  await callApi("pair_wifi_manual", [ip, code], "Pair Wi-Fi");
  refreshDevices();
}
async function startQrPairing() {
  const res = await callApi("start_qr_pairing", [], "QR Pairing");
  if (!res) return;
  document.getElementById("qr-img").src = res.data_url;
  document.getElementById("qr-status").textContent = res.status;
  document.getElementById("qr-box").style.display = "flex";
  if (state.qrTimer) clearInterval(state.qrTimer);
  state.qrTimer = setInterval(async () => {
    const st = await callApi("poll_qr_status", [], "", false);
    if (!st) return;
    document.getElementById("qr-status").textContent = st.status;
    if (st.connected) {
      clearInterval(state.qrTimer);
      state.qrTimer = null;
      toast(st.status);
      refreshDevices();
    }
  }, 1000);
}
async function stopQrPairing() {
  if (state.qrTimer) { clearInterval(state.qrTimer); state.qrTimer = null; }
  document.getElementById("qr-box").style.display = "none";
  await callApi("stop_qr_pairing", [], "", false);
}
async function enableTcpip() {
  const port = parseInt(document.getElementById("tcpip-port").value || "5555", 10);
  await callApi("enable_tcpip", [port], `TCP/IP ${port}`);
}
async function transferAllTcpip() {
  const port = parseInt(document.getElementById("tcpip-port").value || "5555", 10);
  await callApi("transfer_all_tcpip", [port], "Transfer All USB → Wi-Fi");
  refreshDevices();
}
async function wifiStatus() { await callApi("wifi_status", [], "Wi-Fi Diagnostics"); }

function startLogcatPollLoop() {
  if (state.logcatTimer) return;
  state.logcatTimer = setInterval(async () => {
    const res = await callApi("poll_logcat", [], "", false, false);
    if (!res) return;
    if (res.lines && res.lines.length) {
      logConsole("Live Logcat", res.lines.join("\n"));
    }
  }, 500);
}
function stopLogcatPollLoop() {
  if (state.logcatTimer) {
    clearInterval(state.logcatTimer);
    state.logcatTimer = null;
  }
}
async function toggleLiveLogcat() {
  const btn = document.getElementById("btn-live-logcat");
  if (state.liveLogcat) {
    await callApi("stop_live_logcat", [], "Stop Live Logcat");
    state.liveLogcat = false;
    stopLogcatPollLoop();
    btn.textContent = "▶️ Start Live Logcat";
    btn.className = "btn btn-accent";
    return;
  }
  const kw = document.getElementById("live-log-kw").value.trim();
  const res = await callApi("start_live_logcat", [kw], "Start Live Logcat");
  if (!res) return;
  state.liveLogcat = true;
  btn.textContent = "⏹️ Stop Live Logcat";
  btn.className = "btn btn-danger";
  startLogcatPollLoop();
}
async function saveTimeout() {
  const sec = parseInt(document.getElementById("adb-timeout").value || "30", 10);
  const saved = await callApi("set_timeout", [sec], "Command Timeout");
  if (saved !== null) {
    if (state.settings) state.settings.adb_timeout = saved;
    const setInp = document.getElementById("set-adb-timeout");
    if (setInp) setInp.value = saved;
  }
}

/* ─── Auto-Reconnect Watchdog & Fast 5555 Scan ─── */
async function toggleWatchdog() {
  const keepAlive = document.getElementById("wd-keepalive").checked;
  const res = await callApi("toggle_watchdog", [keepAlive], "Auto-Reconnect Watchdog");
  if (!res) return;
  const btn = document.getElementById("btn-watchdog");
  const hudPill = document.getElementById("hud-wd-pill");
  const badge = document.getElementById("wd-status");
  if (res.running) {
    btn.textContent = "⏹️ Stop Watchdog";
    btn.className = "btn btn-danger";
    hudPill.style.display = "inline-flex";
    badge.textContent = res.status || "Watching";
    startWatchdogPoll();
  } else {
    btn.textContent = "🛡️ Enable Auto-Reconnect";
    btn.className = "btn btn-accent";
    hudPill.style.display = "none";
    badge.textContent = "Idle";
    if (state.wdTimer) { clearInterval(state.wdTimer); state.wdTimer = null; }
  }
}

function startWatchdogPoll() {
  if (state.wdTimer) return;
  state.wdTimer = setInterval(async () => {
    const res = await callApi("poll_watchdog", [], "", false);
    if (!res) return;
    document.getElementById("wd-status").textContent = res.status || "Idle";
    for (const ev of (res.events || [])) {
      if (ev.kind === "reconnected") {
        toast(`🟢 Auto-Reconnected: ${ev.target}`);
        refreshDevices();
      } else if (ev.kind === "event" && ev.log) {
        logConsole("Watchdog", ev.log);
      }
    }
  }, 2000);
}

async function scanConnect5555() {
  const port = parseInt(document.getElementById("tcpip-port").value || "5555", 10);
  toast(`🔍 লোকাল নেটওয়ার্কে পোর্ট ${port} স্ক্যান হচ্ছে...`);
  const res = await callApi("scan_connect_5555", [port], `Scan Port ${port}`);
  if (res) refreshDevices();
}

async function installCompanionApk() {
  toast("📲 Companion APK ইনস্টল ও সেটআপ হচ্ছে...");
  await callApi("install_companion_apk", [], "Install Companion APK");
}

async function setupCompanionPermissions() {
  await callApi("setup_companion_permissions", [], "Optimize Companion");
}

/* ─── Live Battery Health, Wattage & Pure-SVG Graph (Display Only) ─── */
state.batHistory = [];
async function refreshBatteryDetail() {
  const d = await callApi("battery_telemetry_detail", [], "", false, false);
  if (!d) return;
  const setTxt = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
  setTxt("bat-status-badge", `${d.status_text || "OK"}${d.charging ? " ⚡" : ""} • ${d.ts || ""}`);
  setTxt("bat-v-lvl", d.level !== null && d.level !== undefined ? `${d.level}%` : "--%");
  setTxt("bat-v-watt", d.wattage_w !== null && d.wattage_w !== undefined ? `${d.wattage_w} W` : "-- W");
  setTxt("bat-v-ma", d.current_ma !== null && d.current_ma !== undefined ? `${d.current_ma} mA` : "-- mA");
  setTxt("bat-v-volt", d.voltage_v !== null && d.voltage_v !== undefined ? `${d.voltage_v} V` : "-- V");
  setTxt("bat-v-temp", d.temp_c !== null && d.temp_c !== undefined ? `${d.temp_c} °C` : "-- °C");
  setTxt("bat-v-health", d.health || "--");
  const capParts = [];
  if (d.charge_mah) capParts.push(`${d.charge_mah} mAh`);
  if (d.full_mah) capParts.push(`/ ${d.full_mah} mAh`);
  if (d.cycle_count !== null && d.cycle_count !== undefined) capParts.push(`• Cycles: ${d.cycle_count}`);
  if (d.technology) capParts.push(`• ${d.technology}`);
  setTxt("bat-cap-info", capParts.join(" "));

  state.batHistory.push({
    level: d.level ?? 0,
    watt: d.wattage_w ?? 0,
    temp: d.temp_c ?? 0,
  });
  if (state.batHistory.length > 30) state.batHistory.shift();
  renderBatteryGraph();
}

function renderBatteryGraph() {
  const svg = document.getElementById("bat-svg");
  if (!svg) return;
  const hist = state.batHistory || [];
  const W = 600, H = 110, pad = 10;
  if (!hist.length) {
    svg.innerHTML = `<text x="300" y="60" fill="#64748b" font-size="12" text-anchor="middle">Click 'Read Now' or 'Live Graph' to plot live Battery, Power & Temp</text>`;
    return;
  }
  const maxW = Math.max(15, ...hist.map((h) => h.watt || 0));
  const toPts = (getter, maxVal) =>
    hist
      .map((h, i) => {
        const x = hist.length === 1 ? W / 2 : pad + (i / (hist.length - 1)) * (W - pad * 2);
        const y = H - pad - (Math.min(maxVal, Math.max(0, getter(h))) / maxVal) * (H - pad * 2);
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(" ");

  const grid = [0.25, 0.5, 0.75]
    .map((r) => `<line x1="${pad}" y1="${(H * r).toFixed(1)}" x2="${W - pad}" y2="${(H * r).toFixed(1)}" stroke="rgba(148,163,184,0.12)" stroke-dasharray="4 4"/>`)
    .join("");
  svg.innerHTML = `
    ${grid}
    <polyline fill="none" stroke="#10b981" stroke-width="2.2" points="${toPts((h) => h.level, 100)}" />
    <polyline fill="none" stroke="#22d3ee" stroke-width="2.2" points="${toPts((h) => h.watt, maxW)}" />
    <polyline fill="none" stroke="#f59e0b" stroke-width="2.0" points="${toPts((h) => h.temp, 60)}" />
  `;
}

function toggleBatteryGraph() {
  const btn = document.getElementById("btn-bat-graph");
  if (state.batGraphTimer) {
    clearInterval(state.batGraphTimer);
    state.batGraphTimer = null;
    btn.textContent = "▶️ Live Graph";
    btn.className = "btn btn-accent btn-sm";
    return;
  }
  btn.textContent = "⏹️ Stop Graph";
  btn.className = "btn btn-danger btn-sm";
  refreshBatteryDetail();
  state.batGraphTimer = setInterval(refreshBatteryDetail, 3000);
}

/* ─── Visual Live UI Inspector & Click-to-Macro Picker ─── */
state.inspector = { width: 1080, height: 2400, nodes: [], hover: null, selected: null };

async function openUiInspector() {
  document.getElementById("insp-modal").classList.add("open");
  await refreshUiInspector();
}
function closeUiInspector() {
  document.getElementById("insp-modal").classList.remove("open");
}
async function refreshUiInspector() {
  document.getElementById("insp-info").textContent = "⏳ স্ক্রিনশট ও UI এলিমেন্ট লোড হচ্ছে...";
  const data = await callApi("capture_ui_inspector", [], "UI Inspector", false);
  if (!data) {
    document.getElementById("insp-info").textContent = "❌ UI Inspector লোড করা যায়নি।";
    return;
  }
  state.inspector = {
    width: data.width || 1080,
    height: data.height || 2400,
    nodes: data.nodes || [],
    hover: null,
    selected: null,
  };
  const img = document.getElementById("insp-img");
  img.onload = () => drawInspectorOverlay();
  img.src = data.data_url;
  document.getElementById("insp-title").textContent = `🎯 Visual UI Inspector (${data.width}x${data.height} • ${state.inspector.nodes.length} elements)`;
  document.getElementById("insp-info").textContent = "স্ক্রিনের যেকোনো বাটনের ওপর মাউস নিন অথবা ক্লিক করুন...";
}

function _inspectorHitTest(clientX, clientY) {
  const canvas = document.getElementById("insp-canvas");
  const rect = canvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;
  const px = Math.round(((clientX - rect.left) / rect.width) * state.inspector.width);
  const py = Math.round(((clientY - rect.top) / rect.height) * state.inspector.height);
  const hit = state.inspector.nodes.find((n) => px >= n.x1 && px <= n.x2 && py >= n.y1 && py <= n.y2) || null;
  return { px, py, node: hit };
}

function drawInspectorOverlay() {
  const img = document.getElementById("insp-img");
  const canvas = document.getElementById("insp-canvas");
  if (!img || !canvas) return;
  const w = img.clientWidth || 300;
  const h = img.clientHeight || 600;
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, w, h);

  const sx = w / Math.max(1, state.inspector.width);
  const sy = h / Math.max(1, state.inspector.height);

  const drawBox = (n, stroke, fill) => {
    if (!n) return;
    const x = n.x1 * sx, y = n.y1 * sy, bw = (n.x2 - n.x1) * sx, bh = (n.y2 - n.y1) * sy;
    ctx.fillStyle = fill;
    ctx.fillRect(x, y, bw, bh);
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 2;
    ctx.strokeRect(x, y, bw, bh);
  };
  drawBox(state.inspector.hover, "#22d3ee", "rgba(34,211,238,0.16)");
  drawBox(state.inspector.selected, "#10b981", "rgba(16,185,129,0.24)");
}

function _renderInspectorInfo(hit) {
  const el = document.getElementById("insp-info");
  if (!el || !hit) return;
  const n = hit.node;
  if (!n) {
    el.innerHTML = `<strong>Point:</strong> (${hit.px}, ${hit.py})<br/><span class="muted">No XML node at this point</span>`;
    return;
  }
  const label = n.text || n.desc || n.resource_id || "(no label)";
  el.innerHTML = `
    <div><strong>Element:</strong> ${esc(n.class)} ${n.clickable ? '<span class="badge">Clickable</span>' : ""}</div>
    <div><strong>Text:</strong> ${esc(n.text || "-")}</div>
    <div><strong>Desc:</strong> ${esc(n.desc || "-")}</div>
    <div><strong>ID:</strong> ${esc(n.resource_id || "-")}</div>
    <div><strong>Center:</strong> (${n.cx}, ${n.cy}) &nbsp;|&nbsp; <strong>Bounds:</strong> [${n.x1},${n.y1}][${n.x2},${n.y2}]</div>
    <div class="muted" style="margin-top:4px;">Smart Query: ${esc(label)}</div>
  `;
}

function initUiInspectorCanvas() {
  const canvas = document.getElementById("insp-canvas");
  if (!canvas) return;
  canvas.addEventListener("mousemove", (e) => {
    const hit = _inspectorHitTest(e.clientX, e.clientY);
    if (!hit) return;
    state.inspector.hover = hit.node;
    drawInspectorOverlay();
    if (!state.inspector.selected) _renderInspectorInfo(hit);
  });
  canvas.addEventListener("click", (e) => {
    const hit = _inspectorHitTest(e.clientX, e.clientY);
    if (!hit) return;
    state.inspector.selected = hit.node || { cx: hit.px, cy: hit.py, x1: hit.px - 10, y1: hit.py - 10, x2: hit.px + 10, y2: hit.py + 10, text: "", desc: "", resource_id: "", class: "Point", clickable: false };
    drawInspectorOverlay();
    _renderInspectorInfo(hit);
  });
}

async function inspectorTapPhone() {
  const sel = state.inspector.selected;
  if (!sel) return toast("প্রথমে স্ক্রিনে একটি জায়গায় ক্লিক করুন।", true);
  await callApi("tap", [sel.cx, sel.cy], `Inspector Tap (${sel.cx},${sel.cy})`);
  setTimeout(refreshUiInspector, 650);
}

function inspectorAddMacro(kind) {
  const sel = state.inspector.selected;
  if (!sel) return toast("প্রথমে স্ক্রিনে একটি এলিমেন্ট সিলেক্ট করুন।", true);
  const label = (sel.text || sel.desc || sel.resource_id || "").trim();
  let step;
  if (kind === "smart" && label) {
    step = { action: "tap_text", arg: label, note: `UI Inspector: ${sel.class} (at ${sel.cx},${sel.cy})` };
  } else {
    step = { action: "tap", arg: `${sel.cx},${sel.cy}`, note: `UI Inspector: ${label || sel.class}` };
  }
  state.macroSteps.push(step);
  renderMacroSteps();
  toast(`➕ Macro-তে যোগ হয়েছে: ${step.action} → ${step.arg}`);
}

/* ─── Application Settings Hub ─── */
function _populateSettingsForm(s) {
  const setVal = (id, val) => { const el = document.getElementById(id); if (el) el.value = val ?? ""; };
  const setChk = (id, val) => { const el = document.getElementById(id); if (el) el.checked = !!val; };
  setVal("set-theme", s.theme || "emerald");
  setVal("set-start-page", s.start_page || "remote");
  setChk("set-compact", s.compact_ui);
  setChk("set-console-open", s.console_open !== false);
  setVal("set-toast-ms", s.toast_ms || 3000);

  setVal("set-adb-timeout", s.adb_timeout || 30);
  setVal("set-telemetry-sec", String(s.telemetry_interval_sec || 12));
  setVal("set-tcpip-port", s.default_tcpip_port || 5555);
  setChk("set-auto-wd", s.auto_start_watchdog !== false);
  setChk("set-wd-keepalive", s.watchdog_keepalive !== false);
  setChk("set-auto-sim", s.auto_detect_sim !== false);

  setVal("set-soff-res", s.soff_res || "720");
  setVal("set-soff-fps", s.soff_fps || "30");
  setVal("set-soff-bitrate", s.soff_bitrate || "2M");
  setVal("set-soff-audio", s.soff_audio || "silent_all");
  setVal("set-soff-codec", s.soff_codec || "h264");
  setChk("set-soff-stay", s.soff_stay_awake !== false);
  setChk("set-soff-lock", s.soff_power_off_close);
  setChk("set-soff-top", s.soff_always_top);
  setChk("set-soff-ro", s.soff_read_only);
  setChk("set-shot-copy", s.screenshot_auto_copy !== false);
  setVal("set-save-dir", s.save_dir || "");

  setVal("set-exp-home", s.explorer_home || "/sdcard");
  setChk("set-hover-on", s.hover_preview_enabled !== false);
  setVal("set-hover-delay", s.hover_preview_delay_ms || 1000);
  setVal("set-hover-maxmb", s.hover_preview_max_mb || 5);
  setChk("set-confirm-del", s.confirm_delete !== false);

  setVal("set-adb-path", s.adb_path || "adb");
  setVal("set-scrcpy-path", s.scrcpy_path || "scrcpy");
}

function _applySettingsLive(s, isBoot = false) {
  state.settings = Object.assign({}, state.settings, s || {});
  const cfg = state.settings;

  // 1. Theme & Compact Density
  setTheme(cfg.theme || "emerald", null, false);
  document.body.classList.toggle("compact", !!cfg.compact_ui);

  // 2. Sync live inputs across tabs
  const setVal = (id, val) => { const el = document.getElementById(id); if (el) el.value = val; };
  const setChk = (id, val) => { const el = document.getElementById(id); if (el) el.checked = !!val; };
  setVal("adb-timeout", cfg.adb_timeout || 30);
  setVal("tcpip-port", cfg.default_tcpip_port || 5555);
  setChk("wd-keepalive", cfg.watchdog_keepalive !== false);

  // Sync Screen-Off Studio defaults
  setVal("soff-res", cfg.soff_res || "720");
  setVal("soff-fps", cfg.soff_fps || "30");
  setVal("soff-bitrate", cfg.soff_bitrate || "2M");
  setVal("soff-audio", cfg.soff_audio || "silent_all");
  setVal("soff-codec", cfg.soff_codec || "h264");
  setChk("soff-stay", cfg.soff_stay_awake !== false);
  setChk("soff-lock", cfg.soff_power_off_close);
  setChk("soff-top", cfg.soff_always_top);
  setChk("soff-ro", cfg.soff_read_only);
  if (typeof updateScreenOffPreview === "function") updateScreenOffPreview();

  if (isBoot) {
    const expPath = document.getElementById("exp-path");
    if (expPath && cfg.explorer_home) expPath.value = cfg.explorer_home;
    const drawer = document.getElementById("console-drawer");
    if (drawer && cfg.console_open === false) drawer.classList.add("collapsed");
    if (cfg.start_page && cfg.start_page !== "remote") {
      const navBtn = document.querySelector(`.nav-btn[data-page="${cfg.start_page}"]`);
      if (navBtn) switchPage(cfg.start_page, navBtn);
    }
  }

  // 3. Reconfigure Telemetry interval timer dynamically
  const intervalMs = Math.max(4, Number(cfg.telemetry_interval_sec || 12)) * 1000;
  if (state.telemetryTimer) clearInterval(state.telemetryTimer);
  state.telemetryTimer = setInterval(async () => {
    if (!state.recording) {
      await refreshDevices(false);
    }
  }, intervalMs);

  _populateSettingsForm(cfg);
}

async function loadAppSettings(isBoot = false) {
  const data = await callApi("get_settings", [], "", false, false);
  if (!data || !data.settings) return;
  _applySettingsLive(data.settings, isBoot);
}

async function saveAppSettings() {
  const getVal = (id, fb = "") => (document.getElementById(id)?.value ?? fb);
  const getNum = (id, fb) => parseInt(document.getElementById(id)?.value || String(fb), 10) || fb;
  const getChk = (id) => !!document.getElementById(id)?.checked;

  const payload = {
    theme: getVal("set-theme", "emerald"),
    start_page: getVal("set-start-page", "remote"),
    compact_ui: getChk("set-compact"),
    console_open: getChk("set-console-open"),
    toast_ms: getNum("set-toast-ms", 3000),

    adb_timeout: getNum("set-adb-timeout", 30),
    telemetry_interval_sec: getNum("set-telemetry-sec", 12),
    default_tcpip_port: getNum("set-tcpip-port", 5555),
    auto_start_watchdog: getChk("set-auto-wd"),
    watchdog_keepalive: getChk("set-wd-keepalive"),
    auto_detect_sim: getChk("set-auto-sim"),

    soff_res: getVal("set-soff-res", "720"),
    soff_fps: getVal("set-soff-fps", "30"),
    soff_bitrate: getVal("set-soff-bitrate", "2M"),
    soff_audio: getVal("set-soff-audio", "silent_all"),
    soff_codec: getVal("set-soff-codec", "h264"),
    soff_stay_awake: getChk("set-soff-stay"),
    soff_power_off_close: getChk("set-soff-lock"),
    soff_always_top: getChk("set-soff-top"),
    soff_read_only: getChk("set-soff-ro"),
    screenshot_auto_copy: getChk("set-shot-copy"),
    save_dir: getVal("set-save-dir", "").trim(),

    explorer_home: getVal("set-exp-home", "/sdcard").trim() || "/sdcard",
    hover_preview_enabled: getChk("set-hover-on"),
    hover_preview_delay_ms: getNum("set-hover-delay", 1000),
    hover_preview_max_mb: getNum("set-hover-maxmb", 5),
    confirm_delete: getChk("set-confirm-del"),

    adb_path: getVal("set-adb-path", "adb").trim() || "adb",
    scrcpy_path: getVal("set-scrcpy-path", "scrcpy").trim() || "scrcpy",
  };

  const saved = await callApi("save_settings", [payload], "Save Settings");
  if (saved) _applySettingsLive(saved, false);
}

async function resetAppSettings() {
  if (!confirm("সব সেটিংস ডিফল্ট ভ্যালুতে রিসেট করতে চান?")) return;
  const saved = await callApi("reset_settings", [], "Reset Settings");
  if (saved) _applySettingsLive(saved, false);
}

async function pickSaveDir() {
  const dir = await callApi("pick_save_dir_dialog", [], "Pick Save Folder", false);
  if (dir) {
    const el = document.getElementById("set-save-dir");
    if (el) el.value = dir;
    toast(`📂 সিলেক্ট হয়েছে: ${dir} — সেভ করতে 'Save All Settings' চাপুন।`);
  }
}

async function openDataFolder() {
  await callApi("open_data_folder", [], "Open Data Folder");
}

async function clearAppCaches() {
  if (state.thumbCache) state.thumbCache.clear();
  await callApi("clear_app_caches", [], "Clear Cache");
}

async function checkEnvSettings() {
  const data = await callApi("check_environment", [], "Environment Check", true);
  if (data && data.summary) {
    const el = document.getElementById("set-env-out");
    if (el) el.textContent = data.summary;
  }
}

async function exportSettings() {
  await callApi("export_settings_dialog", [], "Export Settings");
}

async function importSettings() {
  const loaded = await callApi("import_settings_dialog", [], "Import Settings");
  if (loaded) _applySettingsLive(loaded, false);
}

/* ─── Built-in ADB & scrcpy Auto-Installer ─── */
state.toolInstallTimer = null;
state.missingToolTarget = "both";

function openSettingsPage() {
  const btn = document.querySelector('.nav-btn[data-page="settings"]');
  switchPage("settings", btn);
}

async function refreshToolsStatus() {
  const st = await callApi("check_tools_status", [], "", false, false);
  if (!st) return;
  const adbOk = !!(st.adb && st.adb.installed);
  const scOk = !!(st.scrcpy && st.scrcpy.installed);

  const adbBadge = document.getElementById("tool-st-adb");
  const scBadge = document.getElementById("tool-st-scrcpy");
  if (adbBadge) {
    adbBadge.className = "badge" + (adbOk ? "" : " badge-warn");
    adbBadge.textContent = adbOk ? `ADB: ✅ Ready${st.adb.managed ? " (Managed)" : ""}` : "ADB: ❌ Missing";
    adbBadge.title = (st.adb && (st.adb.path || st.adb.version)) || "";
  }
  if (scBadge) {
    scBadge.className = "badge" + (scOk ? "" : " badge-warn");
    scBadge.textContent = scOk ? `scrcpy: ✅ Ready${st.scrcpy.managed ? " (Managed)" : ""}` : "scrcpy: ❌ Missing";
    scBadge.title = (st.scrcpy && (st.scrcpy.path || st.scrcpy.version)) || "";
  }

  const banner = document.getElementById("tools-missing-banner");
  const msgEl = document.getElementById("tools-missing-msg");
  const btnEl = document.getElementById("btn-banner-install");
  if (banner && msgEl && btnEl) {
    if (!adbOk || !scOk) {
      if (!adbOk && !scOk) {
        state.missingToolTarget = "both";
        msgEl.textContent = "পিসিতে ADB এবং scrcpy পাওয়া যায়নি — অ্যাপের ফুল পোটেনশিয়াল পেতে ১-ক্লিকে ইনস্টল করুন।";
        btnEl.textContent = "⚡ Install ADB & scrcpy";
      } else if (!adbOk) {
        state.missingToolTarget = "adb";
        msgEl.textContent = "পিসিতে ADB (Platform Tools) পাওয়া যায়নি — ১-ক্লিকে ডাউনলোড ও সেটআপ করুন।";
        btnEl.textContent = "⬇️ Install ADB";
      } else {
        state.missingToolTarget = "scrcpy";
        msgEl.textContent = "পিসিতে scrcpy পাওয়া যায়নি — স্ক্রিন মিররিং, ক্যামেরা ও মাইক ফিচারের জন্য ১-ক্লিকে ইনস্টল করুন।";
        btnEl.textContent = "⬇️ Install scrcpy";
      }
      banner.classList.add("open");
    } else {
      banner.classList.remove("open");
    }
  }
}

function installMissingFromBanner() {
  openSettingsPage();
  startToolInstall(state.missingToolTarget || "both");
}

async function startToolInstall(target) {
  const res = await callApi("install_tool", [target], `Install ${String(target).toUpperCase()}`);
  if (!res || !res.started) return;
  const box = document.getElementById("tool-inst-box");
  if (box) box.classList.add("active");
  if (state.toolInstallTimer) clearInterval(state.toolInstallTimer);
  state.toolInstallTimer = setInterval(async () => {
    const st = await callApi("poll_tool_install", [], "", false, false);
    if (!st) return;
    const lbl = document.getElementById("tool-inst-label");
    const meta = document.getElementById("tool-inst-meta");
    const fill = document.getElementById("tool-inst-fill");
    if (lbl) lbl.textContent = `⏳ ${st.stage || "Installing..."}`;
    if (meta) {
      const extra = st.done && st.total ? ` • ${st.done} / ${st.total}${st.speed ? ` • ${st.speed}` : ""}` : "";
      meta.textContent = `${st.pct || 0}%${extra}`;
    }
    if (fill) fill.style.width = `${Math.min(100, Math.max(0, st.pct || 0))}%`;

    if (!st.active) {
      clearInterval(state.toolInstallTimer);
      state.toolInstallTimer = null;
      if (box) box.classList.remove("active");
      if (st.error) {
        logConsole("❌ Tool Install", st.error, true);
        toast(st.error, true);
      } else if (st.finished_msg) {
        logConsole("✔ Tool Install", st.finished_msg);
        toast(st.finished_msg);
        if (st.updated_settings) _applySettingsLive(st.updated_settings, false);
        await refreshToolsStatus();
        await checkEnvSettings();
        await refreshDevices();
      }
    }
  }, 350);
}

async function cancelToolInstall() {
  await callApi("cancel_tool_install", [], "Cancel Tool Install");
}

async function addToolsToPath() {
  await callApi("add_tools_to_user_path", [], "Add Tools to PATH");
}

/* ─── Graceful Shutdown (Stop All Polling Timers Before WebView2 Disposes) ─── */
function stopAllFrontendTimers() {
  state._unloading = true;
  const timerKeys = [
    "telemetryTimer",
    "wdTimer",
    "netcapPollTimer",
    "xferTimer",
    "recPollTimer",
    "autoSyncTimer",
    "livePerfTimer",
    "qrTimer",
    "logcatTimer",
    "batGraphTimer",
    "toolInstallTimer",
  ];
  for (const k of timerKeys) {
    if (state[k]) {
      clearInterval(state[k]);
      state[k] = null;
    }
  }
}
window.addEventListener("beforeunload", stopAllFrontendTimers);
window.addEventListener("pagehide", stopAllFrontendTimers);

/* ─── Startup Bootstrap ─── */
window.addEventListener("pywebviewready", async () => {
  initDropZone();
  initUiInspectorCanvas();

  // Load & apply persistent app_settings.json first
  await loadAppSettings(true);
  await refreshToolsStatus();

  logConsole("⚡ ADB Control Pro", "Ultra-Modern PyWebView UI Ready!");
  await refreshDevices();
  await loadMacros();
  // Auto-Start Auto-Reconnect Watchdog on launch (respects Settings)
  if (state.settings.auto_start_watchdog !== false) {
    await toggleWatchdog();
  }
});

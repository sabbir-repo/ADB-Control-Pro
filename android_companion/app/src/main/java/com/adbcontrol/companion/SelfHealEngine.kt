package com.adbcontrol.companion

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.wifi.WifiManager
import android.os.PowerManager
import android.provider.Settings
import androidx.core.content.ContextCompat
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.Inet4Address
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.NetworkInterface
import java.net.Socket
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.TimeUnit

data class HealStatus(
    val hasPermission: Boolean,
    val wifiEnabled: Boolean,
    val wifiConnected: Boolean,
    val adbWifiEnabled: Boolean,
    val hasRoot: Boolean,
    val tcp5555Listening: Boolean,
    val batteryUnrestricted: Boolean,
    val summary: String,
)

object SelfHealEngine {
    private const val PREFS_NAME = "adb_companion_prefs"
    const val KEY_MASTER = "auto_master"
    const val KEY_AUTO_WIFI = "auto_wifi"
    const val KEY_AUTO_ADB_WIFI = "auto_adb_wifi"
    const val KEY_ROOT_5555 = "auto_root_5555"
    private const val KEY_LOGS = "event_logs"

    @Volatile
    private var cachedRootState: Boolean? = null

    private fun prefs(context: Context) =
        context.createDeviceProtectedStorageContext()
            .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    fun isMasterEnabled(context: Context): Boolean = prefs(context).getBoolean(KEY_MASTER, true)
    fun setMasterEnabled(context: Context, v: Boolean) = prefs(context).edit().putBoolean(KEY_MASTER, v).apply()

    fun isAutoWifiEnabled(context: Context): Boolean = prefs(context).getBoolean(KEY_AUTO_WIFI, true)
    fun setAutoWifiEnabled(context: Context, v: Boolean) = prefs(context).edit().putBoolean(KEY_AUTO_WIFI, v).apply()

    fun isAutoAdbWifiEnabled(context: Context): Boolean = prefs(context).getBoolean(KEY_AUTO_ADB_WIFI, true)
    fun setAutoAdbWifiEnabled(context: Context, v: Boolean) = prefs(context).edit().putBoolean(KEY_AUTO_ADB_WIFI, v).apply()

    fun isRoot5555Enabled(context: Context): Boolean = prefs(context).getBoolean(KEY_ROOT_5555, true)
    fun setRoot5555Enabled(context: Context, v: Boolean) = prefs(context).edit().putBoolean(KEY_ROOT_5555, v).apply()

    fun hasSecureSettingsPermission(context: Context): Boolean =
        ContextCompat.checkSelfPermission(context, Manifest.permission.WRITE_SECURE_SETTINGS) ==
            PackageManager.PERMISSION_GRANTED

    fun isBatteryUnrestricted(context: Context): Boolean {
        return try {
            val pm = context.getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return false
            pm.isIgnoringBatteryOptimizations(context.packageName)
        } catch (_: Exception) {
            false
        }
    }

    fun isWifiEnabled(context: Context): Boolean {
        val wm = context.applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
        return wm?.isWifiEnabled == true
    }

    fun isWifiConnected(context: Context): Boolean {
        val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return false
        val net = cm.activeNetwork ?: return false
        val caps = cm.getNetworkCapabilities(net) ?: return false
        return caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)
    }

    fun isAdbWifiEnabled(context: Context): Boolean =
        try {
            Settings.Global.getInt(context.contentResolver, "adb_wifi_enabled", 0) == 1
        } catch (_: Exception) {
            false
        }

    /** Fast local TCP probe for ADB fixed port 5555 (must be called off main UI thread). */
    fun isTcp5555Listening(timeoutMs: Int = 250): Boolean {
        return try {
            Socket().use { s ->
                s.connect(InetSocketAddress("127.0.0.1", 5555), timeoutMs)
                true
            }
        } catch (_: Exception) {
            false
        }
    }

    private fun resolveSuBinary(): String {
        val candidates = arrayOf("/system/bin/su", "/sbin/su", "/system/xbin/su", "/debug_ramdisk/su")
        for (p in candidates) {
            try {
                if (java.io.File(p).exists()) return p
            } catch (_: Exception) {
            }
        }
        return "su"
    }

    /** Runs a short root shell command via `su -c` with strict timeout (off main thread). */
    fun runSuCommand(cmd: String, timeoutSec: Long = 15L): Pair<Boolean, String> {
        var proc: Process? = null
        return try {
            proc = ProcessBuilder(resolveSuBinary(), "-c", cmd)
                .redirectErrorStream(true)
                .start()
            val done = proc.waitFor(timeoutSec, TimeUnit.SECONDS)
            if (!done) {
                proc.destroyForcibly()
                return Pair(false, "su timeout (${timeoutSec}s)")
            }
            val output = BufferedReader(InputStreamReader(proc.inputStream)).use { it.readText().trim() }
            Pair(proc.exitValue() == 0, output)
        } catch (e: Exception) {
            Pair(false, e.message ?: "su error")
        } finally {
            try {
                proc?.destroy()
            } catch (_: Exception) {
            }
        }
    }

    /** Checks whether `su` root access is granted (waits 15s for Magisk Grant dialog on first/forced check). */
    fun hasRootAccess(forceRefresh: Boolean = false, timeoutSec: Long = 15L): Boolean {
        if (!forceRefresh) {
            cachedRootState?.let { return it }
        }
        val (ok, out) = runSuCommand("id", timeoutSec = timeoutSec)
        val rooted = ok && out.contains("uid=0")
        cachedRootState = rooted
        return rooted
    }

    /**
     * One-tap Root self-configuration:
     * Grants WRITE_SECURE_SETTINGS, whitelists from Doze/AppOps, disables Wi-Fi sleep,
     * and pins `adbd` permanently to fixed TCP port 5555.
     */
    fun applyRootFullSetup(context: Context): Pair<Boolean, String> {
        val (idOk, idOut) = runSuCommand("id", timeoutSec = 15L)
        val rooted = idOk && idOut.contains("uid=0")
        cachedRootState = rooted
        if (!rooted) {
            val reason = if (idOut.isNotBlank()) " ($idOut)" else ""
            val msg = "Root (su) not granted$reason — check Magisk Superuser"
            appendLog(context, msg)
            return Pair(false, msg)
        }
        val pkg = context.packageName
        val script = listOf(
            "pm grant $pkg android.permission.WRITE_SECURE_SETTINGS",
            "dumpsys deviceidle whitelist +$pkg",
            "cmd appops set $pkg RUN_IN_BACKGROUND allow",
            "cmd appops set $pkg RUN_ANY_IN_BACKGROUND allow",
            "cmd appops set $pkg WAKE_LOCK allow",
            "settings put global wifi_power_save 0",
            "settings put global wifi_sleep_policy 2",
            "settings put global adb_enabled 1",
            "setprop persist.adb.tcp.port 5555",
            "setprop service.adb.tcp.port 5555",
            "stop adbd; start adbd",
        ).joinToString("; ")
        val (ok, out) = runSuCommand(script, timeoutSec = 8L)
        try {
            Thread.sleep(600L)
        } catch (_: InterruptedException) {
        }
        val listening = isTcp5555Listening(400)
        val msg = if (listening) {
            "👑 Root Full Setup OK — Port 5555 Listening + Doze Whitelisted"
        } else if (ok) {
            "👑 Root setup ran (5555 starting...)"
        } else {
            "Root setup error: $out"
        }
        appendLog(context, msg)
        return Pair(listening || ok, msg)
    }

    /** Ensures `adbd` is listening on fixed TCP port 5555 using Root. */
    fun ensureRootTcp5555(context: Context): Boolean {
        if (isTcp5555Listening(250)) return true
        if (!hasRootAccess()) return false
        val script = "settings put global adb_enabled 1; " +
            "setprop persist.adb.tcp.port 5555; " +
            "setprop service.adb.tcp.port 5555; " +
            "stop adbd; start adbd"
        runSuCommand(script, timeoutSec = 6L)
        try {
            Thread.sleep(550L)
        } catch (_: InterruptedException) {
        }
        val up = isTcp5555Listening(400)
        if (up) {
            appendLog(context, "👑 Root Auto-5555 → Listening on ${getWifiIpAddress(context)}:5555")
        }
        return up
    }

    fun getWifiIpAddress(context: Context): String {
        try {
            val ifaces = NetworkInterface.getNetworkInterfaces()
            while (ifaces != null && ifaces.hasMoreElements()) {
                val iface = ifaces.nextElement()
                if (!iface.isUp || iface.isLoopback || !iface.name.startsWith("wlan")) continue
                val addrs = iface.inetAddresses
                while (addrs.hasMoreElements()) {
                    val addr = addrs.nextElement()
                    if (addr is Inet4Address && !addr.isLoopbackAddress) {
                        return addr.hostAddress ?: "N/A"
                    }
                }
            }
        } catch (_: Exception) {
        }
        return "N/A"
    }

    /** Returns directed subnet broadcast address (e.g. 192.168.0.255) for reliable LAN UDP beacons. */
    fun getWifiBroadcastAddress(): InetAddress? {
        try {
            val ifaces = NetworkInterface.getNetworkInterfaces()
            while (ifaces != null && ifaces.hasMoreElements()) {
                val iface = ifaces.nextElement()
                if (!iface.isUp || iface.isLoopback || !iface.name.startsWith("wlan")) continue
                for (ia in iface.interfaceAddresses) {
                    val addr = ia.address
                    val bcast = ia.broadcast
                    if (addr is Inet4Address && !addr.isLoopbackAddress && bcast != null) {
                        return bcast
                    }
                }
            }
        } catch (_: Exception) {
        }
        return null
    }

    @Synchronized
    fun appendLog(context: Context, msg: String) {
        val ts = SimpleDateFormat("HH:mm:ss", Locale.US).format(Date())
        val line = "[$ts] $msg"
        val existing = prefs(context).getString(KEY_LOGS, "") ?: ""
        val lines = (if (existing.isBlank()) emptyList() else existing.lines()) + line
        val trimmed = lines.takeLast(50).joinToString("\n")
        prefs(context).edit().putString(KEY_LOGS, trimmed).apply()
    }

    fun getLogs(context: Context): String =
        prefs(context).getString(KEY_LOGS, "Ready — waiting for events...") ?: ""

    fun clearLogs(context: Context) {
        prefs(context).edit().putString(KEY_LOGS, "").apply()
    }

    fun snapshotStatus(context: Context, summary: String): HealStatus {
        val hasPerm = hasSecureSettingsPermission(context)
        val wifiOn = isWifiEnabled(context)
        val wifiConn = isWifiConnected(context)
        val adbWifi = isAdbWifiEnabled(context)
        val rooted = cachedRootState ?: false
        val tcp5555 = isTcp5555Listening(200)
        val battOk = isBatteryUnrestricted(context)
        return HealStatus(hasPerm, wifiOn, wifiConn, adbWifi, rooted, tcp5555, battOk, summary)
    }

    @Synchronized
    fun heal(context: Context, trigger: String): HealStatus {
        var hasPerm = hasSecureSettingsPermission(context)
        var wifiOn = isWifiEnabled(context)
        var wifiConn = isWifiConnected(context)
        var adbWifi = isAdbWifiEnabled(context)
        val battOk = isBatteryUnrestricted(context)
        val rooted = hasRootAccess(forceRefresh = (trigger == "Manual" || trigger == "Boot"))
        var tcp5555 = isTcp5555Listening(220)

        if (!isMasterEnabled(context) && trigger != "Manual") {
            return HealStatus(hasPerm, wifiOn, wifiConn, adbWifi, rooted, tcp5555, battOk, "Master switch OFF")
        }

        val actions = mutableListOf<String>()

        // 0. If Rooted and WRITE_SECURE_SETTINGS is missing, self-grant automatically!
        if (rooted && !hasPerm) {
            val pkg = context.packageName
            runSuCommand(
                "pm grant $pkg android.permission.WRITE_SECURE_SETTINGS; " +
                    "dumpsys deviceidle whitelist +$pkg; " +
                    "settings put global wifi_power_save 0; " +
                    "settings put global wifi_sleep_policy 2",
                timeoutSec = 5L,
            )
            hasPerm = hasSecureSettingsPermission(context)
            if (hasPerm) actions.add("Root Self-Granted Perm")
        }

        // 1. If Wi-Fi is OFF, attempt enabling Wi-Fi where OS/Root permits
        if (!wifiOn && isAutoWifiEnabled(context)) {
            try {
                val wm = context.applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
                @Suppress("DEPRECATION")
                wm?.setWifiEnabled(true)
            } catch (_: Exception) {
            }
            if (hasPerm) {
                try {
                    Settings.Global.putInt(context.contentResolver, "wifi_on", 1)
                } catch (_: Exception) {
                }
            }
            if (!isWifiEnabled(context) && rooted) {
                runSuCommand("svc wifi enable", timeoutSec = 4L)
            }
            wifiOn = isWifiEnabled(context)
            wifiConn = isWifiConnected(context)
            actions.add(if (wifiOn) "Wi-Fi ON" else "Wi-Fi OFF")
        }

        // 2. Root Fixed Port 5555 Auto-Heal (survives random Wireless Debugging port changes!)
        if ((isRoot5555Enabled(context) || trigger == "Manual") && wifiConn && rooted && !tcp5555) {
            tcp5555 = ensureRootTcp5555(context)
            if (tcp5555) {
                actions.add("Root :5555 → ON")
            }
        }

        // 3. If Wi-Fi is connected and Wireless Debugging is OFF -> turn ON immediately
        if (isAutoAdbWifiEnabled(context) || trigger == "Manual") {
            if (!wifiConn) {
                actions.add("Waiting for Wi-Fi")
            } else if (!adbWifi) {
                if (hasPerm) {
                    try {
                        Settings.Global.putInt(context.contentResolver, Settings.Global.ADB_ENABLED, 1)
                        Settings.Global.putInt(context.contentResolver, "adb_wifi_enabled", 1)
                        adbWifi = isAdbWifiEnabled(context)
                        val ip = getWifiIpAddress(context)
                        actions.add(if (adbWifi) "Wireless Debugging → ON ($ip)" else "adb_wifi_enabled set")
                    } catch (e: Exception) {
                        actions.add("Error: ${e.message}")
                    }
                } else if (rooted) {
                    runSuCommand("settings put global adb_enabled 1; settings put global adb_wifi_enabled 1", timeoutSec = 4L)
                    adbWifi = isAdbWifiEnabled(context)
                    if (adbWifi) actions.add("Root Wireless Debugging → ON")
                } else {
                    actions.add("Missing WRITE_SECURE_SETTINGS")
                }
            }
        }

        val summary = if (actions.isEmpty()) {
            val tag5555 = if (tcp5555) " + :5555" else ""
            "OK ($trigger): Wi-Fi & ADB Active$tag5555"
        } else {
            "$trigger → ${actions.joinToString(" | ")}"
        }

        if (actions.isNotEmpty() || trigger == "Manual" || trigger == "Boot") {
            appendLog(context, summary)
        }
        return HealStatus(hasPerm, wifiOn, wifiConn, adbWifi, rooted, tcp5555, battOk, summary)
    }
}

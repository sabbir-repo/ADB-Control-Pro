package com.adbcontrol.companion

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.database.ContentObserver
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.provider.Settings
import androidx.core.app.NotificationCompat
import org.json.JSONObject
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import java.util.concurrent.Executors

class WatchdogService : Service() {

    companion object {
        private const val CHANNEL_ID = "adb_companion_watchdog"
        private const val NOTIF_ID = 1001
        private const val BEACON_INTERVAL_MS = 20_000L
        private const val ROOT_5555_CHECK_MS = 60_000L
        private const val OFF_SIGNAL_DELAY_MS = 8_000L
        private const val WIFI_CONNECT_DELAY_MS = 2_500L
        private const val BEACON_PORT = 45454
        @Volatile
        var isRunning: Boolean = false
        @Volatile
        var isPendingReEnable: Boolean = false
        @Volatile
        var userStopped: Boolean = false
    }

    private val handler = Handler(Looper.getMainLooper())
    private val worker = Executors.newSingleThreadExecutor()
    private var networkCallback: ConnectivityManager.NetworkCallback? = null
    private var adbObserver: ContentObserver? = null
    private var sysReceiver: BroadcastReceiver? = null
    private var wakeLock: PowerManager.WakeLock? = null
    private var wifiLock: WifiManager.WifiLock? = null
    private var pendingReason: String = "Signal"

    private fun runBg(task: () -> Unit) {
        if (!worker.isShutdown) {
            worker.execute {
                try {
                    task()
                } catch (_: Exception) {
                }
            }
        }
    }

    /**
     * One-shot event-driven re-enable task.
     * Fires after OFF / Wi-Fi-connect / Unlock / Charger signals — executes off main thread.
     */
    private val reEnableTask = Runnable {
        isPendingReEnable = false
        if (!isRunning) return@Runnable
        if (!SelfHealEngine.isMasterEnabled(this)) return@Runnable

        val reason = pendingReason
        runBg {
            val current = SelfHealEngine.snapshotStatus(this, "SignalCheck($reason)")
            if (!current.wifiConnected) {
                SelfHealEngine.appendLog(this, "Check ($reason): Wi-Fi OFF — waiting for Wi-Fi")
                updateNotification(current)
                return@runBg
            }

            val needWifiAdb = SelfHealEngine.isAutoAdbWifiEnabled(this) && !current.adbWifiEnabled
            val needRoot5555 = SelfHealEngine.isRoot5555Enabled(this) && current.hasRoot && !current.tcp5555Listening

            if (!needWifiAdb && !needRoot5555) {
                updateNotification(current)
                sendUdpBeacon(current)
                return@runBg
            }

            val st = SelfHealEngine.heal(this, "Signal($reason)")
            updateNotification(st)
            if (st.adbWifiEnabled || st.tcp5555Listening) {
                sendUdpBeacon(st)
            } else if ((st.hasPermission || st.hasRoot) && st.wifiConnected) {
                handler.post { scheduleSignalReEnable("Retry-$reason", OFF_SIGNAL_DELAY_MS) }
            }
        }
    }

    /** Sends LAN UDP beacon (both directed subnet broadcast & 255.255.255.255) every 20s. */
    private val beaconTask = object : Runnable {
        override fun run() {
            if (!isRunning) return
            runBg {
                val st = SelfHealEngine.snapshotStatus(this@WatchdogService, "Beacon")
                if (st.wifiConnected && (st.adbWifiEnabled || st.tcp5555Listening)) {
                    sendUdpBeacon(st)
                }
            }
            handler.postDelayed(this, BEACON_INTERVAL_MS)
        }
    }

    /** Lightweight 60s Root :5555 health guard — only touches `su` if port 5555 actually closed. */
    private val root5555GuardTask = object : Runnable {
        override fun run() {
            if (!isRunning) return
            runBg {
                if (SelfHealEngine.isMasterEnabled(this@WatchdogService) &&
                    SelfHealEngine.isRoot5555Enabled(this@WatchdogService) &&
                    SelfHealEngine.isWifiConnected(this@WatchdogService) &&
                    !SelfHealEngine.isTcp5555Listening(250) &&
                    SelfHealEngine.hasRootAccess()
                ) {
                    val st = SelfHealEngine.heal(this@WatchdogService, "Root5555Guard")
                    updateNotification(st)
                    if (st.tcp5555Listening) sendUdpBeacon(st)
                }
            }
            handler.postDelayed(this, ROOT_5555_CHECK_MS)
        }
    }

    private fun scheduleSignalReEnable(reason: String, delayMs: Long) {
        handler.removeCallbacks(reEnableTask)
        pendingReason = reason
        isPendingReEnable = true
        val sec = (delayMs / 1000L).coerceAtLeast(1L)
        SelfHealEngine.appendLog(this, "Signal: $reason → checking in ${sec}s...")
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        nm.notify(NOTIF_ID, buildNotification("⏳ Re-enabling ADB in ${sec}s ($reason)..."))
        handler.postDelayed(reEnableTask, delayMs)
    }

    private fun cancelPendingReEnable() {
        if (isPendingReEnable) {
            handler.removeCallbacks(reEnableTask)
            isPendingReEnable = false
        }
    }

    override fun onCreate() {
        super.onCreate()
        isRunning = true
        userStopped = false
        createNotificationChannel()
        startForeground(NOTIF_ID, buildNotification("Monitoring Wi-Fi, Wireless ADB & Root :5555..."))
        acquireLocks()
        registerMonitors()
        runBg {
            val st = SelfHealEngine.heal(this, "ServiceStart")
            updateNotification(st)
            if (st.wifiConnected && (st.adbWifiEnabled || st.tcp5555Listening)) {
                sendUdpBeacon(st)
            }
        }
        HealWorker.ensureScheduled(this)
        HealAlarmReceiver.scheduleNext(this, 60_000L)
        handler.postDelayed(beaconTask, BEACON_INTERVAL_MS)
        handler.postDelayed(root5555GuardTask, ROOT_5555_CHECK_MS)
    }

    private fun sendUdpBeacon(st: HealStatus) {
        if (!st.wifiConnected) return
        try {
            val ip = SelfHealEngine.getWifiIpAddress(this)
            if (ip == "N/A") return
            val payload = JSONObject().apply {
                put("app", "adb_companion")
                put("model", Build.MODEL)
                put("ip", ip)
                put("adb_wifi", st.adbWifiEnabled)
                put("tcp_5555", st.tcp5555Listening)
                put("root", st.hasRoot)
            }.toString().toByteArray(Charsets.UTF_8)

            val targets = linkedSetOf<InetAddress>()
            SelfHealEngine.getWifiBroadcastAddress()?.let { targets.add(it) }
            try {
                targets.add(InetAddress.getByName("255.255.255.255"))
            } catch (_: Exception) {
            }

            DatagramSocket().use { sock ->
                sock.broadcast = true
                for (dest in targets) {
                    try {
                        val pkt = DatagramPacket(payload, payload.size, dest, BEACON_PORT)
                        sock.send(pkt)
                    } catch (_: Exception) {
                    }
                }
            }
        } catch (_: Exception) {
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        userStopped = false
        if (!isPendingReEnable) {
            runBg {
                val st = SelfHealEngine.heal(this, "ServicePing")
                updateNotification(st)
                if (st.wifiConnected && (st.adbWifiEnabled || st.tcp5555Listening)) {
                    sendUdpBeacon(st)
                }
            }
        }
        HealAlarmReceiver.scheduleNext(this, 60_000L)
        return START_STICKY
    }

    override fun onTaskRemoved(rootIntent: Intent?) {
        if (SelfHealEngine.isMasterEnabled(this) && !userStopped) {
            SelfHealEngine.appendLog(this, "App swiped away — scheduling auto-revive (2s)")
            HealAlarmReceiver.scheduleNext(this, 2_000L)
        }
        super.onTaskRemoved(rootIntent)
    }

    override fun onDestroy() {
        val shouldRevive = SelfHealEngine.isMasterEnabled(this) && !userStopped
        isRunning = false
        isPendingReEnable = false
        handler.removeCallbacksAndMessages(null)
        unregisterMonitors()
        releaseLocks()
        worker.shutdownNow()
        if (shouldRevive) {
            SelfHealEngine.appendLog(this, "Service killed by OS — scheduling revive (3s)")
            HealAlarmReceiver.scheduleNext(this, 3_000L)
        }
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private fun acquireLocks() {
        try {
            val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager
            if (pm != null) {
                if (wakeLock == null) {
                    wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "ADBCompanion::WatchdogLock").apply {
                        setReferenceCounted(false)
                    }
                }
                if (wakeLock?.isHeld == false) wakeLock?.acquire()
            }
        } catch (_: Exception) {
        }
        try {
            val wm = applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
            if (wm != null) {
                if (wifiLock == null) {
                    val mode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                        WifiManager.WIFI_MODE_FULL_LOW_LATENCY
                    } else {
                        @Suppress("DEPRECATION")
                        WifiManager.WIFI_MODE_FULL_HIGH_PERF
                    }
                    wifiLock = wm.createWifiLock(mode, "ADBCompanion::WifiKeepAlive").apply {
                        setReferenceCounted(false)
                    }
                }
                if (wifiLock?.isHeld == false) wifiLock?.acquire()
            }
        } catch (_: Exception) {
        }
    }

    private fun releaseLocks() {
        try {
            if (wakeLock?.isHeld == true) wakeLock?.release()
        } catch (_: Exception) {
        }
        wakeLock = null
        try {
            if (wifiLock?.isHeld == true) wifiLock?.release()
        } catch (_: Exception) {
        }
        wifiLock = null
    }

    private fun registerMonitors() {
        // 1. Event-driven Wi-Fi connect/disconnect signal
        try {
            val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
            val req = NetworkRequest.Builder()
                .addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
                .build()
            val cb = object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) {
                    handler.post {
                        if (SelfHealEngine.isMasterEnabled(this@WatchdogService)) {
                            scheduleSignalReEnable("Wi-Fi Connected", WIFI_CONNECT_DELAY_MS)
                        }
                    }
                }

                override fun onLost(network: Network) {
                    handler.post {
                        cancelPendingReEnable()
                        SelfHealEngine.appendLog(this@WatchdogService, "Signal: Wi-Fi lost — waiting for Wi-Fi")
                        runBg { updateNotification(SelfHealEngine.snapshotStatus(this@WatchdogService, "Wi-Fi Lost")) }
                    }
                }
            }
            cm.registerNetworkCallback(req, cb)
            networkCallback = cb
        } catch (_: Exception) {
        }

        // 2. Event-driven ContentObserver on `adb_wifi_enabled`
        try {
            val obs = object : ContentObserver(handler) {
                override fun onChange(selfChange: Boolean) {
                    if (!SelfHealEngine.isMasterEnabled(this@WatchdogService) ||
                        !SelfHealEngine.isAutoAdbWifiEnabled(this@WatchdogService)
                    ) {
                        return
                    }
                    val isOn = SelfHealEngine.isAdbWifiEnabled(this@WatchdogService)
                    if (isOn) {
                        cancelPendingReEnable()
                        SelfHealEngine.appendLog(this@WatchdogService, "Signal: Wireless Debugging ON")
                        runBg {
                            val st = SelfHealEngine.snapshotStatus(this@WatchdogService, "Wireless Debugging ON")
                            updateNotification(st)
                            if (st.wifiConnected) sendUdpBeacon(st)
                        }
                    } else if (SelfHealEngine.isWifiConnected(this@WatchdogService)) {
                        scheduleSignalReEnable("ADB Wi-Fi OFF", OFF_SIGNAL_DELAY_MS)
                    }
                }
            }
            contentResolver.registerContentObserver(
                Settings.Global.getUriFor("adb_wifi_enabled"),
                false,
                obs,
            )
            adbObserver = obs
        } catch (_: Exception) {
        }

        // 3. Screen unlock (USER_PRESENT), Screen ON, Charger connected & Wi-Fi state broadcasts
        try {
            val rx = object : BroadcastReceiver() {
                override fun onReceive(ctx: Context, intent: Intent) {
                    if (!SelfHealEngine.isMasterEnabled(this@WatchdogService)) return
                    if (!isPendingReEnable && SelfHealEngine.isWifiConnected(this@WatchdogService)) {
                        val tag = when (intent.action) {
                            Intent.ACTION_USER_PRESENT -> "Unlock"
                            Intent.ACTION_POWER_CONNECTED -> "Charger"
                            else -> "Wi-Fi State"
                        }
                        runBg {
                            val needAdb = SelfHealEngine.isAutoAdbWifiEnabled(this@WatchdogService) &&
                                !SelfHealEngine.isAdbWifiEnabled(this@WatchdogService)
                            val need5555 = SelfHealEngine.isRoot5555Enabled(this@WatchdogService) &&
                                !SelfHealEngine.isTcp5555Listening(200) &&
                                SelfHealEngine.hasRootAccess()
                            if (needAdb || need5555) {
                                handler.post { scheduleSignalReEnable(tag, WIFI_CONNECT_DELAY_MS) }
                            } else {
                                sendUdpBeacon(SelfHealEngine.snapshotStatus(this@WatchdogService, tag))
                            }
                        }
                    }
                }
            }
            val filter = IntentFilter().apply {
                addAction(Intent.ACTION_USER_PRESENT)
                addAction(Intent.ACTION_POWER_CONNECTED)
                addAction(WifiManager.WIFI_STATE_CHANGED_ACTION)
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                registerReceiver(rx, filter, RECEIVER_NOT_EXPORTED)
            } else {
                @Suppress("DEPRECATION")
                registerReceiver(rx, filter)
            }
            sysReceiver = rx
        } catch (_: Exception) {
        }
    }

    private fun unregisterMonitors() {
        networkCallback?.let {
            try {
                (getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager).unregisterNetworkCallback(it)
            } catch (_: Exception) {
            }
        }
        adbObserver?.let {
            try {
                contentResolver.unregisterContentObserver(it)
            } catch (_: Exception) {
            }
        }
        sysReceiver?.let {
            try {
                unregisterReceiver(it)
            } catch (_: Exception) {
            }
        }
    }

    private fun createNotificationChannel() {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        val ch = NotificationChannel(
            CHANNEL_ID,
            "ADB Companion Watchdog",
            NotificationManager.IMPORTANCE_LOW,
        ).apply {
            description = "Keeps Wireless Debugging & Root Port 5555 active on Wi-Fi"
            setShowBadge(false)
        }
        nm.createNotificationChannel(ch)
    }

    private fun buildNotification(text: String): Notification {
        val openIntent = Intent(this, MainActivity::class.java)
        val pi = PendingIntent.getActivity(
            this,
            0,
            openIntent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.stat_sys_data_bluetooth)
            .setContentTitle("⚡ ADB Control Companion v2.0")
            .setContentText(text)
            .setOngoing(true)
            .setContentIntent(pi)
            .build()
    }

    private fun updateNotification(st: HealStatus) {
        val txt = when {
            st.wifiConnected && st.tcp5555Listening -> "🟢 Root Fixed :5555 & Wi-Fi Active (${SelfHealEngine.getWifiIpAddress(this)})"
            st.wifiConnected && st.adbWifiEnabled -> "🟢 Wi-Fi & Wireless Debugging Active"
            !st.hasPermission && !st.hasRoot -> "Needs 1-time ADB WRITE_SECURE_SETTINGS or Root"
            !st.wifiEnabled -> "⚠️ Wi-Fi OFF — waiting for Wi-Fi"
            !st.wifiConnected -> "⏳ Connecting to Wi-Fi..."
            else -> "🔄 Re-enabling Wireless ADB..."
        }
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        nm.notify(NOTIF_ID, buildNotification(txt))
    }
}

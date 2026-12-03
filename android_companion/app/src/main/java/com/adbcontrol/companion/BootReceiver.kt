package com.adbcontrol.companion

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.core.content.ContextCompat

class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val action = intent.action ?: return
        if (
            action == Intent.ACTION_BOOT_COMPLETED ||
            action == Intent.ACTION_LOCKED_BOOT_COMPLETED ||
            action == Intent.ACTION_MY_PACKAGE_REPLACED ||
            action == "android.intent.action.QUICKBOOT_POWERON" ||
            action == "com.htc.intent.action.QUICKBOOT_POWERON"
        ) {
            val pending = goAsync()
            Thread {
                try {
                    SelfHealEngine.appendLog(context, "System event: $action")
                    if (SelfHealEngine.isMasterEnabled(context)) {
                        SelfHealEngine.heal(context, "Boot")
                        HealWorker.ensureScheduled(context)
                        HealAlarmReceiver.scheduleNext(context, 30_000L)
                        try {
                            val svc = Intent(context, WatchdogService::class.java)
                            ContextCompat.startForegroundService(context, svc)
                        } catch (e: Exception) {
                            SelfHealEngine.appendLog(context, "Service start deferred: ${e.message}")
                        }
                    }
                } finally {
                    pending.finish()
                }
            }.start()
        }
    }
}

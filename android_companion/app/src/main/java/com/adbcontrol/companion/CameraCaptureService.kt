package com.adbcontrol.companion

import android.Manifest
import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.graphics.ImageFormat
import android.hardware.camera2.CameraCaptureSession
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraDevice
import android.hardware.camera2.CameraManager
import android.hardware.camera2.CaptureRequest
import android.media.ImageReader
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import android.util.Size
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import java.io.File
import java.io.FileOutputStream
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Transparent on-demand Camera2 snapshot service for Android 8-14 (including Android 11 SM-A125F
 * where `scrcpy --video-source=camera` is unavailable).
 * Runs briefly with an explicit Foreground notification, warms up AE/AF (~750ms) on a dummy
 * SurfaceTexture, captures a single crisp JPEG, writes a `.done` marker, and immediately calls stopSelf().
 */
class CameraCaptureService : Service() {

    companion object {
        private const val CHANNEL_ID = "adb_companion_camera"
        private const val NOTIF_ID = 1002
        private const val HARD_TIMEOUT_MS = 10_000L
        private const val WARMUP_MS = 750L
    }

    private var bgThread: HandlerThread? = null
    private var bgHandler: Handler? = null
    private var cameraDevice: CameraDevice? = null
    private var captureSession: CameraCaptureSession? = null
    private var imageReader: ImageReader? = null
    private var previewReader: ImageReader? = null
    private val finished = AtomicBoolean(false)

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        finished.set(false)
        val facing = (intent?.getStringExtra("facing") ?: "back").lowercase().trim()
        val reqId = (intent?.getStringExtra("req_id") ?: "cam_snap").replace(Regex("[^A-Za-z0-9._-]"), "_")

        createChannel()
        val notif = buildNotification("📸 Capturing ${if (facing == "front") "Front" else "Back"} Camera photo...")
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                startForeground(NOTIF_ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA)
            } else {
                startForeground(NOTIF_ID, notif)
            }
        } catch (e: Exception) {
            writeErrorAndFinish(reqId, "Foreground camera start failed: ${e.message}")
            return START_NOT_STICKY
        }

        if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            writeErrorAndFinish(reqId, "CAMERA permission not granted")
            return START_NOT_STICKY
        }

        val thread = HandlerThread("ADBProCamSnap").apply { start() }
        bgThread = thread
        val handler = Handler(thread.looper)
        bgHandler = handler

        // Hard timeout so camera hardware is NEVER left open
        handler.postDelayed({
            if (!finished.get()) {
                writeErrorAndFinish(reqId, "Camera capture timed out")
            }
        }, HARD_TIMEOUT_MS)

        handler.post {
            try {
                openAndCapture(facing, reqId, handler)
            } catch (e: Exception) {
                writeErrorAndFinish(reqId, "Capture error: ${e.message}")
            }
        }
        return START_NOT_STICKY
    }

    @SuppressLint("MissingPermission")
    private fun openAndCapture(facing: String, reqId: String, handler: Handler) {
        val cm = getSystemService(Context.CAMERA_SERVICE) as CameraManager
        val wantFacing = if (facing == "front") {
            CameraCharacteristics.LENS_FACING_FRONT
        } else {
            CameraCharacteristics.LENS_FACING_BACK
        }

        var selectedId: String? = null
        var selectedChars: CameraCharacteristics? = null
        for (id in cm.cameraIdList) {
            val chars = cm.getCameraCharacteristics(id)
            if (chars.get(CameraCharacteristics.LENS_FACING) == wantFacing) {
                selectedId = id
                selectedChars = chars
                break
            }
        }
        if (selectedId == null || selectedChars == null) {
            writeErrorAndFinish(reqId, "No $facing camera found on device")
            return
        }

        val sensorOrientation = selectedChars.get(CameraCharacteristics.SENSOR_ORIENTATION) ?: 90
        val map = selectedChars.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP)
        val jpegSizes = map?.getOutputSizes(ImageFormat.JPEG) ?: emptyArray()
        val bestJpeg = pickBestSize(jpegSizes, maxWidth = 1600)
        val prevSizes = map?.getOutputSizes(ImageFormat.YUV_420_888) ?: emptyArray()
        val bestPrev = pickBestSize(prevSizes, maxWidth = 640)

        val outDir = getExternalFilesDir(null) ?: filesDir
        if (!outDir.exists()) outDir.mkdirs()
        val jpgFile = File(outDir, "$reqId.jpg")
        val doneFile = File(outDir, "$reqId.done")

        val reader = ImageReader.newInstance(bestJpeg.width, bestJpeg.height, ImageFormat.JPEG, 2)
        imageReader = reader
        reader.setOnImageAvailableListener({ r ->
            var img: android.media.Image? = null
            var captured = false
            try {
                img = r.acquireLatestImage() ?: return@setOnImageAvailableListener
                val buf = img.planes[0].buffer
                val bytes = ByteArray(buf.remaining())
                buf.get(bytes)
                FileOutputStream(jpgFile).use { it.write(bytes) }
                doneFile.writeText("OK:${bytes.size}:${bestJpeg.width}x${bestJpeg.height}")
                SelfHealEngine.appendLog(this, "📸 Camera ($facing) snapshot saved (${bytes.size / 1024} KB)")
                captured = true
            } catch (e: Exception) {
                writeErrorAndFinish(reqId, "Failed saving JPEG: ${e.message}")
            } finally {
                try {
                    img?.close()
                } catch (_: Exception) {
                }
            }
            if (captured) {
                finishCleanly()
            }
        }, handler)

        // Actively drain YUV preview frames (zero EGL needed; never stalls MediaTek/Samsung HALs)
        val pReader = ImageReader.newInstance(bestPrev.width, bestPrev.height, ImageFormat.YUV_420_888, 2)
        previewReader = pReader
        pReader.setOnImageAvailableListener({ r ->
            try {
                r.acquireLatestImage()?.close()
            } catch (_: Exception) {
            }
        }, handler)
        val prevSurf = pReader.surface

        cm.openCamera(selectedId, object : CameraDevice.StateCallback() {
            override fun onOpened(camera: CameraDevice) {
                cameraDevice = camera
                try {
                    @Suppress("DEPRECATION")
                    camera.createCaptureSession(
                        listOf(prevSurf, reader.surface),
                        object : CameraCaptureSession.StateCallback() {
                            override fun onConfigured(session: CameraCaptureSession) {
                                captureSession = session
                                try {
                                    // 1. Run short preview warmup on dummy SurfaceTexture so AE/AF settles brightly
                                    val prevReq = camera.createCaptureRequest(CameraDevice.TEMPLATE_PREVIEW).apply {
                                        addTarget(prevSurf)
                                        set(CaptureRequest.CONTROL_MODE, CaptureRequest.CONTROL_MODE_AUTO)
                                        set(CaptureRequest.CONTROL_AE_MODE, CaptureRequest.CONTROL_AE_MODE_ON)
                                        set(CaptureRequest.CONTROL_AF_MODE, CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_PICTURE)
                                    }.build()
                                    session.setRepeatingRequest(prevReq, null, handler)

                                    // 2. After warmup, trigger crisp still JPEG capture
                                    handler.postDelayed({
                                        if (finished.get()) return@postDelayed
                                        try {
                                            session.stopRepeating()
                                            val stillReq = camera.createCaptureRequest(CameraDevice.TEMPLATE_STILL_CAPTURE).apply {
                                                addTarget(reader.surface)
                                                set(CaptureRequest.CONTROL_MODE, CaptureRequest.CONTROL_MODE_AUTO)
                                                set(CaptureRequest.CONTROL_AE_MODE, CaptureRequest.CONTROL_AE_MODE_ON)
                                                set(CaptureRequest.CONTROL_AF_MODE, CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_PICTURE)
                                                set(CaptureRequest.JPEG_QUALITY, 90.toByte())
                                                set(CaptureRequest.JPEG_ORIENTATION, sensorOrientation)
                                            }.build()
                                            session.capture(stillReq, null, handler)
                                        } catch (e: Exception) {
                                            writeErrorAndFinish(reqId, "Still capture failed: ${e.message}")
                                        }
                                    }, WARMUP_MS)
                                } catch (e: Exception) {
                                    writeErrorAndFinish(reqId, "Warmup request failed: ${e.message}")
                                }
                            }

                            override fun onConfigureFailed(session: CameraCaptureSession) {
                                writeErrorAndFinish(reqId, "Camera session configure failed")
                            }
                        },
                        handler,
                    )
                } catch (e: Exception) {
                    writeErrorAndFinish(reqId, "Session creation failed: ${e.message}")
                }
            }

            override fun onDisconnected(camera: CameraDevice) {
                camera.close()
                writeErrorAndFinish(reqId, "Camera disconnected")
            }

            override fun onError(camera: CameraDevice, error: Int) {
                camera.close()
                writeErrorAndFinish(reqId, "Camera error code: $error")
            }
        }, handler)
    }

    private fun pickBestSize(sizes: Array<Size>, maxWidth: Int): Size {
        if (sizes.isEmpty()) return Size(1280, 720)
        val filtered = sizes.filter { it.width <= maxWidth && it.height <= maxWidth }
        val pool = if (filtered.isNotEmpty()) filtered else sizes.toList()
        return pool.maxByOrNull { it.width.toLong() * it.height.toLong() } ?: Size(1280, 720)
    }

    private fun writeErrorAndFinish(reqId: String, msg: String) {
        if (!finished.compareAndSet(false, true)) return
        try {
            val outDir = getExternalFilesDir(null) ?: filesDir
            if (!outDir.exists()) outDir.mkdirs()
            File(outDir, "$reqId.err").writeText(msg)
            SelfHealEngine.appendLog(this, "❌ Camera error: $msg")
        } catch (_: Exception) {
        }
        cleanupResources()
        stopSelf()
    }

    private fun finishCleanly() {
        if (!finished.compareAndSet(false, true)) return
        cleanupResources()
        stopSelf()
    }

    private fun cleanupResources() {
        try {
            captureSession?.close()
        } catch (_: Exception) {
        }
        captureSession = null
        try {
            cameraDevice?.close()
        } catch (_: Exception) {
        }
        cameraDevice = null
        try {
            imageReader?.close()
        } catch (_: Exception) {
        }
        imageReader = null
        try {
            previewReader?.close()
        } catch (_: Exception) {
        }
        previewReader = null
        try {
            bgThread?.quitSafely()
        } catch (_: Exception) {
        }
        bgThread = null
        bgHandler = null
    }

    override fun onDestroy() {
        cleanupResources()
        super.onDestroy()
    }

    private fun createChannel() {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        val ch = NotificationChannel(
            CHANNEL_ID,
            "ADB Companion Camera Snapshot",
            NotificationManager.IMPORTANCE_LOW,
        ).apply {
            description = "Shown briefly while capturing an on-demand developer camera photo"
            setShowBadge(false)
        }
        nm.createNotificationChannel(ch)
    }

    private fun buildNotification(text: String): Notification {
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_menu_camera)
            .setContentTitle("⚡ ADB Control Companion")
            .setContentText(text)
            .setOngoing(true)
            .build()
    }
}

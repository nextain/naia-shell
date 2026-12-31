package land.naia.capacitor.voice

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.audiofx.AcousticEchoCanceler
import android.media.audiofx.AutomaticGainControl
import android.media.audiofx.NoiseSuppressor
import android.os.Build
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import java.util.UUID

/**
 * Capacitor Android plugin providing hardware-AEC voice communication audio
 * session management (`MODE_IN_COMMUNICATION`, audio focus, optional Bluetooth
 * SCO routing) with session-token isolation and clean teardown.
 */
@CapacitorPlugin(name = "NaiaVoiceAudio")
class NaiaVoiceAudioPlugin : Plugin() {
    private val lock = Any()
    private var activeSessionToken: String? = null
    private var previousAudioMode: Int? = null
    private var scoStartedBySession: Boolean = false
    private var focusRequest: AudioFocusRequest? = null

    @PluginMethod
    fun isAvailable(call: PluginCall) {
        val audioManager = context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
        val supported = audioManager != null
        val ret = JSObject().apply {
            put("supported", supported)
            put("platform", "android")
            put("hardwareAec", AcousticEchoCanceler.isAvailable())
            put("hardwareNs", NoiseSuppressor.isAvailable())
            put("hardwareAgc", AutomaticGainControl.isAvailable())
        }
        call.resolve(ret)
    }

    @PluginMethod
    fun acquireAudioSession(call: PluginCall) {
        val audioManager = context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
        if (audioManager == null) {
            call.resolve(
                JSObject().apply {
                    put("ok", false)
                    put("error", "audio_manager_unavailable")
                }
            )
            return
        }

        val wantAec = call.getBoolean("aec", true) ?: true
        val wantNs = call.getBoolean("ns", true) ?: true
        val wantAgc = call.getBoolean("agc", true) ?: true
        val wantBluetoothSco = call.getBoolean("bluetoothSco", false) ?: false

        synchronized(lock) {
            // Cleanly release any prior active session before starting a new one.
            if (activeSessionToken != null) {
                releaseInternalLocked(audioManager)
            }

            previousAudioMode = audioManager.mode

            val focusGranted = requestVoiceFocusLocked(audioManager)
            if (!focusGranted) {
                previousAudioMode = null
                call.resolve(
                    JSObject().apply {
                        put("ok", false)
                        put("error", "audio_focus_denied")
                    }
                )
                return
            }

            try {
                audioManager.mode = AudioManager.MODE_IN_COMMUNICATION
                if (wantBluetoothSco && audioManager.isBluetoothScoAvailableOffCall) {
                    @Suppress("DEPRECATION")
                    audioManager.startBluetoothSco()
                    @Suppress("DEPRECATION")
                    audioManager.isBluetoothScoOn = true
                    scoStartedBySession = true
                } else {
                    scoStartedBySession = false
                }

                val token = UUID.randomUUID().toString()
                activeSessionToken = token

                call.resolve(
                    JSObject().apply {
                        put("ok", true)
                        put("sessionToken", token)
                        put("hardwareAecActive", wantAec && AcousticEchoCanceler.isAvailable())
                        put("hardwareNsActive", wantNs && NoiseSuppressor.isAvailable())
                        put("hardwareAgcActive", wantAgc && AutomaticGainControl.isAvailable())
                    }
                )
            } catch (err: Exception) {
                releaseInternalLocked(audioManager)
                call.resolve(
                    JSObject().apply {
                        put("ok", false)
                        put("error", err.message ?: "audio_session_acquire_failed")
                    }
                )
            }
        }
    }

    @PluginMethod
    fun releaseAudioSession(call: PluginCall) {
        val requestedToken = call.getString("sessionToken")
        val audioManager = context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
        synchronized(lock) {
            if (audioManager != null &&
                activeSessionToken != null &&
                (requestedToken == null || requestedToken == activeSessionToken)
            ) {
                releaseInternalLocked(audioManager)
            }
        }
        call.resolve()
    }

    override fun handleOnDestroy() {
        val audioManager = context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
        synchronized(lock) {
            if (audioManager != null && activeSessionToken != null) {
                releaseInternalLocked(audioManager)
            }
        }
        super.handleOnDestroy()
    }

    private fun requestVoiceFocusLocked(audioManager: AudioManager): Boolean {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val attrs = AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                .build()
            val req = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
                .setAudioAttributes(attrs)
                .setAcceptsDelayedFocusGain(false)
                .build()
            val result = audioManager.requestAudioFocus(req)
            if (result == AudioManager.AUDIOFOCUS_REQUEST_GRANTED) {
                focusRequest = req
                true
            } else {
                false
            }
        } else {
            @Suppress("DEPRECATION")
            val result = audioManager.requestAudioFocus(
                null,
                AudioManager.STREAM_VOICE_CALL,
                AudioManager.AUDIOFOCUS_GAIN_TRANSIENT
            )
            result == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
        }
    }

    private fun releaseInternalLocked(audioManager: AudioManager) {
        try {
            if (scoStartedBySession) {
                @Suppress("DEPRECATION")
                audioManager.isBluetoothScoOn = false
                @Suppress("DEPRECATION")
                audioManager.stopBluetoothSco()
            }
        } catch (_: Exception) {
            // Ignore Bluetooth SCO teardown exceptions.
        } finally {
            scoStartedBySession = false
        }

        try {
            previousAudioMode?.let { prevMode ->
                audioManager.mode = prevMode
            }
        } catch (_: Exception) {
            // Ignore audio mode restoration exceptions.
        } finally {
            previousAudioMode = null
        }

        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                focusRequest?.let { req ->
                    audioManager.abandonAudioFocusRequest(req)
                }
            } else {
                @Suppress("DEPRECATION")
                audioManager.abandonAudioFocus(null)
            }
        } catch (_: Exception) {
            // Ignore focus abandonment exceptions.
        } finally {
            focusRequest = null
            activeSessionToken = null
        }
    }
}

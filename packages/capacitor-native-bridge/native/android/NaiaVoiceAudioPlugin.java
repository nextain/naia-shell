package land.naia.capacitor.voice;

import android.content.Context;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.media.audiofx.AcousticEchoCanceler;
import android.media.audiofx.AutomaticGainControl;
import android.media.audiofx.NoiseSuppressor;
import android.os.Build;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.UUID;

/**
 * Pure-Java Capacitor Android plugin providing hardware-AEC voice communication
 * audio session management ({@code AudioManager.MODE_IN_COMMUNICATION}, audio
 * focus, optional Bluetooth SCO routing) with session-token isolation and clean
 * teardown without requiring the Kotlin Gradle plugin.
 */
@CapacitorPlugin(name = "NaiaVoiceAudio")
public class NaiaVoiceAudioPlugin extends Plugin {
    private final Object lock = new Object();
    private String activeSessionToken = null;
    private Integer previousAudioMode = null;
    private boolean scoStartedBySession = false;
    private Object focusRequest = null;

    private AudioManager getAudioManager() {
        Context context = getContext();
        if (context == null) {
            return null;
        }
        Object service = context.getSystemService(Context.AUDIO_SERVICE);
        return (service instanceof AudioManager) ? (AudioManager) service : null;
    }

    @PluginMethod
    public void isAvailable(PluginCall call) {
        AudioManager audioManager = getAudioManager();
        boolean supported = audioManager != null;
        JSObject ret = new JSObject();
        ret.put("supported", supported);
        ret.put("platform", "android");
        ret.put("hardwareAec", AcousticEchoCanceler.isAvailable());
        ret.put("hardwareNs", NoiseSuppressor.isAvailable());
        ret.put("hardwareAgc", AutomaticGainControl.isAvailable());
        call.resolve(ret);
    }

    @PluginMethod
    public void acquireAudioSession(PluginCall call) {
        AudioManager audioManager = getAudioManager();
        if (audioManager == null) {
            JSObject errRet = new JSObject();
            errRet.put("ok", false);
            errRet.put("error", "audio_manager_unavailable");
            call.resolve(errRet);
            return;
        }

        Boolean aecParam = call.getBoolean("aec", true);
        Boolean nsParam = call.getBoolean("ns", true);
        Boolean agcParam = call.getBoolean("agc", true);
        Boolean scoParam = call.getBoolean("bluetoothSco", false);
        boolean wantAec = aecParam != null ? aecParam : true;
        boolean wantNs = nsParam != null ? nsParam : true;
        boolean wantAgc = agcParam != null ? agcParam : true;
        boolean wantBluetoothSco = scoParam != null && scoParam;

        synchronized (lock) {
            // Cleanly release any prior active session before starting a new one.
            if (activeSessionToken != null) {
                releaseInternalLocked(audioManager);
            }

            previousAudioMode = audioManager.getMode();

            boolean focusGranted = requestVoiceFocusLocked(audioManager);
            if (!focusGranted) {
                previousAudioMode = null;
                JSObject denied = new JSObject();
                denied.put("ok", false);
                denied.put("error", "audio_focus_denied");
                call.resolve(denied);
                return;
            }

            try {
                audioManager.setMode(AudioManager.MODE_IN_COMMUNICATION);
                if (wantBluetoothSco && audioManager.isBluetoothScoAvailableOffCall()) {
                    startBluetoothScoCompat(audioManager);
                    scoStartedBySession = true;
                } else {
                    scoStartedBySession = false;
                }

                String token = UUID.randomUUID().toString();
                activeSessionToken = token;

                JSObject okRet = new JSObject();
                okRet.put("ok", true);
                okRet.put("sessionToken", token);
                okRet.put("hardwareAecActive", wantAec && AcousticEchoCanceler.isAvailable());
                okRet.put("hardwareNsActive", wantNs && NoiseSuppressor.isAvailable());
                okRet.put("hardwareAgcActive", wantAgc && AutomaticGainControl.isAvailable());
                call.resolve(okRet);
            } catch (Exception err) {
                releaseInternalLocked(audioManager);
                JSObject failRet = new JSObject();
                failRet.put("ok", false);
                failRet.put(
                    "error",
                    err.getMessage() != null ? err.getMessage() : "audio_session_acquire_failed"
                );
                call.resolve(failRet);
            }
        }
    }

    @PluginMethod
    public void releaseAudioSession(PluginCall call) {
        String requestedToken = call.getString("sessionToken");
        AudioManager audioManager = getAudioManager();
        synchronized (lock) {
            if (
                audioManager != null &&
                activeSessionToken != null &&
                (requestedToken == null || requestedToken.equals(activeSessionToken))
            ) {
                releaseInternalLocked(audioManager);
            }
        }
        call.resolve();
    }

    @Override
    protected void handleOnDestroy() {
        AudioManager audioManager = getAudioManager();
        synchronized (lock) {
            if (audioManager != null && activeSessionToken != null) {
                releaseInternalLocked(audioManager);
            }
        }
        super.handleOnDestroy();
    }

    @SuppressWarnings("deprecation")
    private void startBluetoothScoCompat(AudioManager audioManager) {
        audioManager.startBluetoothSco();
        audioManager.setBluetoothScoOn(true);
    }

    @SuppressWarnings("deprecation")
    private void stopBluetoothScoCompat(AudioManager audioManager) {
        audioManager.setBluetoothScoOn(false);
        audioManager.stopBluetoothSco();
    }

    @SuppressWarnings("deprecation")
    private boolean requestVoiceFocusLocked(AudioManager audioManager) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            AudioAttributes attrs = new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                .build();
            AudioFocusRequest req = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
                .setAudioAttributes(attrs)
                .setAcceptsDelayedFocusGain(false)
                .build();
            int result = audioManager.requestAudioFocus(req);
            if (result == AudioManager.AUDIOFOCUS_REQUEST_GRANTED) {
                focusRequest = req;
                return true;
            }
            return false;
        }
        int result = audioManager.requestAudioFocus(
            null,
            AudioManager.STREAM_VOICE_CALL,
            AudioManager.AUDIOFOCUS_GAIN_TRANSIENT
        );
        return result == AudioManager.AUDIOFOCUS_REQUEST_GRANTED;
    }

    @SuppressWarnings("deprecation")
    private void releaseInternalLocked(AudioManager audioManager) {
        try {
            if (scoStartedBySession) {
                stopBluetoothScoCompat(audioManager);
            }
        } catch (Exception ignored) {
            // Ignore Bluetooth SCO teardown exceptions.
        } finally {
            scoStartedBySession = false;
        }

        try {
            if (previousAudioMode != null) {
                audioManager.setMode(previousAudioMode);
            }
        } catch (Exception ignored) {
            // Ignore audio mode restoration exceptions.
        } finally {
            previousAudioMode = null;
        }

        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                if (focusRequest != null) {
                    audioManager.abandonAudioFocusRequest((AudioFocusRequest) focusRequest);
                }
            } else {
                audioManager.abandonAudioFocus(null);
            }
        } catch (Exception ignored) {
            // Ignore focus abandonment exceptions.
        } finally {
            focusRequest = null;
            activeSessionToken = null;
        }
    }
}

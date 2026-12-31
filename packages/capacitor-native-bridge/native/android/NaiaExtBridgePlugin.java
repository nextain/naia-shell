package land.naia.capacitor.ext;

import android.app.Activity;
import android.content.ClipData;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.ParcelFileDescriptor;
import android.provider.DocumentsContract;
import android.provider.OpenableColumns;
import android.util.Base64;
import androidx.activity.result.ActivityResult;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.channels.FileChannel;
import java.nio.charset.StandardCharsets;
import java.nio.file.StandardOpenOption;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Pure-Java Capacitor Android plugin implementing {@code naia-ext-bridge:v1} (v1.2).
 *
 * Deliberately exposes {@code prepareTwoPhaseSave} / {@code commitTwoPhaseSave} /
 * {@code abortTwoPhaseSave} (and NOT {@code stageAtomicExport}) so
 * {@code ext-bridge-adapter.ts} auto-selects {@code saveCommitMode = "two_phase"}.
 *
 * Security invariants:
 * - Zero Kotlin dependency (pure Java matching {@code NaiaLanBridgePlugin.java}).
 * - {@code openFile}: SAF {@code ACTION_OPEN_DOCUMENT}, bounded 25 MiB (+1 probe),
 *   strict extension allowlist paired with ZIP/OLE2 magic bytes.
 * - {@code saveCopy} ({@code two_phase}): {@code ACTION_CREATE_DOCUMENT} without
 *   writing bytes; 16-byte {@code SecureRandom} one-shot {@code sessionId};
 *   {@code commitTwoPhaseSave} writes + {@code flush()} + {@code getFD().sync()};
 *   {@code abortTwoPhaseSave} deletes empty SAF placeholder with 0 bytes written.
 * - {@code shareFile}: FileProvider URI under {@code cacheDir/ext-share/<uuid>/},
 *   honest Android semantics returning {@code shared: false, launched: true,
 *   completionStatus: "launched"} (NEVER {@code shared: true}).
 * - {@code draftSync}: 7 cohesive methods under
 *   {@code filesDir/ext-drafts/<accountScopeHash>/<appId>/} with zero Unicode
 *   normalization, raw UTF-8 SHA-256 leaf keys, generation-stamped crash-atomic
 *   blob overwrite, sync-gated stale-blob sweep, SHA-256 read verification,
 *   7d TTL, LRU 5 cap, and 128 MiB per-app quota.
 */
@CapacitorPlugin(name = "NaiaExtBridge")
public class NaiaExtBridgePlugin extends Plugin {
    static final int MAX_BYTES = 26_214_400; // 25 MiB
    static final int DEFAULT_MAX_SNAPSHOTS = 5;
    static final int DEFAULT_TTL_DAYS = 7;
    static final long TTL_MS = 7L * 24L * 60L * 60L * 1000L;
    static final long APP_QUOTA_BYTES = 128L * 1024L * 1024L; // 128 MiB
    static final long MAX_SAFE_JS_INT = 9_007_199_254_740_991L;
    static final long SAVE_SESSION_TTL_MS = 5L * 60L * 1000L;
    static final int MAX_PENDING_SAVE_SESSIONS = 16;
    static final long SHARE_TEMP_TTL_MS = 60L * 60L * 1000L; // 1 hour

    private static final String EXT_DRAFTS_DIR_NAME = "ext-drafts";
    private static final String EXT_SHARE_DIR_NAME = "ext-share";

    private static final byte[] ZIP_MAGIC = new byte[] { 0x50, 0x4B, 0x03, 0x04 };
    private static final byte[] OLE2_MAGIC = new byte[] {
        (byte) 0xD0, (byte) 0xCF, 0x11, (byte) 0xE0,
        (byte) 0xA1, (byte) 0xB1, 0x1A, (byte) 0xE1
    };

    private static final Set<String> ALLOWED_OPEN_EXTS = Collections.unmodifiableSet(
        new HashSet<>(Arrays.asList(".docx", ".hwpx", ".hwp"))
    );
    private static final Set<String> ALLOWED_SAVE_EXTS = Collections.unmodifiableSet(
        new HashSet<>(Arrays.asList(".docx", ".hwpx"))
    );
    private static final Set<String> ALLOWED_SHARE_EXTS = ALLOWED_OPEN_EXTS;

    private static final Pattern ACCOUNT_SCOPE_HEX_RE = Pattern.compile("^[0-9a-f]{64}$");
    private static final Pattern APP_ID_RE = Pattern.compile("^[A-Za-z0-9._-]{1,128}$");
    private static final Pattern DOC_KEY_RE = Pattern.compile(
        "^(host:[a-f0-9]{64}:[a-f0-9]{64}|local:[a-f0-9]{64}:[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}|new:[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$"
    );
    private static final Pattern KEY_PREFIX_RE = Pattern.compile(
        "^(host:[a-f0-9]{64}:|local:[a-f0-9]{64}:|local:|new:)$"
    );
    private static final Pattern CONTROL_CHARS_RE = Pattern.compile("[\\x00-\\x1f\\x7f]");

    private static final String MIME_DOCX =
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    private static final String MIME_HWPX = "application/hwp+zip";
    private static final String MIME_HWP = "application/x-hwp";

    private final ExecutorService executor = Executors.newCachedThreadPool();
    private final SecureRandom secureRandom = new SecureRandom();

    private final ConcurrentHashMap<String, Set<String>> pendingOpenAccepts = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String, StagedCreateRequest> pendingCreateRequests = new ConcurrentHashMap<>();

    private final Object saveSessionsLock = new Object();
    private final LinkedHashMap<String, PendingSaveSession> pendingSaveSessions = new LinkedHashMap<>();

    private final Object draftLock = new Object();

    private static final class StagedCreateRequest {
        final byte[] bytes;
        final Long docRevision;

        StagedCreateRequest(byte[] bytes, Long docRevision) {
            this.bytes = bytes;
            this.docRevision = docRevision;
        }
    }

    private static final class PendingSaveSession {
        final Uri uri;
        final byte[] bytes;
        final Long docRevision;
        final long createdAtMs;

        PendingSaveSession(Uri uri, byte[] bytes, Long docRevision, long createdAtMs) {
            this.uri = uri;
            this.bytes = bytes;
            this.docRevision = docRevision;
            this.createdAtMs = createdAtMs;
        }
    }

    static final class DraftEnvelope {
        final JSONObject record;
        final String blobFile;
        final String bytesSha256;
        final long savedAtMs;
        final long lastAccessedAtMs;
        final String docKey;
        final long byteLength;
        final File jsonFile;

        DraftEnvelope(
            JSONObject record,
            String blobFile,
            String bytesSha256,
            long savedAtMs,
            long lastAccessedAtMs,
            String docKey,
            long byteLength,
            File jsonFile
        ) {
            this.record = record;
            this.blobFile = blobFile;
            this.bytesSha256 = bytesSha256;
            this.savedAtMs = savedAtMs;
            this.lastAccessedAtMs = lastAccessedAtMs;
            this.docKey = docKey;
            this.byteLength = byteLength;
            this.jsonFile = jsonFile;
        }
    }

    static final class DraftGetResult {
        final JSONObject record;
        final byte[] bytes;

        DraftGetResult(JSONObject record, byte[] bytes) {
            this.record = record;
            this.bytes = bytes;
        }
    }

    static final class DraftStoreException extends IOException {
        final String errorCode;

        DraftStoreException(String errorCode, String message) {
            super(message);
            this.errorCode = errorCode;
        }
    }

    // -----------------------------------------------------------------------
    // Helper utilities & strict validators (ZERO Unicode normalization)
    // -----------------------------------------------------------------------

    private static JSObject errorResult(String errorCode, String message) {
        JSObject obj = new JSObject();
        obj.put("ok", false);
        obj.put("errorCode", errorCode);
        obj.put("error", message);
        return obj;
    }

    private static boolean hasControlChars(String value) {
        return value != null && CONTROL_CHARS_RE.matcher(value).find();
    }

    private static String extractLowercaseExtension(String fileName) {
        if (fileName == null) return "";
        int dot = fileName.lastIndexOf('.');
        if (dot <= 0 || dot == fileName.length() - 1) return "";
        return fileName.substring(dot).toLowerCase(Locale.US);
    }

    static boolean isSafeBasename(String fileName, Set<String> allowedExts) {
        if (fileName == null || fileName.isEmpty() || fileName.length() > 255) {
            return false;
        }
        if (fileName.contains("/") || fileName.contains("\\") || fileName.contains("..")) {
            return false;
        }
        if (hasControlChars(fileName)) {
            return false;
        }
        String ext = extractLowercaseExtension(fileName);
        return allowedExts.contains(ext);
    }

    private static boolean startsWith(byte[] data, byte[] magic) {
        if (data == null || data.length < magic.length) return false;
        for (int i = 0; i < magic.length; i++) {
            if (data[i] != magic[i]) return false;
        }
        return true;
    }

    static boolean matchesExtensionPairedMagic(String ext, byte[] bytes) {
        if (".docx".equals(ext) || ".hwpx".equals(ext)) {
            return startsWith(bytes, ZIP_MAGIC);
        }
        if (".hwp".equals(ext)) {
            return startsWith(bytes, OLE2_MAGIC);
        }
        return false;
    }

    private static boolean isValidAccountScopeHash(String value) {
        if (value == null) return false;
        return "local-anon".equals(value) || ACCOUNT_SCOPE_HEX_RE.matcher(value).matches();
    }

    private static boolean isValidAppId(String value) {
        if (value == null || !APP_ID_RE.matcher(value).matches()) {
            return false;
        }
        if (".".equals(value) || value.contains("..") || value.startsWith(".") || value.endsWith(".")) {
            return false;
        }
        return true;
    }

    private static boolean isValidDocKey(String value) {
        return value != null && DOC_KEY_RE.matcher(value).matches();
    }

    private static boolean isValidKeyPrefix(String value) {
        return value != null && KEY_PREFIX_RE.matcher(value).matches();
    }

    /**
     * Validates a raw UTF-8 relative sourcePath WITHOUT any Unicode normalization
     * or trimming.
     */
    private static boolean isValidRawSourcePath(String value) {
        if (value == null || value.isEmpty() || value.length() > 512) {
            return false;
        }
        if (value.startsWith("/") || value.indexOf('\\') >= 0) {
            return false;
        }
        if (hasControlChars(value)) {
            return false;
        }
        String[] segments = value.split("/", -1);
        for (String seg : segments) {
            if ("..".equals(seg)) {
                return false;
            }
        }
        return true;
    }

    static Long parseOptionalDocRevision(JSONObject data, String key) throws IllegalArgumentException {
        if (data == null || !data.has(key) || data.isNull(key)) {
            return null;
        }
        Object raw = data.opt(key);
        if (!(raw instanceof Number) || raw instanceof Boolean) {
            throw new IllegalArgumentException("docRevision must be a safe non-negative integer");
        }
        if (raw instanceof Double || raw instanceof Float) {
            double d = ((Number) raw).doubleValue();
            if (!Double.isFinite(d) || Math.floor(d) != d || d < 0 || d > (double) MAX_SAFE_JS_INT) {
                throw new IllegalArgumentException("docRevision out of safe integer range");
            }
            return (long) d;
        }
        long v = ((Number) raw).longValue();
        if (v < 0L || v > MAX_SAFE_JS_INT) {
            throw new IllegalArgumentException("docRevision out of safe integer range");
        }
        return v;
    }

    static long parseRequiredSafeInt(JSONObject obj, String key) throws IllegalArgumentException {
        if (obj == null || !obj.has(key) || obj.isNull(key)) {
            throw new IllegalArgumentException("Missing integer field: " + key);
        }
        Object raw = obj.opt(key);
        if (!(raw instanceof Number) || raw instanceof Boolean) {
            throw new IllegalArgumentException("Field must be an integer: " + key);
        }
        if (raw instanceof Double || raw instanceof Float) {
            double d = ((Number) raw).doubleValue();
            if (!Double.isFinite(d) || Math.floor(d) != d || d < 0 || d > (double) MAX_SAFE_JS_INT) {
                throw new IllegalArgumentException("Field out of safe integer range: " + key);
            }
            return (long) d;
        }
        long v = ((Number) raw).longValue();
        if (v < 0L || v > MAX_SAFE_JS_INT) {
            throw new IllegalArgumentException("Field out of safe integer range: " + key);
        }
        return v;
    }

    private String randomHex(int byteCount) {
        byte[] buf = new byte[byteCount];
        secureRandom.nextBytes(buf);
        return bytesToHex(buf);
    }

    private static String bytesToHex(byte[] bytes) {
        char[] hexChars = new char[bytes.length * 2];
        final char[] digits = "0123456789abcdef".toCharArray();
        for (int i = 0; i < bytes.length; i++) {
            int v = bytes[i] & 0xFF;
            hexChars[i * 2] = digits[v >>> 4];
            hexChars[i * 2 + 1] = digits[v & 0x0F];
        }
        return new String(hexChars);
    }

    private static String sha256Hex(byte[] bytes) {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            return bytesToHex(md.digest(bytes));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("SHA-256 unavailable", e);
        }
    }

    private static String sha256HexUtf8Raw(String input) {
        return sha256Hex(input.getBytes(StandardCharsets.UTF_8));
    }

    private static byte[] decodeBase64Strict(String b64) {
        if (b64 == null || b64.isEmpty()) {
            return null;
        }
        try {
            return Base64.decode(b64, Base64.DEFAULT);
        } catch (IllegalArgumentException e) {
            return null;
        }
    }

    private static String inferMimeType(String fileName, String requestedMimeType) {
        if (requestedMimeType != null && !requestedMimeType.trim().isEmpty()) {
            return requestedMimeType.trim();
        }
        String ext = extractLowercaseExtension(fileName);
        if (".docx".equals(ext)) return MIME_DOCX;
        if (".hwpx".equals(ext)) return MIME_HWPX;
        if (".hwp".equals(ext)) return MIME_HWP;
        return "application/octet-stream";
    }

    private static byte[] readBoundedStream(InputStream is, int maxBytes) throws IOException {
        ByteArrayOutputStream baos = new ByteArrayOutputStream();
        byte[] buf = new byte[16 * 1024];
        int total = 0;
        int n;
        while ((n = is.read(buf)) != -1) {
            total += n;
            if (total > maxBytes) {
                throw new FileTooLargeException("File exceeds maximum allowed size of " + maxBytes + " bytes");
            }
            baos.write(buf, 0, n);
        }
        return baos.toByteArray();
    }

    private static final class FileTooLargeException extends IOException {
        FileTooLargeException(String message) {
            super(message);
        }
    }

    private static String resolveDisplayName(ContentResolver resolver, Uri uri) {
        Cursor cursor = null;
        try {
            cursor = resolver.query(uri, new String[] { OpenableColumns.DISPLAY_NAME }, null, null, null);
            if (cursor != null && cursor.moveToFirst()) {
                int idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (idx >= 0) {
                    String name = cursor.getString(idx);
                    if (name != null && !name.isEmpty()) {
                        return name;
                    }
                }
            }
        } catch (Exception ignored) {
            // Fall back to URI last path segment below
        } finally {
            if (cursor != null) {
                cursor.close();
            }
        }
        String last = uri.getLastPathSegment();
        if (last != null) {
            int slash = last.lastIndexOf('/');
            return slash >= 0 ? last.substring(slash + 1) : last;
        }
        return "";
    }

    private static void syncDir(File dir) throws IOException {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            try (FileChannel ch = FileChannel.open(dir.toPath(), StandardOpenOption.READ)) {
                ch.force(true);
            }
        }
    }

    private static void writeFileDurableAtomic(File dir, File target, byte[] data) throws IOException {
        if (!dir.exists() && !dir.mkdirs()) {
            throw new IOException("Failed to create directory: " + dir.getAbsolutePath());
        }
        File tmp = new File(dir, ".tmp-" + UUID.randomUUID().toString());
        boolean renamed = false;
        try {
            try (FileOutputStream fos = new FileOutputStream(tmp)) {
                fos.write(data);
                fos.flush();
                fos.getChannel().force(true);
            }
            if (!tmp.renameTo(target)) {
                // On some Android filesystems renameTo fails if destination exists; delete only if atomic rename failed?
                // POSIX rename(2) on Linux/Android replaces target atomically.
                throw new IOException("Atomic rename failed: " + tmp.getName() + " -> " + target.getName());
            }
            renamed = true;
        } finally {
            if (!renamed && tmp.exists()) {
                //noinspection ResultOfMethodCallIgnored
                tmp.delete();
            }
        }
    }

    private static byte[] readFileBytes(File file, int maxBytes) throws IOException {
        try (FileInputStream fis = new FileInputStream(file)) {
            return readBoundedStream(fis, maxBytes);
        }
    }

    private static void deleteRecursive(File target) {
        if (target == null || !target.exists()) return;
        if (target.isDirectory()) {
            File[] children = target.listFiles();
            if (children != null) {
                for (File child : children) {
                    deleteRecursive(child);
                }
            }
        }
        //noinspection ResultOfMethodCallIgnored
        target.delete();
    }

    private static int countJsonFilesRecursive(File target) {
        if (target == null || !target.exists()) return 0;
        if (target.isFile()) {
            return target.getName().endsWith(".json") ? 1 : 0;
        }
        int count = 0;
        File[] children = target.listFiles();
        if (children != null) {
            for (File child : children) {
                count += countJsonFilesRecursive(child);
            }
        }
        return count;
    }

    // -----------------------------------------------------------------------
    // 1. openFile (SAF ACTION_OPEN_DOCUMENT)
    // -----------------------------------------------------------------------

    @PluginMethod
    public void openFile(PluginCall call) {
        Set<String> allowedExts = new LinkedHashSet<>();
        JSArray acceptArr = call.getArray("accept");
        if (acceptArr == null || acceptArr.length() == 0) {
            allowedExts.addAll(ALLOWED_OPEN_EXTS);
        } else {
            for (int i = 0; i < acceptArr.length(); i++) {
                String raw = acceptArr.optString(i, "");
                String lower = raw.trim().toLowerCase(Locale.US);
                if (ALLOWED_OPEN_EXTS.contains(lower)) {
                    allowedExts.add(lower);
                }
            }
            if (allowedExts.isEmpty()) {
                call.resolve(errorResult("INVALID_FORMAT", "Unsupported accept extension list"));
                return;
            }
        }

        List<String> mimeTypes = new ArrayList<>();
        if (allowedExts.contains(".docx")) {
            mimeTypes.add(MIME_DOCX);
        }
        if (allowedExts.contains(".hwpx")) {
            mimeTypes.add(MIME_HWPX);
            mimeTypes.add("application/vnd.hancom.hwpx");
        }
        if (allowedExts.contains(".hwp")) {
            mimeTypes.add(MIME_HWP);
            mimeTypes.add("application/vnd.hancom.hwp");
        }
        mimeTypes.add("*/*");

        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("*/*");
        intent.putExtra(Intent.EXTRA_MIME_TYPES, mimeTypes.toArray(new String[0]));

        pendingOpenAccepts.put(call.getCallbackId(), allowedExts);
        try {
            startActivityForResult(call, intent, "handleOpenFileResult");
        } catch (Exception e) {
            pendingOpenAccepts.remove(call.getCallbackId());
            call.resolve(errorResult("IO_ERROR", "Failed to launch file picker: " + e.getMessage()));
        }
    }

    @ActivityCallback
    private void handleOpenFileResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        Set<String> allowedExts = pendingOpenAccepts.remove(call.getCallbackId());
        if (allowedExts == null) {
            allowedExts = ALLOWED_OPEN_EXTS;
        }
        if (
            result == null ||
            result.getResultCode() != Activity.RESULT_OK ||
            result.getData() == null ||
            result.getData().getData() == null
        ) {
            call.resolve(errorResult("CANCELLED", "User cancelled file picker"));
            return;
        }

        final Uri uri = result.getData().getData();
        final Set<String> finalAllowed = allowedExts;
        executor.execute(() -> {
            Context ctx = getContext();
            if (ctx == null) {
                call.resolve(errorResult("IO_ERROR", "Android context unavailable"));
                return;
            }
            ContentResolver resolver = ctx.getContentResolver();
            String fileName = resolveDisplayName(resolver, uri);
            String ext = extractLowercaseExtension(fileName);
            if (!finalAllowed.contains(ext)) {
                call.resolve(errorResult("INVALID_FORMAT", "Selected file extension is not permitted: " + fileName));
                return;
            }

            byte[] bytes;
            try (InputStream is = resolver.openInputStream(uri)) {
                if (is == null) {
                    call.resolve(errorResult("IO_ERROR", "Unable to open selected document stream"));
                    return;
                }
                bytes = readBoundedStream(is, MAX_BYTES);
            } catch (FileTooLargeException e) {
                call.resolve(errorResult("FILE_TOO_LARGE", e.getMessage()));
                return;
            } catch (IOException e) {
                call.resolve(errorResult("IO_ERROR", "Failed reading selected file: " + e.getMessage()));
                return;
            }

            if (bytes.length == 0) {
                call.resolve(errorResult("IO_ERROR", "Selected file is empty"));
                return;
            }

            if (!matchesExtensionPairedMagic(ext, bytes)) {
                call.resolve(errorResult("INVALID_FORMAT", "File magic bytes do not match extension " + ext));
                return;
            }

            JSObject res = new JSObject();
            res.put("ok", true);
            res.put("fileName", fileName);
            res.put("bytesBase64", Base64.encodeToString(bytes, Base64.NO_WRAP));
            res.put("source", "local-file");
            res.put("sourcePath", JSONObject.NULL);
            call.resolve(res);
        });
    }

    // -----------------------------------------------------------------------
    // 2. two_phase saveCopy (prepareTwoPhaseSave / commitTwoPhaseSave / abortTwoPhaseSave)
    // -----------------------------------------------------------------------

    @PluginMethod
    public void prepareTwoPhaseSave(PluginCall call) {
        String fileName = call.getString("fileName");
        if (!isSafeBasename(fileName, ALLOWED_SAVE_EXTS)) {
            call.resolve(errorResult("INVALID_NAME", "Invalid save fileName; expected safe .docx or .hwpx basename"));
            return;
        }

        Long docRevision;
        try {
            docRevision = parseOptionalDocRevision(call.getData(), "docRevision");
        } catch (IllegalArgumentException e) {
            call.resolve(errorResult("INVALID_REVISION", e.getMessage()));
            return;
        }

        String bytesBase64 = call.getString("bytesBase64");
        byte[] bytes = decodeBase64Strict(bytesBase64);
        if (bytes == null || bytes.length == 0) {
            call.resolve(errorResult("IO_ERROR", "Invalid or empty bytesBase64 payload"));
            return;
        }
        if (bytes.length > MAX_BYTES) {
            call.resolve(errorResult("FILE_TOO_LARGE", "Save payload exceeds 25 MiB limit"));
            return;
        }
        if (!startsWith(bytes, ZIP_MAGIC)) {
            call.resolve(errorResult("INVALID_FORMAT", "Save payload must have valid ZIP magic bytes"));
            return;
        }

        String mimeType = inferMimeType(fileName, call.getString("mimeType"));
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType(mimeType);
        intent.putExtra(Intent.EXTRA_TITLE, fileName);

        pendingCreateRequests.put(call.getCallbackId(), new StagedCreateRequest(bytes, docRevision));
        try {
            startActivityForResult(call, intent, "handleCreateDocumentResult");
        } catch (Exception e) {
            pendingCreateRequests.remove(call.getCallbackId());
            call.resolve(errorResult("IO_ERROR", "Failed to launch save dialog: " + e.getMessage()));
        }
    }

    @ActivityCallback
    private void handleCreateDocumentResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        StagedCreateRequest staged = pendingCreateRequests.remove(call.getCallbackId());
        if (staged == null) {
            call.resolve(errorResult("IO_ERROR", "Missing staged save request"));
            return;
        }
        if (
            result == null ||
            result.getResultCode() != Activity.RESULT_OK ||
            result.getData() == null ||
            result.getData().getData() == null
        ) {
            call.resolve(errorResult("CANCELLED", "User cancelled save dialog"));
            return;
        }

        Uri uri = result.getData().getData();
        long now = System.currentTimeMillis();
        String sessionId = randomHex(16);

        synchronized (saveSessionsLock) {
            pruneExpiredSaveSessionsLocked(now);
            while (pendingSaveSessions.size() >= MAX_PENDING_SAVE_SESSIONS) {
                Iterator<String> it = pendingSaveSessions.keySet().iterator();
                if (!it.hasNext()) break;
                it.next();
                it.remove();
            }
            pendingSaveSessions.put(
                sessionId,
                new PendingSaveSession(uri, staged.bytes, staged.docRevision, now)
            );
        }

        JSObject res = new JSObject();
        res.put("ok", true);
        res.put("sessionId", sessionId);
        call.resolve(res);
    }

    private void pruneExpiredSaveSessionsLocked(long nowMs) {
        Iterator<Map.Entry<String, PendingSaveSession>> it = pendingSaveSessions.entrySet().iterator();
        while (it.hasNext()) {
            Map.Entry<String, PendingSaveSession> entry = it.next();
            if (nowMs - entry.getValue().createdAtMs > SAVE_SESSION_TTL_MS) {
                it.remove();
            }
        }
    }

    @PluginMethod
    public void commitTwoPhaseSave(PluginCall call) {
        String sessionId = call.getString("sessionId");
        if (sessionId == null || sessionId.trim().isEmpty()) {
            call.resolve(errorResult("CANCELLED", "Missing save sessionId"));
            return;
        }

        final PendingSaveSession session;
        final long now = System.currentTimeMillis();
        synchronized (saveSessionsLock) {
            session = pendingSaveSessions.remove(sessionId);
        }

        if (session == null || now - session.createdAtMs > SAVE_SESSION_TTL_MS) {
            call.resolve(errorResult("CANCELLED", "Save session missing or expired"));
            return;
        }

        executor.execute(() -> {
            Context ctx = getContext();
            if (ctx == null) {
                call.resolve(errorResult("IO_ERROR", "Android context unavailable"));
                return;
            }
            ContentResolver resolver = ctx.getContentResolver();
            try {
                ParcelFileDescriptor pfd = resolver.openFileDescriptor(session.uri, "wt");
                if (pfd != null) {
                    try (ParcelFileDescriptor managedPfd = pfd;
                         FileOutputStream fos = new FileOutputStream(managedPfd.getFileDescriptor())) {
                        fos.write(session.bytes);
                        fos.flush();
                        fos.getFD().sync();
                    }
                } else {
                    try (OutputStream os = resolver.openOutputStream(session.uri, "wt")) {
                        if (os == null) {
                            call.resolve(errorResult("IO_ERROR", "Unable to open output stream for SAF URI"));
                            return;
                        }
                        os.write(session.bytes);
                        os.flush();
                    }
                }
            } catch (IOException | SecurityException e) {
                call.resolve(errorResult("IO_ERROR", "Failed committing save bytes: " + e.getMessage()));
                return;
            }

            JSObject res = new JSObject();
            res.put("ok", true);
            res.put("confirmed", true);
            res.put("savedPath", session.uri.toString());
            if (session.docRevision != null) {
                res.put("docRevision", session.docRevision.longValue());
            }
            call.resolve(res);
        });
    }

    @PluginMethod
    public void abortTwoPhaseSave(PluginCall call) {
        String sessionId = call.getString("sessionId");
        final PendingSaveSession session;
        synchronized (saveSessionsLock) {
            session = (sessionId != null) ? pendingSaveSessions.remove(sessionId) : null;
        }

        if (session != null) {
            executor.execute(() -> {
                Context ctx = getContext();
                if (ctx != null) {
                    try {
                        DocumentsContract.deleteDocument(ctx.getContentResolver(), session.uri);
                    } catch (Exception ignored) {
                        // Best-effort cleanup of empty 0-byte SAF placeholder
                    }
                }
            });
        }

        JSObject res = new JSObject();
        res.put("ok", true);
        call.resolve(res);
    }

    // -----------------------------------------------------------------------
    // 3. shareFile (FileProvider + honest Android launched-only semantics)
    // -----------------------------------------------------------------------

    @PluginMethod
    public void shareFile(PluginCall call) {
        String fileName = call.getString("fileName");
        if (!isSafeBasename(fileName, ALLOWED_SHARE_EXTS)) {
            call.resolve(errorResult("INVALID_NAME", "Invalid share fileName; expected safe .docx, .hwpx, or .hwp basename"));
            return;
        }

        String bytesBase64 = call.getString("bytesBase64");
        byte[] bytes = decodeBase64Strict(bytesBase64);
        if (bytes == null || bytes.length == 0) {
            call.resolve(errorResult("IO_ERROR", "Invalid or empty bytesBase64 payload"));
            return;
        }
        if (bytes.length > MAX_BYTES) {
            call.resolve(errorResult("FILE_TOO_LARGE", "Share payload exceeds 25 MiB limit"));
            return;
        }

        final String mimeType = inferMimeType(fileName, call.getString("mimeType"));
        final String title = call.getString("title", fileName);

        executor.execute(() -> {
            Context ctx = getContext();
            Activity activity = getActivity();
            if (ctx == null || activity == null) {
                call.resolve(errorResult("IO_ERROR", "Android activity unavailable"));
                return;
            }

            File shareRoot = new File(ctx.getCacheDir(), EXT_SHARE_DIR_NAME);
            sweepExpiredShareDirs(shareRoot, System.currentTimeMillis());

            File shareDir = new File(shareRoot, UUID.randomUUID().toString());
            File outFile = new File(shareDir, fileName);
            try {
                writeFileDurableAtomic(shareDir, outFile, bytes);
            } catch (IOException e) {
                deleteRecursive(shareDir);
                call.resolve(errorResult("IO_ERROR", "Failed staging share file: " + e.getMessage()));
                return;
            }

            final Uri contentUri;
            try {
                contentUri = FileProvider.getUriForFile(
                    ctx,
                    ctx.getPackageName() + ".naia.ext.fileprovider",
                    outFile
                );
            } catch (IllegalArgumentException e) {
                deleteRecursive(shareDir);
                call.resolve(errorResult("IO_ERROR", "FileProvider configuration error: " + e.getMessage()));
                return;
            }

            Intent sendIntent = new Intent(Intent.ACTION_SEND);
            sendIntent.setType(mimeType);
            sendIntent.putExtra(Intent.EXTRA_STREAM, contentUri);
            sendIntent.putExtra(Intent.EXTRA_SUBJECT, fileName);
            sendIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            sendIntent.setClipData(ClipData.newRawUri(fileName, contentUri));

            Intent chooser = Intent.createChooser(sendIntent, title);
            activity.runOnUiThread(() -> {
                try {
                    activity.startActivity(chooser);
                    // Honest Android semantics: chooser launch does NOT confirm delivery.
                    JSObject res = new JSObject();
                    res.put("ok", true);
                    res.put("shared", false);
                    res.put("launched", true);
                    res.put("completionStatus", "launched");
                    call.resolve(res);
                } catch (Exception e) {
                    call.resolve(errorResult("IO_ERROR", "Failed launching share chooser: " + e.getMessage()));
                }
            });
        });
    }

    private static void sweepExpiredShareDirs(File shareRoot, long nowMs) {
        if (!shareRoot.exists() || !shareRoot.isDirectory()) return;
        File[] children = shareRoot.listFiles();
        if (children == null) return;
        for (File child : children) {
            if (nowMs - child.lastModified() > SHARE_TEMP_TTL_MS) {
                deleteRecursive(child);
            }
        }
    }

    // -----------------------------------------------------------------------
    // 4. draftSync (7 cohesive methods under filesDir/ext-drafts/<accountScopeHash>/<appId>/)
    // -----------------------------------------------------------------------

    private File getDraftsRootDir() throws IOException {
        Context ctx = getContext();
        if (ctx == null) {
            throw new IOException("Android context unavailable");
        }
        return new File(ctx.getFilesDir(), EXT_DRAFTS_DIR_NAME);
    }

    private File getAccountDir(String accountScopeHash) throws IOException {
        return new File(getDraftsRootDir(), accountScopeHash);
    }

    private File getAppDraftDir(String accountScopeHash, String appId) throws IOException {
        return new File(getAccountDir(accountScopeHash), appId);
    }

    static DraftEnvelope readEnvelopeFile(File jsonFile) {
        try {
            byte[] raw = readFileBytes(jsonFile, 1024 * 1024);
            JSONObject env = new JSONObject(new String(raw, StandardCharsets.UTF_8));
            JSONObject record = env.optJSONObject("record");
            String blobFile = env.optString("blobFile", "");
            String bytesSha256 = env.optString("bytesSha256", "");
            if (record == null || blobFile.isEmpty() || bytesSha256.isEmpty()) {
                return null;
            }
            if (blobFile.contains("/") || blobFile.contains("\\") || blobFile.contains("..")) {
                return null;
            }
            String docKey = record.optString("docKey", "");
            long savedAtMs = record.optLong("savedAtMs", 0L);
            long lastAccessedAtMs = env.optLong("lastAccessedAtMs", savedAtMs);
            long byteLength = record.optLong("byteLength", 0L);
            if (!isValidDocKey(docKey)) {
                return null;
            }
            return new DraftEnvelope(
                record,
                blobFile,
                bytesSha256,
                savedAtMs,
                lastAccessedAtMs,
                docKey,
                byteLength,
                jsonFile
            );
        } catch (Exception e) {
            return null;
        }
    }

    private static List<DraftEnvelope> loadAndPruneAppEnvelopes(File appDir, long nowMs) {
        List<DraftEnvelope> live = new ArrayList<>();
        if (!appDir.exists() || !appDir.isDirectory()) {
            return live;
        }
        File[] files = appDir.listFiles();
        if (files == null) {
            return live;
        }
        for (File f : files) {
            if (!f.isFile() || !f.getName().endsWith(".json")) continue;
            DraftEnvelope env = readEnvelopeFile(f);
            if (env == null) {
                continue;
            }
            if (nowMs - env.savedAtMs > TTL_MS) {
                //noinspection ResultOfMethodCallIgnored
                f.delete();
                File blob = new File(appDir, env.blobFile);
                if (blob.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    blob.delete();
                }
                continue;
            }
            live.add(env);
        }
        return live;
    }

    /**
     * Sweeps unreferenced {@code .bin} blobs in {@code appDir} ONLY after
     * {@code syncDir(appDir)} succeeds so a crash mid-rename can never lose a
     * referenced blob.
     */
    private static void sweepStaleBlobsAfterDirSync(File appDir, List<DraftEnvelope> liveEnvelopes) {
        if (!appDir.exists() || !appDir.isDirectory()) return;
        try {
            syncDir(appDir);
        } catch (IOException e) {
            return;
        }
        Set<String> referenced = new HashSet<>();
        for (DraftEnvelope env : liveEnvelopes) {
            referenced.add(env.blobFile);
        }
        File[] files = appDir.listFiles();
        if (files == null) return;
        for (File f : files) {
            if (f.isFile() && f.getName().endsWith(".bin") && !referenced.contains(f.getName())) {
                //noinspection ResultOfMethodCallIgnored
                f.delete();
            }
        }
    }

    static void validateRecordMetadata(JSONObject record) throws IllegalArgumentException {
        if (record == null) {
            throw new IllegalArgumentException("INVALID_KEY: Missing record metadata");
        }
        String docKey = record.optString("docKey", "");
        if (!isValidDocKey(docKey)) {
            throw new IllegalArgumentException("INVALID_KEY: Invalid docKey");
        }
        if (record.has("sourcePath") && !record.isNull("sourcePath")) {
            String sourcePath = record.optString("sourcePath", "");
            if (!isValidRawSourcePath(sourcePath)) {
                throw new IllegalArgumentException("INVALID_NAME: Invalid raw sourcePath");
            }
        }
        try {
            parseRequiredSafeInt(record, "docRevision");
        } catch (IllegalArgumentException e) {
            throw new IllegalArgumentException("INVALID_REVISION: " + e.getMessage());
        }
    }

    @PluginMethod
    public void draftProbe(PluginCall call) {
        String accountScopeHash = call.getString("accountScopeHash");
        String appId = call.getString("appId");
        if (!isValidAccountScopeHash(accountScopeHash) || !isValidAppId(appId)) {
            call.reject("Invalid accountScopeHash or appId", "INVALID_KEY");
            return;
        }

        JSObject res = new JSObject();
        res.put("available", true);
        res.put("maxBytesPerSnapshot", MAX_BYTES);
        res.put("maxSnapshots", DEFAULT_MAX_SNAPSHOTS);
        res.put("ttlDays", DEFAULT_TTL_DAYS);
        call.resolve(res);
    }

    static DraftGetResult draftGetInDir(File appDir, String docKey, long nowMs) throws IOException {
        String leaf = sha256HexUtf8Raw(docKey);
        File jsonFile = new File(appDir, leaf + ".json");
        if (!jsonFile.exists()) {
            return null;
        }
        DraftEnvelope env = readEnvelopeFile(jsonFile);
        if (env == null) {
            throw new DraftStoreException("IO_ERROR", "Corrupted draft envelope");
        }
        if (nowMs - env.savedAtMs > TTL_MS) {
            //noinspection ResultOfMethodCallIgnored
            jsonFile.delete();
            //noinspection ResultOfMethodCallIgnored
            new File(appDir, env.blobFile).delete();
            return null;
        }
        File blobFile = new File(appDir, env.blobFile);
        if (!blobFile.exists()) {
            throw new DraftStoreException("IO_ERROR", "Missing draft blob file");
        }
        byte[] bytes = readFileBytes(blobFile, MAX_BYTES);
        String actualSha = sha256Hex(bytes);
        if (!actualSha.equals(env.bytesSha256)) {
            throw new DraftStoreException("IO_ERROR", "Draft blob SHA-256 verification failed");
        }
        // Best-effort atomic update of lastAccessedAtMs for true LRU without mutating record.savedAtMs.
        long updatedLastAccessedAtMs = Math.max(env.lastAccessedAtMs, nowMs);
        if (updatedLastAccessedAtMs != env.lastAccessedAtMs) {
            try {
                JSONObject touchedEnvelope = new JSONObject();
                touchedEnvelope.put("record", env.record);
                touchedEnvelope.put("blobFile", env.blobFile);
                touchedEnvelope.put("bytesSha256", env.bytesSha256);
                touchedEnvelope.put("lastAccessedAtMs", updatedLastAccessedAtMs);
                byte[] touchedBytes = touchedEnvelope.toString().getBytes(StandardCharsets.UTF_8);
                writeFileDurableAtomic(appDir, jsonFile, touchedBytes);
                syncDir(appDir);
            } catch (Exception ignored) {
                // Best-effort: never fail a valid draftGet read if access-time persistence fails.
            }
        }
        return new DraftGetResult(env.record, bytes);
    }

    static List<JSONObject> draftListInDir(File appDir, String keyPrefix, long nowMs) {
        List<DraftEnvelope> live = loadAndPruneAppEnvelopes(appDir, nowMs);
        sweepStaleBlobsAfterDirSync(appDir, live);

        List<DraftEnvelope> matched = new ArrayList<>();
        for (DraftEnvelope env : live) {
            if (keyPrefix == null || env.docKey.startsWith(keyPrefix)) {
                matched.add(env);
            }
        }
        Collections.sort(matched, new Comparator<DraftEnvelope>() {
            @Override
            public int compare(DraftEnvelope a, DraftEnvelope b) {
                int bySaved = Long.compare(b.savedAtMs, a.savedAtMs);
                if (bySaved != 0) return bySaved;
                return a.docKey.compareTo(b.docKey);
            }
        });

        List<JSONObject> records = new ArrayList<>(matched.size());
        for (DraftEnvelope env : matched) {
            records.add(env.record);
        }
        return records;
    }

    static long draftPutInDir(
        File appDir,
        JSONObject recordObj,
        byte[] bytes,
        long nowMs,
        String blobToken
    ) throws IOException, JSONException {
        validateRecordMetadata(recordObj);
        if (bytes == null || bytes.length == 0) {
            throw new DraftStoreException("IO_ERROR", "Draft bytesBase64 must be non-empty");
        }
        if (bytes.length > MAX_BYTES) {
            throw new DraftStoreException("PAYLOAD_TOO_LARGE", "Draft snapshot exceeds 25 MiB limit");
        }
        if (!appDir.exists() && !appDir.mkdirs()) {
            throw new DraftStoreException("IO_ERROR", "Failed creating draft app directory");
        }

        List<DraftEnvelope> live = loadAndPruneAppEnvelopes(appDir, nowMs);

        String docKey = recordObj.getString("docKey");
        long otherBytes = 0L;
        List<DraftEnvelope> otherEntries = new ArrayList<>();
        for (DraftEnvelope env : live) {
            if (!docKey.equals(env.docKey)) {
                otherBytes += Math.max(0L, env.byteLength);
                otherEntries.add(env);
            }
        }

        if (otherBytes + bytes.length > APP_QUOTA_BYTES) {
            throw new DraftStoreException("QUOTA_EXCEEDED", "Draft storage quota exceeded (128 MiB per app)");
        }

        String leaf = sha256HexUtf8Raw(docKey);
        File jsonFile = new File(appDir, leaf + ".json");
        DraftEnvelope prevEnv = jsonFile.exists() ? readEnvelopeFile(jsonFile) : null;
        String previousBlobName = prevEnv != null ? prevEnv.blobFile : null;

        long savedAtMs = recordObj.optLong("savedAtMs", 0L);
        if (savedAtMs <= 0L) {
            savedAtMs = nowMs;
        }
        JSONObject storedRecord = new JSONObject(recordObj.toString());
        storedRecord.put("savedAtMs", savedAtMs);
        storedRecord.put("byteLength", bytes.length);

        long lastAccessedAtMs = Math.max(savedAtMs, nowMs);
        String bytesSha256 = sha256Hex(bytes);
        String newBlobName = leaf + "-" + blobToken + ".bin";
        File newBlobFile = new File(appDir, newBlobName);

        JSONObject envelopeJson = new JSONObject();
        envelopeJson.put("record", storedRecord);
        envelopeJson.put("blobFile", newBlobName);
        envelopeJson.put("bytesSha256", bytesSha256);
        envelopeJson.put("lastAccessedAtMs", lastAccessedAtMs);
        byte[] envelopeBytes = envelopeJson.toString().getBytes(StandardCharsets.UTF_8);

        boolean metadataRenamed = false;
        try {
            writeFileDurableAtomic(appDir, newBlobFile, bytes);
            syncDir(appDir);
            writeFileDurableAtomic(appDir, jsonFile, envelopeBytes);
            metadataRenamed = true;
        } catch (IOException e) {
            if (!metadataRenamed && newBlobFile.exists()) {
                //noinspection ResultOfMethodCallIgnored
                newBlobFile.delete();
            }
            throw new DraftStoreException("IO_ERROR", "Failed writing draft snapshot: " + e.getMessage());
        }

        // Separate post-rename syncDir: if this fails, keep BOTH new & previous blobs.
        try {
            syncDir(appDir);
        } catch (IOException e) {
            throw new DraftStoreException("IO_ERROR", "Post-rename directory sync failed: " + e.getMessage());
        }

        // Only after post-rename syncDir succeeds: delete previous blob & enforce LRU.
        if (previousBlobName != null && !previousBlobName.equals(newBlobName)) {
            File oldBlob = new File(appDir, previousBlobName);
            if (oldBlob.exists()) {
                //noinspection ResultOfMethodCallIgnored
                oldBlob.delete();
            }
        }

        if (otherEntries.size() + 1 > DEFAULT_MAX_SNAPSHOTS) {
            Collections.sort(otherEntries, new Comparator<DraftEnvelope>() {
                @Override
                public int compare(DraftEnvelope a, DraftEnvelope b) {
                    int byAccessed = Long.compare(b.lastAccessedAtMs, a.lastAccessedAtMs);
                    if (byAccessed != 0) return byAccessed;
                    int bySaved = Long.compare(b.savedAtMs, a.savedAtMs);
                    if (bySaved != 0) return bySaved;
                    return a.docKey.compareTo(b.docKey);
                }
            });
            int keepCount = Math.max(0, DEFAULT_MAX_SNAPSHOTS - 1);
            for (int i = keepCount; i < otherEntries.size(); i++) {
                DraftEnvelope victim = otherEntries.get(i);
                //noinspection ResultOfMethodCallIgnored
                victim.jsonFile.delete();
                //noinspection ResultOfMethodCallIgnored
                new File(appDir, victim.blobFile).delete();
            }
        }

        List<DraftEnvelope> refreshed = loadAndPruneAppEnvelopes(appDir, nowMs);
        sweepStaleBlobsAfterDirSync(appDir, refreshed);
        return savedAtMs;
    }

    @PluginMethod
    public void draftGet(PluginCall call) {
        String accountScopeHash = call.getString("accountScopeHash");
        String appId = call.getString("appId");
        String docKey = call.getString("docKey");
        if (!isValidAccountScopeHash(accountScopeHash) || !isValidAppId(appId) || !isValidDocKey(docKey)) {
            call.reject("Invalid draftGet key parameters", "INVALID_KEY");
            return;
        }

        executor.execute(() -> {
            synchronized (draftLock) {
                try {
                    File appDir = getAppDraftDir(accountScopeHash, appId);
                    DraftGetResult result = draftGetInDir(appDir, docKey, System.currentTimeMillis());
                    if (result == null) {
                        JSObject empty = new JSObject();
                        empty.put("record", JSONObject.NULL);
                        call.resolve(empty);
                        return;
                    }
                    JSObject res = new JSObject();
                    res.put("record", result.record);
                    res.put("bytesBase64", Base64.encodeToString(result.bytes, Base64.NO_WRAP));
                    call.resolve(res);
                } catch (DraftStoreException e) {
                    call.reject(e.getMessage(), e.errorCode);
                } catch (IOException e) {
                    call.reject("draftGet failed: " + e.getMessage(), "IO_ERROR");
                }
            }
        });
    }

    @PluginMethod
    public void draftList(PluginCall call) {
        String accountScopeHash = call.getString("accountScopeHash");
        String appId = call.getString("appId");
        String keyPrefix = call.getString("keyPrefix");
        if (!isValidAccountScopeHash(accountScopeHash) || !isValidAppId(appId)) {
            call.reject("Invalid accountScopeHash or appId", "INVALID_KEY");
            return;
        }
        if (keyPrefix != null && !isValidKeyPrefix(keyPrefix)) {
            call.reject("Invalid keyPrefix", "INVALID_KEY");
            return;
        }

        executor.execute(() -> {
            synchronized (draftLock) {
                try {
                    File appDir = getAppDraftDir(accountScopeHash, appId);
                    List<JSONObject> matched = draftListInDir(appDir, keyPrefix, System.currentTimeMillis());
                    JSONArray records = new JSONArray();
                    for (JSONObject rec : matched) {
                        records.put(rec);
                    }
                    JSObject res = new JSObject();
                    res.put("records", records);
                    call.resolve(res);
                } catch (IOException e) {
                    call.reject("draftList failed: " + e.getMessage(), "IO_ERROR");
                }
            }
        });
    }

    @PluginMethod
    public void draftPut(PluginCall call) {
        String accountScopeHash = call.getString("accountScopeHash");
        String appId = call.getString("appId");
        JSObject recordObj = call.getObject("record");
        String bytesBase64 = call.getString("bytesBase64");

        if (!isValidAccountScopeHash(accountScopeHash) || !isValidAppId(appId)) {
            call.reject("Invalid accountScopeHash or appId", "INVALID_KEY");
            return;
        }
        try {
            validateRecordMetadata(recordObj);
        } catch (IllegalArgumentException e) {
            String msg = e.getMessage() != null ? e.getMessage() : "Invalid record metadata";
            String code = msg.startsWith("INVALID_REVISION:") ? "INVALID_REVISION"
                : msg.startsWith("INVALID_NAME:") ? "INVALID_NAME"
                : "INVALID_KEY";
            call.reject(msg, code);
            return;
        }

        byte[] bytes = decodeBase64Strict(bytesBase64);
        if (bytes == null || bytes.length == 0) {
            call.reject("Draft bytesBase64 must be non-empty", "IO_ERROR");
            return;
        }
        if (bytes.length > MAX_BYTES) {
            call.reject("Draft snapshot exceeds 25 MiB limit", "PAYLOAD_TOO_LARGE");
            return;
        }

        executor.execute(() -> {
            synchronized (draftLock) {
                try {
                    File appDir = getAppDraftDir(accountScopeHash, appId);
                    long savedAtMs = draftPutInDir(
                        appDir,
                        recordObj,
                        bytes,
                        System.currentTimeMillis(),
                        randomHex(16)
                    );
                    JSObject res = new JSObject();
                    res.put("savedAtMs", savedAtMs);
                    call.resolve(res);
                } catch (DraftStoreException e) {
                    call.reject(e.getMessage(), e.errorCode);
                } catch (JSONException | IOException e) {
                    call.reject("draftPut failed: " + e.getMessage(), "IO_ERROR");
                }
            }
        });
    }

    @PluginMethod
    public void draftDiscard(PluginCall call) {
        String accountScopeHash = call.getString("accountScopeHash");
        String appId = call.getString("appId");
        String docKey = call.getString("docKey");
        if (!isValidAccountScopeHash(accountScopeHash) || !isValidAppId(appId) || !isValidDocKey(docKey)) {
            call.reject("Invalid draftDiscard parameters", "INVALID_KEY");
            return;
        }

        executor.execute(() -> {
            synchronized (draftLock) {
                try {
                    File appDir = getAppDraftDir(accountScopeHash, appId);
                    String leaf = sha256HexUtf8Raw(docKey);
                    File jsonFile = new File(appDir, leaf + ".json");
                    boolean discarded = false;
                    if (jsonFile.exists()) {
                        DraftEnvelope env = readEnvelopeFile(jsonFile);
                        discarded = jsonFile.delete();
                        if (env != null) {
                            //noinspection ResultOfMethodCallIgnored
                            new File(appDir, env.blobFile).delete();
                        }
                        try {
                            syncDir(appDir);
                        } catch (IOException ignored) {
                            // Best-effort dir sync after discard
                        }
                    }
                    JSObject res = new JSObject();
                    res.put("discarded", discarded);
                    call.resolve(res);
                } catch (IOException e) {
                    call.reject("draftDiscard failed: " + e.getMessage(), "IO_ERROR");
                }
            }
        });
    }

    @PluginMethod
    public void purgeApp(PluginCall call) {
        String accountScopeHash = call.getString("accountScopeHash");
        String appId = call.getString("appId");
        if (!isValidAccountScopeHash(accountScopeHash) || !isValidAppId(appId)) {
            call.reject("Invalid purgeApp parameters", "INVALID_KEY");
            return;
        }

        executor.execute(() -> {
            synchronized (draftLock) {
                try {
                    File appDir = getAppDraftDir(accountScopeHash, appId);
                    int removed = countJsonFilesRecursive(appDir);
                    deleteRecursive(appDir);
                    JSObject res = new JSObject();
                    res.put("removed", removed);
                    call.resolve(res);
                } catch (IOException e) {
                    call.reject("purgeApp failed: " + e.getMessage(), "IO_ERROR");
                }
            }
        });
    }

    @PluginMethod
    public void purgeAccount(PluginCall call) {
        String accountScopeHash = call.getString("accountScopeHash");
        if (!isValidAccountScopeHash(accountScopeHash)) {
            call.reject("Invalid purgeAccount accountScopeHash", "INVALID_KEY");
            return;
        }

        executor.execute(() -> {
            synchronized (draftLock) {
                try {
                    File accountDir = getAccountDir(accountScopeHash);
                    int removed = countJsonFilesRecursive(accountDir);
                    deleteRecursive(accountDir);
                    JSObject res = new JSObject();
                    res.put("removed", removed);
                    call.resolve(res);
                } catch (IOException e) {
                    call.reject("purgeAccount failed: " + e.getMessage(), "IO_ERROR");
                }
            }
        });
    }
}

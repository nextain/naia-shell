package land.naia.capacitor.lan;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Pure-Java Capacitor Android plugin providing a private-LAN-only HTTP bridge
 * so Android WebViews can keep {@code androidScheme = "https"} and
 * {@code allowMixedContent = false} while reaching a user's local Wi-Fi
 * {@code naia-bridge} without requiring the Kotlin Gradle plugin.
 *
 * Security invariants:
 * - Strict loopback ({@code localhost}, {@code ::1}, {@code 127.0.0.0/8}),
 *   RFC1918 ({@code 10/8}, {@code 172.16/12}, {@code 192.168/16}), and
 *   RFC 6762 {@code .local} allowlist checked on raw authority BEFORE URL
 *   canonicalization (rejects octal/hex/decimal integer IPv4 encodings).
 * - Rejects credentials, public hosts, {@code 169.254.x.x}, {@code 0.0.0.0},
 *   CGNAT, and IPv4-mapped IPv6.
 * - {@code conn.setInstanceFollowRedirects(false)} and explicit 3xx rejection.
 * - Content-Length pre-check plus incremental 8 MiB streaming response body cap.
 */
@CapacitorPlugin(name = "NaiaLanBridge")
public class NaiaLanBridgePlugin extends Plugin {
    private static final int MAX_RESPONSE_BYTES = 8 * 1024 * 1024; // 8 MiB
    private static final int DEFAULT_TIMEOUT_MS = 15_000;
    private static final int MIN_TIMEOUT_MS = 1_000;
    private static final int MAX_TIMEOUT_MS = 120_000;

    private static final Pattern STRICT_IPV4_RE = Pattern.compile(
        "^(0|[1-9]\\d{0,2})\\.(0|[1-9]\\d{0,2})\\.(0|[1-9]\\d{0,2})\\.(0|[1-9]\\d{0,2})$"
    );
    private static final Pattern MDNS_LOCAL_RE = Pattern.compile(
        "^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\\.local$"
    );
    private static final Pattern CONTROL_CHARS_RE = Pattern.compile("[\\x00-\\x1f\\x7f]");

    private final ExecutorService executor = Executors.newCachedThreadPool();

    private static boolean containsControlChars(String value) {
        return value != null && CONTROL_CHARS_RE.matcher(value).find();
    }

    private static boolean containsWhitespace(String value) {
        for (int i = 0; i < value.length(); i++) {
            if (Character.isWhitespace(value.charAt(i))) {
                return true;
            }
        }
        return false;
    }

    static boolean isPrivateLanHostname(String hostname) {
        if (hostname == null || hostname.isEmpty() || containsControlChars(hostname) || containsWhitespace(hostname)) {
            return false;
        }
        String lower = hostname.toLowerCase(Locale.US);
        String bare = (lower.startsWith("[") && lower.endsWith("]") && lower.length() >= 2)
            ? lower.substring(1, lower.length() - 1)
            : lower;

        if ("localhost".equals(bare) || "::1".equals(bare)) {
            return true;
        }

        Matcher ipv4Match = STRICT_IPV4_RE.matcher(bare);
        if (ipv4Match.matches()) {
            int a;
            int b;
            int c;
            int d;
            try {
                a = Integer.parseInt(ipv4Match.group(1));
                b = Integer.parseInt(ipv4Match.group(2));
                c = Integer.parseInt(ipv4Match.group(3));
                d = Integer.parseInt(ipv4Match.group(4));
            } catch (NumberFormatException ignored) {
                return false;
            }
            if (a < 0 || a > 255 || b < 0 || b > 255 || c < 0 || c > 255 || d < 0 || d > 255) {
                return false;
            }
            if (a == 127) return true;
            if (a == 10) return true;
            if (a == 172 && b >= 16 && b <= 31) return true;
            if (a == 192 && b == 168) return true;
            return false;
        }

        return bare.length() <= 253 && MDNS_LOCAL_RE.matcher(bare).matches();
    }

    static String extractRawAuthorityHost(String rawUrl) {
        if (rawUrl == null) {
            return null;
        }
        String lower = rawUrl.toLowerCase(Locale.US);
        int prefixLen;
        if (lower.startsWith("http://")) {
            prefixLen = 7;
        } else if (lower.startsWith("https://")) {
            prefixLen = 8;
        } else {
            return null;
        }

        String afterScheme = rawUrl.substring(prefixLen);
        int authorityEnd = afterScheme.length();
        for (int i = 0; i < afterScheme.length(); i++) {
            char ch = afterScheme.charAt(i);
            if (ch == '/' || ch == '?' || ch == '#') {
                authorityEnd = i;
                break;
            }
            if (ch == '\\') {
                return null;
            }
        }

        String authority = afterScheme.substring(0, authorityEnd);
        if (authority.isEmpty() || authority.indexOf('@') >= 0 || containsWhitespace(authority)) {
            return null;
        }

        if (authority.startsWith("[")) {
            int closeIdx = authority.indexOf(']');
            if (closeIdx < 2) {
                return null;
            }
            String rest = authority.substring(closeIdx + 1);
            if (!rest.isEmpty()) {
                if (!rest.startsWith(":")) {
                    return null;
                }
                int port;
                try {
                    port = Integer.parseInt(rest.substring(1));
                } catch (NumberFormatException ignored) {
                    return null;
                }
                if (port < 1 || port > 65535) {
                    return null;
                }
            }
            return authority.substring(0, closeIdx + 1);
        }

        int colonIdx = authority.indexOf(':');
        if (colonIdx >= 0) {
            if (authority.indexOf(':', colonIdx + 1) >= 0) {
                return null;
            }
            int port;
            try {
                port = Integer.parseInt(authority.substring(colonIdx + 1));
            } catch (NumberFormatException ignored) {
                return null;
            }
            if (port < 1 || port > 65535) {
                return null;
            }
            return authority.substring(0, colonIdx);
        }

        return authority;
    }

    static URL validatePrivateLanUrl(String rawUrl) throws Exception {
        if (rawUrl == null || containsControlChars(rawUrl)) {
            throw new IllegalArgumentException("Control characters are forbidden in URL");
        }
        String trimmed = rawUrl.trim();
        if (trimmed.isEmpty()) {
            throw new IllegalArgumentException("URL is empty");
        }
        String rawHost = extractRawAuthorityHost(trimmed);
        if (rawHost == null) {
            throw new IllegalArgumentException("Malformed URL authority or credentials forbidden");
        }
        if (!isPrivateLanHostname(rawHost)) {
            throw new IllegalArgumentException("Blocked non-LAN host: " + rawHost);
        }
        URL parsed = new URL(trimmed);
        String proto = parsed.getProtocol() != null ? parsed.getProtocol().toLowerCase(Locale.US) : "";
        if (!"http".equals(proto) && !"https".equals(proto)) {
            throw new IllegalArgumentException("Unsupported URL scheme: " + proto);
        }
        String userInfo = parsed.getUserInfo();
        if (userInfo != null && !userInfo.isEmpty()) {
            throw new IllegalArgumentException("Credentials in URL are forbidden");
        }
        if (!isPrivateLanHostname(parsed.getHost())) {
            throw new IllegalArgumentException("Blocked non-LAN host: " + parsed.getHost());
        }
        return parsed;
    }

    @PluginMethod
    public void request(PluginCall call) {
        String rawUrl = call.getString("url");
        if (rawUrl == null || rawUrl.trim().isEmpty()) {
            call.reject("Missing url");
            return;
        }

        final URL targetUrl;
        try {
            targetUrl = validatePrivateLanUrl(rawUrl);
        } catch (Exception err) {
            call.reject(err.getMessage() != null ? err.getMessage() : "Invalid private LAN URL");
            return;
        }

        String rawMethod = call.getString("method");
        final String method = (rawMethod != null && !rawMethod.isEmpty() ? rawMethod : "GET").toUpperCase(Locale.US);
        final JSObject headersObj = call.getObject("headers");
        final String body = call.getString("body");
        Integer requestedTimeout = call.getInt("timeoutMs");
        final int timeoutMs = Math.max(
            MIN_TIMEOUT_MS,
            Math.min(MAX_TIMEOUT_MS, requestedTimeout != null ? requestedTimeout : DEFAULT_TIMEOUT_MS)
        );

        executor.execute(() -> {
            HttpURLConnection conn = null;
            try {
                conn = (HttpURLConnection) targetUrl.openConnection();
                conn.setInstanceFollowRedirects(false);
                conn.setRequestMethod(method);
                conn.setConnectTimeout(timeoutMs);
                conn.setReadTimeout(timeoutMs);
                conn.setUseCaches(false);

                if (headersObj != null) {
                    Iterator<String> keys = headersObj.keys();
                    while (keys.hasNext()) {
                        String key = keys.next();
                        String value = headersObj.optString(key, null);
                        if (value != null && !containsControlChars(key) && !containsControlChars(value)) {
                            conn.setRequestProperty(key, value);
                        }
                    }
                }

                if (body != null && !"GET".equals(method) && !"HEAD".equals(method)) {
                    conn.setDoOutput(true);
                    byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
                    try (OutputStream out = conn.getOutputStream()) {
                        out.write(bytes);
                    }
                }

                int status = conn.getResponseCode();
                if (status >= 300 && status <= 399) {
                    call.reject("Redirects are forbidden on private LAN bridge (status " + status + ")");
                    return;
                }

                String contentLengthHeader = conn.getHeaderField("Content-Length");
                if (contentLengthHeader != null) {
                    try {
                        long declaredLength = Long.parseLong(contentLengthHeader.trim());
                        if (declaredLength > MAX_RESPONSE_BYTES) {
                            throw new IOException("Response exceeds 8 MiB private LAN bridge limit");
                        }
                    } catch (NumberFormatException ignored) {
                        // Fall back to streaming byte cap below.
                    }
                }

                InputStream stream = (status >= 200 && status <= 299)
                    ? conn.getInputStream()
                    : conn.getErrorStream();
                String responseBody = "";
                if (stream != null) {
                    ByteArrayOutputStream buffer = new ByteArrayOutputStream();
                    byte[] chunk = new byte[8192];
                    int total = 0;
                    try (InputStream input = stream) {
                        int read;
                        while ((read = input.read(chunk)) != -1) {
                            total += read;
                            if (total > MAX_RESPONSE_BYTES) {
                                throw new IOException("Response exceeds 8 MiB private LAN bridge limit");
                            }
                            buffer.write(chunk, 0, read);
                        }
                    }
                    responseBody = buffer.toString(StandardCharsets.UTF_8.name());
                }

                JSObject responseHeaders = new JSObject();
                Map<String, List<String>> headerFields = conn.getHeaderFields();
                if (headerFields != null) {
                    for (Map.Entry<String, List<String>> entry : headerFields.entrySet()) {
                        String key = entry.getKey();
                        List<String> values = entry.getValue();
                        if (key != null && values != null && !values.isEmpty()) {
                            StringBuilder joined = new StringBuilder();
                            for (int i = 0; i < values.size(); i++) {
                                if (i > 0) {
                                    joined.append(", ");
                                }
                                joined.append(values.get(i));
                            }
                            responseHeaders.put(key.toLowerCase(Locale.US), joined.toString());
                        }
                    }
                }

                JSObject result = new JSObject();
                result.put("status", status);
                result.put("headers", responseHeaders);
                result.put("body", responseBody);
                call.resolve(result);
            } catch (Exception err) {
                call.reject(err.getMessage() != null ? err.getMessage() : "Private LAN request failed");
            } finally {
                if (conn != null) {
                    conn.disconnect();
                }
            }
        });
    }

    @Override
    protected void handleOnDestroy() {
        executor.shutdownNow();
        super.handleOnDestroy();
    }
}

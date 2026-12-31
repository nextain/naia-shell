package land.naia.capacitor.lan

import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.nio.charset.StandardCharsets
import java.util.Locale
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

/**
 * Capacitor Android plugin providing a private-LAN-only HTTP bridge so
 * Android WebViews can keep `androidScheme = "https"` and
 * `allowMixedContent = false` while reaching a user's local Wi-Fi `naia-bridge`.
 *
 * Security invariants:
 * - Strict loopback (`localhost`, `::1`, `127.0.0.0/8`), RFC1918 (`10/8`,
 *   `172.16/12`, `192.168/16`), and RFC 6762 `.local` allowlist checked on
 *   raw authority BEFORE URL canonicalization (rejects octal/hex/integer IPv4).
 * - Rejects credentials, public hosts, `169.254.x.x`, `0.0.0.0`, CGNAT, and
 *   IPv4-mapped IPv6.
 * - `instanceFollowRedirects = false` (never follows redirects to external hosts).
 * - 8 MiB response body cap.
 */
@CapacitorPlugin(name = "NaiaLanBridge")
class NaiaLanBridgePlugin : Plugin() {
    private val executor: ExecutorService = Executors.newCachedThreadPool()

    companion object {
        private const val MAX_RESPONSE_BYTES = 8 * 1024 * 1024 // 8 MiB
        private const val DEFAULT_TIMEOUT_MS = 15_000
        private val STRICT_IPV4_RE =
            Regex("^(0|[1-9]\\d{0,2})\\.(0|[1-9]\\d{0,2})\\.(0|[1-9]\\d{0,2})\\.(0|[1-9]\\d{0,2})$")
        private val MDNS_LOCAL_RE =
            Regex("^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\\.local$")
        private val CONTROL_CHARS_RE = Regex("[\\x00-\\x1f\\x7f]")

        internal fun isPrivateLanHostname(hostname: String): Boolean {
            if (hostname.isEmpty() || CONTROL_CHARS_RE.containsMatchIn(hostname) || hostname.any { it.isWhitespace() }) {
                return false
            }
            val lower = hostname.lowercase(Locale.US)
            val bare = if (lower.startsWith("[") && lower.endsWith("]")) {
                lower.substring(1, lower.length - 1)
            } else {
                lower
            }

            if (bare == "localhost" || bare == "::1") {
                return true
            }

            val ipv4Match = STRICT_IPV4_RE.matchEntire(bare)
            if (ipv4Match != null) {
                val a = ipv4Match.groupValues[1].toIntOrNull() ?: return false
                val b = ipv4Match.groupValues[2].toIntOrNull() ?: return false
                val c = ipv4Match.groupValues[3].toIntOrNull() ?: return false
                val d = ipv4Match.groupValues[4].toIntOrNull() ?: return false
                if (a !in 0..255 || b !in 0..255 || c !in 0..255 || d !in 0..255) {
                    return false
                }
                if (a == 127) return true
                if (a == 10) return true
                if (a == 172 && b in 16..31) return true
                if (a == 192 && b == 168) return true
                return false
            }

            if (bare.length <= 253 && MDNS_LOCAL_RE.matches(bare)) {
                return true
            }

            return false
        }

        internal fun extractRawAuthorityHost(rawUrl: String): String? {
            val lower = rawUrl.lowercase(Locale.US)
            val prefixLen = when {
                lower.startsWith("http://") -> 7
                lower.startsWith("https://") -> 8
                else -> return null
            }
            val afterScheme = rawUrl.substring(prefixLen)
            var authorityEnd = afterScheme.length
            for (i in afterScheme.indices) {
                when (afterScheme[i]) {
                    '/', '?', '#' -> {
                        authorityEnd = i
                        break
                    }
                    '\\' -> return null
                }
            }
            val authority = afterScheme.substring(0, authorityEnd)
            if (authority.isEmpty() || authority.contains('@') || authority.any { it.isWhitespace() }) {
                return null
            }

            if (authority.startsWith("[")) {
                val closeIdx = authority.indexOf(']')
                if (closeIdx < 2) return null
                val rest = authority.substring(closeIdx + 1)
                if (rest.isNotEmpty()) {
                    if (!rest.startsWith(":")) return null
                    val port = rest.substring(1).toIntOrNull() ?: return null
                    if (port !in 1..65535) return null
                }
                return authority.substring(0, closeIdx + 1)
            }

            val colonIdx = authority.indexOf(':')
            if (colonIdx >= 0) {
                if (authority.indexOf(':', colonIdx + 1) >= 0) return null
                val port = authority.substring(colonIdx + 1).toIntOrNull() ?: return null
                if (port !in 1..65535) return null
                return authority.substring(0, colonIdx)
            }

            return authority
        }

        internal fun validatePrivateLanUrl(rawUrl: String): URL {
            if (CONTROL_CHARS_RE.containsMatchIn(rawUrl)) {
                throw IllegalArgumentException("Control characters are forbidden in URL")
            }
            val trimmed = rawUrl.trim()
            if (trimmed.isEmpty()) {
                throw IllegalArgumentException("URL is empty")
            }
            val rawHost = extractRawAuthorityHost(trimmed)
                ?: throw IllegalArgumentException("Malformed URL authority or credentials forbidden")
            if (!isPrivateLanHostname(rawHost)) {
                throw IllegalArgumentException("Blocked non-LAN host: $rawHost")
            }
            val parsed = URL(trimmed)
            val proto = parsed.protocol.lowercase(Locale.US)
            if (proto != "http" && proto != "https") {
                throw IllegalArgumentException("Unsupported URL scheme: $proto")
            }
            if (!parsed.userInfo.isNullOrEmpty()) {
                throw IllegalArgumentException("Credentials in URL are forbidden")
            }
            if (!isPrivateLanHostname(parsed.host)) {
                throw IllegalArgumentException("Blocked non-LAN host: ${parsed.host}")
            }
            return parsed
        }
    }

    @PluginMethod
    fun request(call: PluginCall) {
        val rawUrl = call.getString("url")
        if (rawUrl.isNullOrBlank()) {
            call.reject("Missing url")
            return
        }

        val targetUrl: URL = try {
            validatePrivateLanUrl(rawUrl)
        } catch (err: Exception) {
            call.reject(err.message ?: "Invalid private LAN URL")
            return
        }

        val method = (call.getString("method") ?: "GET").uppercase(Locale.US)
        val headersObj = call.getObject("headers")
        val body = call.getString("body")
        val timeoutMs = (call.getInt("timeoutMs") ?: DEFAULT_TIMEOUT_MS).coerceIn(1_000, 120_000)

        executor.execute {
            var conn: HttpURLConnection? = null
            try {
                conn = (targetUrl.openConnection() as HttpURLConnection).apply {
                    instanceFollowRedirects = false
                    requestMethod = method
                    connectTimeout = timeoutMs
                    readTimeout = timeoutMs
                    useCaches = false
                }

                if (headersObj != null) {
                    val keys = headersObj.keys()
                    while (keys.hasNext()) {
                        val key = keys.next()
                        val value = headersObj.optString(key, null)
                        if (value != null && !CONTROL_CHARS_RE.containsMatchIn(key) && !CONTROL_CHARS_RE.containsMatchIn(value)) {
                            conn.setRequestProperty(key, value)
                        }
                    }
                }

                if (body != null && method != "GET" && method != "HEAD") {
                    conn.doOutput = true
                    val bytes = body.toByteArray(StandardCharsets.UTF_8)
                    conn.outputStream.use { out ->
                        out.write(bytes)
                    }
                }

                val status = conn.responseCode
                if (status in 300..399) {
                    call.reject("Redirects are forbidden on private LAN bridge (status $status)")
                    return@execute
                }

                val contentLengthHeader = conn.getHeaderField("Content-Length")
                if (contentLengthHeader != null) {
                    val declaredLength = contentLengthHeader.trim().toLongOrNull()
                    if (declaredLength != null && declaredLength > MAX_RESPONSE_BYTES) {
                        throw IOException("Response exceeds 8 MiB private LAN bridge limit")
                    }
                }

                val stream = if (status in 200..299) conn.inputStream else conn.errorStream
                val responseBody = if (stream != null) {
                    val buffer = ByteArrayOutputStream()
                    val chunk = ByteArray(8192)
                    var total = 0
                    stream.use { input ->
                        while (true) {
                            val read = input.read(chunk)
                            if (read < 0) break
                            total += read
                            if (total > MAX_RESPONSE_BYTES) {
                                throw IOException("Response exceeds 8 MiB private LAN bridge limit")
                            }
                            buffer.write(chunk, 0, read)
                        }
                    }
                    buffer.toString(StandardCharsets.UTF_8.name())
                } else {
                    ""
                }

                val responseHeaders = JSObject()
                conn.headerFields?.forEach { (k, values) ->
                    if (k != null && values != null && values.isNotEmpty()) {
                        responseHeaders.put(k.lowercase(Locale.US), values.joinToString(", "))
                    }
                }

                val result = JSObject().apply {
                    put("status", status)
                    put("headers", responseHeaders)
                    put("body", responseBody)
                }
                call.resolve(result)
            } catch (err: Exception) {
                call.reject(err.message ?: "Private LAN request failed")
            } finally {
                conn?.disconnect()
            }
        }
    }

    override fun handleOnDestroy() {
        executor.shutdownNow()
        super.handleOnDestroy()
    }
}

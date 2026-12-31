import Foundation
import Capacitor

/// URLSession delegate that strictly denies all HTTP redirects so a private-LAN
/// response cannot redirect into a public host or cloud metadata endpoint.
private final class NoRedirectSessionDelegate: NSObject, URLSessionTaskDelegate {
    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest,
        completionHandler: @escaping (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }
}

/**
 * Capacitor iOS plugin providing a private-LAN-only HTTP bridge for reaching a
 * local Wi-Fi `naia-bridge` without weakening WebView mixed-content security.
 *
 * Security invariants:
 * - Strict loopback (`localhost`, `::1`, `127.0.0.0/8`), RFC1918 (`10/8`,
 *   `172.16/12`, `192.168/16`), and RFC 6762 `.local` allowlist checked on
 *   raw authority BEFORE URL canonicalization.
 * - Redirects denied via custom `URLSessionTaskDelegate`.
 * - 8 MiB response body cap.
 */
@objc(NaiaLanBridgePlugin)
public class NaiaLanBridgePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "NaiaLanBridgePlugin"
    public let jsName = "NaiaLanBridge"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "request", returnType: CAPPluginReturnPromise)
    ]

    private static let maxResponseBytes = 8 * 1024 * 1024 // 8 MiB
    private static let defaultTimeoutSeconds: TimeInterval = 15.0
    private let redirectDelegate = NoRedirectSessionDelegate()

    private static func containsControlChars(_ s: String) -> Bool {
        for scalar in s.unicodeScalars {
            if scalar.value < 0x20 || scalar.value == 0x7F {
                return true
            }
        }
        return false
    }

    private static func isPrivateLanHostname(_ hostname: String) -> Bool {
        if hostname.isEmpty || containsControlChars(hostname) || hostname.rangeOfCharacter(from: .whitespacesAndNewlines) != nil {
            return false
        }
        let lower = hostname.lowercased()
        let bare: String
        if lower.hasPrefix("[") && lower.hasSuffix("]") && lower.count >= 2 {
            bare = String(lower.dropFirst().dropLast())
        } else {
            bare = lower
        }

        if bare == "localhost" || bare == "::1" {
            return true
        }

        let octets = bare.split(separator: ".", omittingEmptySubsequences: false)
        if octets.count == 4 {
            var nums: [Int] = []
            var validIpv4 = true
            for part in octets {
                let s = String(part)
                if s.isEmpty || (s.count > 1 && s.hasPrefix("0")) {
                    validIpv4 = false
                    break
                }
                guard s.allSatisfy({ $0.isASCII && $0.isNumber }), let n = Int(s), n >= 0, n <= 255 else {
                    validIpv4 = false
                    break
                }
                nums.append(n)
            }
            if validIpv4 && nums.count == 4 {
                let a = nums[0]
                let b = nums[1]
                if a == 127 { return true }
                if a == 10 { return true }
                if a == 172 && b >= 16 && b <= 31 { return true }
                if a == 192 && b == 168 { return true }
                return false
            }
        }

        if bare.count <= 253 && bare.hasSuffix(".local") {
            let pattern = "^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\\.local$"
            if bare.range(of: pattern, options: .regularExpression) != nil {
                return true
            }
        }

        return false
    }

    private static func extractRawAuthorityHost(_ rawUrl: String) -> String? {
        let lower = rawUrl.lowercased()
        let prefixLen: Int
        if lower.hasPrefix("http://") {
            prefixLen = 7
        } else if lower.hasPrefix("https://") {
            prefixLen = 8
        } else {
            return nil
        }

        let afterScheme = String(rawUrl.dropFirst(prefixLen))
        var authority = ""
        for ch in afterScheme {
            if ch == "/" || ch == "?" || ch == "#" {
                break
            }
            if ch == "\\" {
                return nil
            }
            authority.append(ch)
        }

        if authority.isEmpty || authority.contains("@") || authority.rangeOfCharacter(from: .whitespacesAndNewlines) != nil {
            return nil
        }

        if authority.hasPrefix("[") {
            guard let closeIdx = authority.firstIndex(of: "]") else { return nil }
            let hostPart = String(authority[...closeIdx])
            let rest = String(authority[authority.index(after: closeIdx)...])
            if !rest.isEmpty {
                guard rest.hasPrefix(":"), let port = Int(rest.dropFirst()), port >= 1, port <= 65535 else {
                    return nil
                }
            }
            return hostPart
        }

        if let colonIdx = authority.firstIndex(of: ":") {
            let hostPart = String(authority[..<colonIdx])
            let portPart = String(authority[authority.index(after: colonIdx)...])
            if portPart.contains(":") { return nil }
            guard let port = Int(portPart), port >= 1, port <= 65535 else { return nil }
            return hostPart
        }

        return authority
    }

    private static func validatePrivateLanUrl(_ rawUrl: String) -> URL? {
        if containsControlChars(rawUrl) { return nil }
        let trimmed = rawUrl.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty { return nil }
        guard let rawHost = extractRawAuthorityHost(trimmed), isPrivateLanHostname(rawHost) else {
            return nil
        }
        guard let url = URL(string: trimmed) else { return nil }
        guard let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https" else {
            return nil
        }
        if url.user != nil || url.password != nil {
            return nil
        }
        guard let host = url.host, isPrivateLanHostname(host) else {
            return nil
        }
        return url
    }

    @objc func request(_ call: CAPPluginCall) {
        guard let rawUrl = call.getString("url"), !rawUrl.isEmpty else {
            call.reject("Missing url")
            return
        }

        guard let targetUrl = Self.validatePrivateLanUrl(rawUrl) else {
            call.reject("Blocked or invalid private LAN URL")
            return
        }

        let method = (call.getString("method") ?? "GET").uppercased()
        let timeoutMs = call.getInt("timeoutMs")
        let timeoutSeconds: TimeInterval
        if let ms = timeoutMs {
            timeoutSeconds = min(max(TimeInterval(ms) / 1000.0, 1.0), 120.0)
        } else {
            timeoutSeconds = Self.defaultTimeoutSeconds
        }

        var req = URLRequest(url: targetUrl, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: timeoutSeconds)
        req.httpMethod = method

        if let headers = call.getObject("headers") {
            for (key, value) in headers {
                if let strValue = value as? String,
                   !Self.containsControlChars(key),
                   !Self.containsControlChars(strValue) {
                    req.setValue(strValue, forHTTPHeaderField: key)
                }
            }
        }

        if let body = call.getString("body"), method != "GET", method != "HEAD" {
            req.httpBody = body.data(using: .utf8)
        }

        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = timeoutSeconds
        config.timeoutIntervalForResource = timeoutSeconds
        let session = URLSession(configuration: config, delegate: redirectDelegate, delegateQueue: nil)

        let task = session.dataTask(with: req) { data, response, error in
            defer { session.finishTasksAndInvalidate() }

            if let error = error {
                call.reject(error.localizedDescription)
                return
            }

            guard let httpResponse = response as? HTTPURLResponse else {
                call.reject("Invalid HTTP response")
                return
            }

            if httpResponse.statusCode >= 300 && httpResponse.statusCode <= 399 {
                call.reject("Redirects are forbidden on private LAN bridge (status \(httpResponse.statusCode))")
                return
            }

            let responseData = data ?? Data()
            if responseData.count > Self.maxResponseBytes {
                call.reject("Response exceeds 8 MiB private LAN bridge limit")
                return
            }

            let bodyText = String(data: responseData, encoding: .utf8) ?? ""
            var responseHeaders: [String: String] = [:]
            for (k, v) in httpResponse.allHeaderFields {
                if let keyStr = k as? String {
                    responseHeaders[keyStr.lowercased()] = "\(v)"
                }
            }

            call.resolve([
                "status": httpResponse.statusCode,
                "headers": responseHeaders,
                "body": bodyText
            ])
        }
        task.resume()
    }
}

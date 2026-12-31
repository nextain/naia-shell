/* Cache only the public app shell and fingerprinted build assets. */
const SW_BUILD_VERSION = "__NAIA_SW_VERSION__";
const CACHE_VERSION = SW_BUILD_VERSION.startsWith("__") ? "dev" : SW_BUILD_VERSION;
const CACHE = `naia-shell-${CACHE_VERSION}`;
const rawSwPath = typeof self.location?.pathname === "string" ? self.location.pathname : "/sw.js";
const baseDir = rawSwPath.endsWith("/sw.js") ? rawSwPath.slice(0, -5) || "/" : "/";
const normalizedBase = baseDir.endsWith("/") ? baseDir : `${baseDir}/`;
const shellUrl = new URL(normalizedBase === "/" ? "/" : `${normalizedBase}index.html`, self.location.origin).href;
const escapedBase = normalizedBase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const assetPath = new RegExp(`^${escapedBase}assets\\/[A-Za-z0-9_.-]+-[A-Za-z0-9_-]{8,}\\.(?:js|mjs|css|woff2?|svg|webp|png|wasm)$`);
const htmlAssetRe = new RegExp(`(?:src|href)=["'](${escapedBase}assets\\/[A-Za-z0-9_.-]+-[A-Za-z0-9_-]{8,}\\.(?:js|mjs|css|woff2?|svg|webp|png|wasm))["']`, "g");
const manifestPaths = new Set([
  `${normalizedBase}manifest.webmanifest`,
  `${normalizedBase}bundle-manifest.json`,
]);

/* Isolated lesson preview (AX dashboard): the page posts the current lesson
 * document, and the preview iframe loads it as a normal same-origin subframe
 * with this dedicated CSP. A blob:/srcdoc frame would inherit the shell
 * WEB_CSP and its inline scripts would stay blocked in the web build.
 * Policy source of truth: src/apps/ax-dashboard/preview-csp.ts PREVIEW_CSP. */
const AX_PREVIEW_CSP =
  "default-src 'none'; script-src 'unsafe-inline' https:; style-src 'unsafe-inline' https:; " +
  "img-src https: data: blob:; media-src https: data: blob:; font-src https: data:; " +
  "connect-src https:; frame-src 'none'; child-src 'none'; " +
  "object-src 'none'; base-uri 'none'; form-action 'none'";
const AX_PREVIEW_ROUTE = "__ax_preview/";
const AX_PREVIEW_TOKEN_RE = /^[A-Za-z0-9_-]{1,80}$/;
const AX_PREVIEW_MAX_DOCS = 20;
const axPreviewDocs = new Map();

const VV_PREVIEW_ROUTE = "__vv_preview/";
const VV_PREVIEW_TIMEOUT_MS = 15000;
let vvPreviewClientId = null;

function vvPreviewPathPrefix() {
  return `${normalizedBase}${VV_PREVIEW_ROUTE}`;
}

async function resolveVvPreviewClient() {
  if (vvPreviewClientId) {
    const direct = await self.clients.get(vvPreviewClientId);
    if (direct) return direct;
  }
  const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: false });
  return windows[0] || null;
}

async function serveVvPreview(req, url) {
  const prefix = vvPreviewPathPrefix();
  const tail = url.pathname.slice(prefix.length);
  const match = /^(\d+)(\/.*)?$/.exec(tail);
  if (!match) {
    return new Response("Invalid Vivari preview port", { status: 400 });
  }
  const port = Number(match[1]);
  const subPath = match[2] || "/";
  const client = await resolveVvPreviewClient();
  if (!client) {
    return new Response("Vivari preview host window is not active", { status: 503 });
  }
  const headers = {};
  req.headers.forEach((value, key) => {
    headers[key] = value;
  });
  let body;
  if (req.method !== "GET" && req.method !== "HEAD") {
    try {
      const buf = await req.arrayBuffer();
      if (buf.byteLength > 0) body = new Uint8Array(buf);
    } catch {
      body = undefined;
    }
  }
  const resp = await new Promise((resolve) => {
    const mc = new MessageChannel();
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve({ status: 504, headers: { "content-type": "text/plain" }, body: "Vivari preview request timed out" });
    }, VV_PREVIEW_TIMEOUT_MS);
    mc.port1.onmessage = (event) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(event.data || { status: 502, headers: {}, body: "Empty Vivari preview response" });
    };
    try {
      client.postMessage(
        {
          type: "VV_HTTP_REQ",
          port,
          method: req.method,
          url: subPath + url.search,
          headers,
          body,
        },
        [mc.port2],
      );
    } catch {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve({ status: 502, headers: { "content-type": "text/plain" }, body: "Failed to forward preview request" });
      }
    }
  });
  const responseHeaders = new Headers(resp.headers || {});
  responseHeaders.set("Cross-Origin-Embedder-Policy", "credentialless");
  responseHeaders.set("Cross-Origin-Resource-Policy", "same-origin");
  if (!responseHeaders.has("cache-control")) {
    responseHeaders.set("cache-control", "no-store");
  }
  return new Response(resp.body ?? "", {
    status: resp.status || 200,
    headers: responseHeaders,
  });
}

function axPreviewPathPrefix() {
  return `${normalizedBase}${AX_PREVIEW_ROUTE}`;
}

function escapeLessonForWrapper(html) {
  return JSON.stringify(html).replace(/</g, "\\u003c");
}

function buildAxPreviewWrapper(html) {
  return (
    "<!doctype html><html><head><meta charset=\"utf-8\"></head>" +
    '<body style="margin:0">' +
    '<iframe id="lesson" sandbox="allow-scripts allow-forms allow-popups" referrerpolicy="origin" style="border:0;width:100%;height:100vh" title="lesson"></iframe>' +
    "<script>(function(){var d=document.getElementById('lesson');d.srcdoc=" +
    escapeLessonForWrapper(html) +
    ";})();</script>" +
    "</body></html>"
  );
}

function serveAxPreview(url) {
  const rawToken = url.pathname.slice(axPreviewPathPrefix().length);
  let token = rawToken;
  try {
    token = decodeURIComponent(rawToken);
  } catch {
    return new Response("not found", { status: 404 });
  }
  if (!AX_PREVIEW_TOKEN_RE.test(token)) {
    return new Response("not found", { status: 404 });
  }
  const html = axPreviewDocs.get(token);
  if (typeof html !== "string") {
    return new Response("not found", { status: 404 });
  }
  return new Response(buildAxPreviewWrapper(html), {
    status: 200,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": AX_PREVIEW_CSP,
      "x-content-type-options": "nosniff",
      "cache-control": "no-store",
      "referrer-policy": "origin",
      "cross-origin-embedder-policy": "credentialless",
      "cross-origin-resource-policy": "same-origin",
    },
  });
}

function cacheable(response, expectedUrl) {
  const policy = response.headers.get("cache-control") || "";
  return response.ok && response.type === "basic" && response.url === expectedUrl &&
    !/\b(?:private|no-store)\b/i.test(policy);
}
function isRetiredWorker() {
  return Boolean(self.serviceWorker && self.serviceWorker.state === "redundant");
}
async function savePublic(url, cache, cacheMode = "default") {
  const response = await fetch(url, {
    credentials: "omit",
    redirect: "error",
    cache: cacheMode,
  });
  if (cache && !isRetiredWorker() && cacheable(response, url)) {
    await cache.put(url, response.clone());
  }
  return response;
}
function isShellNavigation(request, url) {
  if (request.mode !== "navigate") return false;
  if (url.pathname === "/visual-agent" || url.pathname.startsWith("/visual-agent/")) return false;
  if (url.pathname.startsWith("/e2e/") || url.pathname.startsWith("/hosted-apps/")) return false;
  // Mini-app bundles shipped under the shell base (`/app/hosted-apps/...`) are their own pages (R35).
  if (url.pathname.startsWith(`${normalizedBase}hosted-apps/`)) return false;
  if (normalizedBase !== "/") {
    const prefixNoSlash = normalizedBase.slice(0, -1);
    if (url.pathname !== prefixNoSlash && !url.pathname.startsWith(normalizedBase)) return false;
  }
  return url.pathname === "/" || url.pathname === "/index.html" || !/\.[^/]+$/.test(url.pathname) || url.pathname.endsWith("/index.html");
}
// Legacy root-scoped worker (registered at /sw.js before the /app/ base move): never cache or
// intercept anything. Install immediately, unregister on activate and reload controlled windows
// so they load /app/ and register /app/sw.js. No fetch handler => navigations hit the network.
const isLegacyRootWorker = typeof self.location?.pathname === "string" && rawSwPath === "/sw.js";
if (isLegacyRootWorker) {
  self.addEventListener("install", (event) => {
    event.waitUntil(self.skipWaiting());
  });
  self.addEventListener("activate", (event) => {
    event.waitUntil((async () => {
      const windows = await self.clients.matchAll({ type: "window" });
      await self.registration.unregister();
      // Do not await navigate() inside waitUntil(): it would deadlock activation.
      for (const client of windows) {
        if (typeof client.navigate === "function" && client.url) {
          client.navigate(client.url).catch(() => {});
        }
      }
    })());
  });
} else {
self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    const shell = await savePublic(shellUrl, cache, "no-cache");
    const html = await shell.text();
    const urls = [...html.matchAll(htmlAssetRe)]
      .map((match) => new URL(match[1], self.location.origin).href);
    await Promise.all(urls.map((url) => savePublic(url, cache)));
    await self.skipWaiting();
  })());
});
const PRESERVED_CACHES = new Set(["naia-pulip-tts-v2"]);
self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    const staleKeys = keys.filter((key) => key !== CACHE && !PRESERVED_CACHES.has(key));
    const deleted = await Promise.all(staleKeys.map((key) => caches.delete(key)));
    await self.clients.claim();
    if (deleted.some(Boolean)) {
      const windows = await self.clients.matchAll({ type: "window" });
      // Do not await navigate() inside waitUntil(): navigation fetch waits for
      // this worker to transition from "activating" to "activated", which would deadlock.
      for (const client of windows) {
        if (typeof client.navigate === "function" && client.url) {
          client.navigate(client.url).catch(() => {});
        }
      }
    }
  })());
});
self.addEventListener("fetch", (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (url.origin === self.location.origin && url.pathname.startsWith(vvPreviewPathPrefix())) {
    event.respondWith(serveVvPreview(req, url));
    return;
  }
  if (req.method !== "GET" || url.origin !== self.location.origin || req.headers.has("authorization")) return;
  if (url.pathname.startsWith(axPreviewPathPrefix())) {
    event.respondWith(Promise.resolve(serveAxPreview(url)));
    return;
  }
  if (isShellNavigation(req, url)) {
    event.respondWith((async () => {
      const cache = isRetiredWorker() ? null : await caches.open(CACHE);
      try {
        const response = await savePublic(shellUrl, cache, "no-cache");
        if (response.ok) return response;
        return (cache && (await cache.match(shellUrl))) || response;
      } catch {
        return (cache && (await cache.match(shellUrl))) || Response.error();
      }
    })());
    return;
  }
  if (!url.search && manifestPaths.has(url.pathname)) {
    event.respondWith((async () => {
      const cache = isRetiredWorker() ? null : await caches.open(CACHE);
      try {
        const response = await savePublic(url.href, cache, "no-cache");
        if (response.ok) return response;
        return (cache && (await cache.match(url.href))) || response;
      } catch {
        return (cache && (await cache.match(url.href))) || Response.error();
      }
    })());
    return;
  }
  if (url.search || !assetPath.test(url.pathname)) return;
  event.respondWith((async () => {
    const cache = isRetiredWorker() ? null : await caches.open(CACHE);
    const cached = cache ? await cache.match(url.href) : undefined;
    return cached || savePublic(url.href, cache);
  })());
});

// Capture chunks requested before this worker took control on the first visit.
self.addEventListener("message", (event) => {
  if (event.data?.type === "VV_PREVIEW_REGISTER") {
    if (event.source && typeof event.source.id === "string") {
      vvPreviewClientId = event.source.id;
    }
    if (event.ports?.[0]) event.ports[0].postMessage({ ok: true });
    return;
  }
  if (event.data?.type === "AX_PREVIEW_PUT" && typeof event.data.token === "string" && typeof event.data.html === "string") {
    if (axPreviewDocs.size >= AX_PREVIEW_MAX_DOCS) {
      const oldest = axPreviewDocs.keys().next();
      if (!oldest.done) axPreviewDocs.delete(oldest.value);
    }
    axPreviewDocs.set(event.data.token, event.data.html);
    if (event.ports?.[0]) event.ports[0].postMessage({ ok: true });
    return;
  }
  if (event.data?.type === "AX_PREVIEW_DELETE" && typeof event.data.token === "string") {
    axPreviewDocs.delete(event.data.token);
    if (event.ports?.[0]) event.ports[0].postMessage({ ok: true });
    return;
  }
  if (event.data?.type !== "CACHE_PUBLIC_ASSETS" || !Array.isArray(event.data.urls)) return;
  if (isRetiredWorker() || self.registration?.installing || self.registration?.waiting) return;
  const urls = event.data.urls.slice(0, 500).filter((value) => {
    try {
      const url = new URL(value);
      return url.origin === self.location.origin && !url.search && assetPath.test(url.pathname);
    } catch { return false; }
  });
  event.waitUntil((async () => {
    if (isRetiredWorker() || self.registration?.installing || self.registration?.waiting) return;
    const cache = await caches.open(CACHE);
    await Promise.all(urls.map(async (url) => {
      if (isRetiredWorker()) return;
      if (!(await cache.match(url))) await savePublic(url, cache);
    }));
  })());
});
}

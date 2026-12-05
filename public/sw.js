const CACHE = "charcoalnotes-shell-v19";
const SHELL = "/loading.html";
const LOGO = "/Logo/Logo.png";
const PASSTHROUGH = new Set(["/robots.txt", "/sitemap.xml", "/llms.txt"]);

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll([SHELL, LOGO]))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

function fromThisApp(response) {
  return (response.headers.get("x-charcoalnotes") || "") === "app";
}

async function loadingResponse() {
  const cached = await caches.match(SHELL);
  if (!cached) {
    return new Response("Starting Charcoalnotes…", {
      status: 503,
      headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
    });
  }
  const headers = new Headers(cached.headers);
  headers.set("Cache-Control", "no-store");
  return new Response(cached.body, {
    status: 200,
    headers,
  });
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (url.pathname === LOGO) {
    event.respondWith(logo(request));
    return;
  }

  // Keep crawler and SEO files on the real network response.
  if (PASSTHROUGH.has(url.pathname)) return;

  if (request.mode !== "navigate" || url.pathname === SHELL) return;

  const userAgent = request.headers.get("user-agent") || "";
  if (/bot|crawler|spider|slurp|facebookexternalhit|google-inspectiontool|inspectiontool/i.test(userAgent)) return;

  event.respondWith(navigation(request));
});

async function navigation(request) {
  try {
    const response = await fetch(request.url, {
      headers: request.headers,
      credentials: "same-origin",
      redirect: "follow",
      cache: "no-store",
    });
    if (fromThisApp(response)) {
      if (response.redirected) return Response.redirect(response.url, 302);
      return response;
    }
    return loadingResponse();
  } catch {
    return loadingResponse();
  }
}

async function logo(request) {
  const cache = await caches.open(CACHE);
  const cached = await cache.match(LOGO);
  const network = fetch(request)
    .then((response) => {
      if (response.ok && fromThisApp(response)) {
        cache.put(LOGO, response.clone());
        return response;
      }
      return null;
    })
    .catch(() => null);

  if (!cached) {
    const response = await network;
    if (response) return response;
    return fetch(request);
  }

  const quick = await Promise.race([
    network,
    new Promise((resolve) => setTimeout(() => resolve(null), 400)),
  ]);
  return quick || cached;
}

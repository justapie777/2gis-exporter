const TARGETS = [
  { kind: "vt", pattern: /\/vt(?:[/?#]|$)/ },
  { kind: "ald", pattern: /\/v2\/ald(?:[/?#]|$)/ },
  { kind: "metatile", pattern: /\/metafiles\/[^/]+\/metatile\.json(?:[?#]|$)/ },
];

function matchTarget(url) {
  return TARGETS.find((target) => target.pattern.test(url));
}

function toBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode.apply(null, chunk);
  }
  return btoa(binary);
}

async function broadcast(payload) {
  const clientsList = await clients.matchAll({ includeUncontrolled: true, type: "window" });
  clientsList.forEach((client) => {
    client.postMessage({ type: "mapgl-capture", payload });
  });
}

self.addEventListener("install", (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("fetch", (event) => {
  const target = matchTarget(event.request.url);
  if (!target) return;

  event.respondWith(
    fetch(event.request).then((response) => {
      response
        .clone()
        .arrayBuffer()
        .then((buffer) =>
          broadcast({
            kind: target.kind,
            url: event.request.url,
            method: event.request.method,
            status: response.status,
            contentType: response.headers.get("content-type") || "",
            responseType: "arraybuffer",
            byteLength: buffer.byteLength,
            bodyBase64: toBase64(buffer),
            capturedAt: new Date().toISOString(),
            source: "service-worker",
          }),
        )
        .catch((error) =>
          broadcast({
            kind: target.kind,
            url: event.request.url,
            method: event.request.method,
            status: response.status,
            contentType: response.headers.get("content-type") || "",
            responseType: "unreadable",
            byteLength: 0,
            bodyBase64: "",
            capturedAt: new Date().toISOString(),
            source: "service-worker",
            error: String(error && error.message ? error.message : error),
          }),
        );
      return response;
    }),
  );
});

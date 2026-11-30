const DEFAULT_MAX_BYTES = 25 * 1024 * 1024;
function fail(code) { throw new Error(code); }

function validateDownloadUrl(fileHref, allowedDownloadHosts) {
  if (!Array.isArray(allowedDownloadHosts) || !allowedDownloadHosts.length ||
      allowedDownloadHosts.some(host => typeof host !== "string" || host !== host.toLowerCase() ||
        !/^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/.test(host))) {
    fail("ARCHIVE_DOWNLOAD_HOST_ALLOWLIST_REQUIRED");
  }
  let url;
  try { url = new URL(fileHref); } catch { fail("ARCHIVE_DOWNLOAD_URL_INVALID"); }
  if (url.protocol !== "https:" || url.username || url.password || url.port && url.port !== "443" ||
      url.hash || !allowedDownloadHosts.includes(url.hostname.toLowerCase()) ||
      /^\\[|^\\d{1,3}(?:\\.\\d{1,3}){3}$/.test(url.hostname)) {
    fail("ARCHIVE_DOWNLOAD_HOST_NOT_ALLOWED");
  }
  return url;
}

async function readBoundedBody(body, maxBytes) {
  if (!body || typeof body.getReader !== "function") fail("ARCHIVE_DOWNLOAD_BODY_MISSING");
  const reader = body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!(value instanceof Uint8Array)) fail("ARCHIVE_DOWNLOAD_CHUNK_INVALID");
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel("archive size limit exceeded");
        fail("ARCHIVE_DOWNLOAD_SIZE_LIMIT_EXCEEDED");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock?.();
  }
  if (!total) fail("ARCHIVE_DOWNLOAD_EMPTY");
  const output = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { output.set(chunk, offset); offset += chunk.byteLength; }
  return output;
}

/** Fetches only a pre-allowlisted HTTPS archive host; redirects are never followed. */
export async function downloadOkxDemoAccountBillsArchive({
  mode, fileHref, allowedDownloadHosts, fetchImpl = globalThis.fetch,
  timeoutMs = 15000, maxBytes = DEFAULT_MAX_BYTES
} = {}) {
  if (mode !== "demo") fail("DEMO_MODE_REQUIRED");
  const url = validateDownloadUrl(fileHref, allowedDownloadHosts);
  if (typeof fetchImpl !== "function" || !Number.isSafeInteger(timeoutMs) ||
      timeoutMs < 1000 || timeoutMs > 60000 || !Number.isSafeInteger(maxBytes) ||
      maxBytes < 1 || maxBytes > DEFAULT_MAX_BYTES) fail("ARCHIVE_DOWNLOAD_CONFIGURATION_INVALID");
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url.toString(), {
      method: "GET", redirect: "manual", signal: controller.signal,
      headers: { accept: "text/csv, application/octet-stream" }
    });
    if (!response || response.status !== 200 || response.redirected === true ||
        response.url && new URL(response.url).host !== url.host) {
      fail("ARCHIVE_DOWNLOAD_RESPONSE_INVALID");
    }
    const contentType = response.headers?.get?.("content-type") ?? "";
    if (!/^(text\\/csv|application\\/octet-stream)(?:\\s*;|$)/i.test(contentType)) {
      fail("ARCHIVE_CONTENT_TYPE_INVALID");
    }
    const contentLength = response.headers?.get?.("content-length");
    if (contentLength !== null && contentLength !== undefined &&
        (!/^\\d+$/.test(contentLength) || Number(contentLength) > maxBytes)) {
      fail("ARCHIVE_DOWNLOAD_SIZE_LIMIT_EXCEEDED");
    }
    const fileBytes = await readBoundedBody(response.body, maxBytes);
    return Object.freeze({ mode: "demo", readOnly: true, fileBytes, contentType,
      byteLength: fileBytes.byteLength, finalHost: url.hostname });
  } catch (error) {
    if (controller.signal.aborted) fail("ARCHIVE_DOWNLOAD_TIMEOUT");
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

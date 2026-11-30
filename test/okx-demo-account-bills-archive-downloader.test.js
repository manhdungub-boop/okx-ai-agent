import test from "node:test";
import assert from "node:assert/strict";
import { downloadOkxDemoAccountBillsArchive } from "../src/okx-demo-account-bills-archive-downloader.js";

const url = "https://archive.okx.com/file.csv?token=temporary";
const hosts = ["archive.okx.com"];
function response({ status = 200, body = "billId,ts,type,subType,balChg\\n900,1720000000000,2,1,-0.1",
  contentType = "text/csv", redirected = false, responseUrl = url } = {}) {
  const bytes = new TextEncoder().encode(body);
  return { status, redirected, url: responseUrl,
    headers: new Headers({ "content-type": contentType, "content-length": String(bytes.byteLength) }),
    body: new ReadableStream({ start(controller) { controller.enqueue(bytes); controller.close(); } }) };
}

test("downloads only from allowlisted HTTPS host without redirects", async () => {
  const result = await downloadOkxDemoAccountBillsArchive({ mode: "demo", fileHref: url,
    allowedDownloadHosts: hosts, fetchImpl: async (_url, options) => {
      assert.equal(options.redirect, "manual");
      assert.equal(options.method, "GET");
      return response();
    }});
  assert.equal(result.finalHost, "archive.okx.com");
  assert.equal(result.byteLength > 0, true);
});

test("rejects Live, arbitrary host, insecure URL, credentials, and redirect", async () => {
  await assert.rejects(() => downloadOkxDemoAccountBillsArchive({ mode: "live", fileHref: url, allowedDownloadHosts: hosts }), /DEMO_MODE_REQUIRED/);
  await assert.rejects(() => downloadOkxDemoAccountBillsArchive({ mode: "demo", fileHref: "https://evil.example/file", allowedDownloadHosts: hosts }), /ARCHIVE_DOWNLOAD_HOST_NOT_ALLOWED/);
  await assert.rejects(() => downloadOkxDemoAccountBillsArchive({ mode: "demo", fileHref: "http://archive.okx.com/file", allowedDownloadHosts: hosts }), /ARCHIVE_DOWNLOAD_HOST_NOT_ALLOWED/);
  await assert.rejects(() => downloadOkxDemoAccountBillsArchive({ mode: "demo", fileHref: "https://user:pass@archive.okx.com/file", allowedDownloadHosts: hosts }), /ARCHIVE_DOWNLOAD_HOST_NOT_ALLOWED/);
  await assert.rejects(() => downloadOkxDemoAccountBillsArchive({ mode: "demo", fileHref: url, allowedDownloadHosts: hosts,
    fetchImpl: async () => response({ status: 302 }) }), /ARCHIVE_DOWNLOAD_RESPONSE_INVALID/);
});

test("enforces content type, declared size, and streamed byte limit", async () => {
  await assert.rejects(() => downloadOkxDemoAccountBillsArchive({ mode: "demo", fileHref: url, allowedDownloadHosts: hosts,
    fetchImpl: async () => response({ contentType: "text/html" }) }), /ARCHIVE_CONTENT_TYPE_INVALID/);
  await assert.rejects(() => downloadOkxDemoAccountBillsArchive({ mode: "demo", fileHref: url, allowedDownloadHosts: hosts,
    maxBytes: 10, fetchImpl: async () => response() }), /ARCHIVE_DOWNLOAD_SIZE_LIMIT_EXCEEDED/);
  await assert.rejects(() => downloadOkxDemoAccountBillsArchive({ mode: "demo", fileHref: url, allowedDownloadHosts: hosts,
    fetchImpl: async () => response({ body: "" }) }), /ARCHIVE_DOWNLOAD_EMPTY/);
});

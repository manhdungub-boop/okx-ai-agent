import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { SqliteApprovalLedger } from "../src/sqlite-approval-ledger.js";

const fingerprint = "c".repeat(64);
const moduleUrl = pathToFileURL(fileURLToPath(new URL("../src/sqlite-approval-ledger.js", import.meta.url))).href;
const makeDb = () => {
  const directory = mkdtempSync(join(tmpdir(), "okx-sqlite-process-"));
  return { directory, filename: join(directory, "approval.sqlite") };
};

function startWorker(filename, ticketId, reviewer) {
  const script = `
    import { DatabaseSync } from "node:sqlite";
    import { randomUUID } from "node:crypto";
    import { createInterface } from "node:readline";
    const db = new DatabaseSync(process.argv[1]);
    db.exec("PRAGMA busy_timeout = 5000");
    process.stdout.write("READY\\n");
    const input = createInterface({ input: process.stdin });
    for await (const line of input) {
      if (line !== "GO") continue;
      db.exec("BEGIN IMMEDIATE");
      try {
        const ticket = db.prepare("SELECT * FROM approval_tickets WHERE ticket_id = ?").get(process.argv[2]);
        let result;
        if (!ticket) {
          result = { approved: false, reason: "TICKET_NOT_FOUND" };
        } else if (ticket.consumed_at !== null) {
          result = { approved: false, reason: "TICKET_ALREADY_USED" };
          db.prepare("INSERT INTO approval_audit (event_id, ticket_id, event_type, occurred_at, actor, payload_fingerprint, details_json) VALUES (?, ?, 'replay', ?, ?, ?, ?)")
            .run(randomUUID(), process.argv[2], 200, process.argv[4], process.argv[3], JSON.stringify({ reason: result.reason }));
        } else if (ticket.payload_fingerprint !== process.argv[3] || ticket.expires_at <= 200) {
          result = { approved: false, reason: "TICKET_INVALID" };
        } else {
          const changed = db.prepare("UPDATE approval_tickets SET consumed_at = ?, approved_by = ?, approval_idempotency_key = ? WHERE ticket_id = ? AND consumed_at IS NULL AND expires_at > ? AND payload_fingerprint = ?")
            .run(200, process.argv[4], process.argv[5], process.argv[2], 200, process.argv[3]);
          result = Number(changed.changes) === 1
            ? { approved: true, approvedBy: process.argv[4] }
            : { approved: false, reason: "TICKET_ALREADY_USED" };
          if (result.approved) {
            db.prepare("INSERT INTO approval_audit (event_id, ticket_id, event_type, occurred_at, actor, payload_fingerprint, idempotency_key, details_json) VALUES (?, ?, 'approved', ?, ?, ?, ?, '{}')")
              .run(randomUUID(), process.argv[2], 200, process.argv[4], process.argv[3], process.argv[5]);
          }
        }
        db.exec("COMMIT");
        process.stdout.write(JSON.stringify(result) + "\\n");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      } finally {
        db.close();
      }
      break;
    }
  `;
  const child = spawn(process.execPath, ["--input-type=module", "-e", script,
    filename, ticketId, fingerprint, reviewer, "idem-" + reviewer], { stdio: ["pipe", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", chunk => { stdout += chunk; });
  child.stderr.on("data", chunk => { stderr += chunk; });
  return { child, get stdout() { return stdout; }, get stderr() { return stderr; } };
}

function waitForReady(worker) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const poll = () => {
      if (worker.stdout.split("\\n").includes("READY")) return resolve();
      if (worker.child.exitCode !== null) return reject(new Error("worker exited before READY: " + worker.stderr));
      if (Date.now() - started > 10000) return reject(new Error("worker READY timeout: " + worker.stderr));
      setTimeout(poll, 10);
    };
    poll();
  });
}

function finish(worker) {
  return new Promise((resolve, reject) => {
    worker.child.once("error", reject);
    worker.child.once("close", (code, signal) => {
      if (code !== 0) return reject(new Error("worker failed (" + code + ", " + signal + "): " + worker.stderr));
      const lines = worker.stdout.trim().split("\\n");
      const resultLine = lines.at(-1);
      try { resolve(JSON.parse(resultLine)); }
      catch { reject(new Error("worker returned invalid result: " + worker.stdout + worker.stderr)); }
    });
  });
}

test("two independent OS processes cannot consume the same approval ticket", async () => {
  const temp = makeDb();
  const setup = new SqliteApprovalLedger({ filename: temp.filename });
  setup.createTicket({ ticketId: "process-race-ticket", fingerprint, createdAt: 100, expiresAt: 1000 });
  setup.close();

  const first = startWorker(temp.filename, "process-race-ticket", "reviewer-a");
  const second = startWorker(temp.filename, "process-race-ticket", "reviewer-b");
  try {
    // Open each connection in sequence to avoid racing SQLite's initial WAL/schema setup.
    // Both independent processes are idle and ready before the approval barrier is released.
    await waitForReady(first);
    await waitForReady(second);
    const firstResult = finish(first);
    const secondResult = finish(second);
    first.child.stdin.end("GO\\n");
    second.child.stdin.end("GO\\n");
    const results = await Promise.all([firstResult, secondResult]);
    assert.equal(results.filter(result => result.approved).length, 1);
    assert.equal(results.filter(result => !result.approved).length, 1);
    assert.ok(["TICKET_ALREADY_USED", "ATOMIC_CONSUME_FAILED"].includes(results.find(result => !result.approved).reason));

    const verify = new SqliteApprovalLedger({ filename: temp.filename });
    const events = verify.getAuditEvents("process-race-ticket");
    assert.equal(events.filter(event => event.event_type === "approved").length, 1);
    verify.close();
  } finally {
    for (const worker of [first, second]) {
      if (worker.child.exitCode === null) worker.child.kill("SIGKILL");
    }
    rmSync(temp.directory, { recursive: true, force: true });
  }
});

test("SQLite rolls back an uncommitted approval transaction after abrupt process exit", () => {
  const temp = makeDb();
  const setup = new SqliteApprovalLedger({ filename: temp.filename });
  setup.close();
  const script = `
    import { DatabaseSync } from "node:sqlite";
    const db = new DatabaseSync(process.argv[1]);
    db.exec("BEGIN IMMEDIATE");
    db.prepare("INSERT INTO approval_tickets (ticket_id, payload_fingerprint, created_at, expires_at) VALUES (?, ?, ?, ?)")
      .run("crash-uncommitted-ticket", ${JSON.stringify(fingerprint)}, 100, 1000);
    db.prepare("INSERT INTO approval_audit (event_id, ticket_id, event_type, occurred_at, payload_fingerprint, details_json) VALUES (?, ?, 'created', ?, ?, '{}')")
      .run("crash-event", "crash-uncommitted-ticket", 100, ${JSON.stringify(fingerprint)});
    process.exit(17);
  `;
  const child = spawn(process.execPath, ["--input-type=module", "-e", script, temp.filename], { encoding: "utf8" });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", chunk => { stderr += chunk; });
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) => {
      try {
        assert.equal(code, 17, stderr);
        const recovered = new SqliteApprovalLedger({ filename: temp.filename });
        assert.deepEqual(recovered.getAuditEvents("crash-uncommitted-ticket"), []);
        const result = recovered.consumeTicket({
          ticketId: "crash-uncommitted-ticket", fingerprint,
          confirmationPhrase: "APPROVE crash-uncommitted-ticket",
          approvedBy: "reviewer-after-restart", now: 200, idempotencyKey: "after-crash-1"
        });
        assert.equal(result.reason, "TICKET_NOT_FOUND");
        recovered.close();
        rmSync(temp.directory, { recursive: true, force: true });
        resolve();
      } catch (error) {
        rmSync(temp.directory, { recursive: true, force: true });
        reject(error);
      }
    });
  });
});

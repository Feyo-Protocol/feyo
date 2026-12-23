import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import { createServer } from "node:http";

/**
 * End-to-end Docker stack test for verify-server + webhook-watcher + example-receiver.
 * Runs against a local fake Horizon server (never live Testnet or Mainnet).
 *
 * Verifies:
 * 1. Both images build and neither runs as root.
 * 2. Initial pass skips pre-existing payments and marks watcher /health 200.
 * 3. A new payment reaches example-receiver and verifies 200 via verify-server.
 * 4. Restarting webhook-watcher preserves its volume position and loses/repeats no payment.
 * 5. Stopping fake Horizon causes watcher /health to fail with HTTP 503.
 */

const ACCOUNT = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const SENDER = "GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ";
const HASH_101 = "11".repeat(32);
const HASH_102 = "22".repeat(32);
const TEST_SECRET = crypto.randomBytes(24).toString("hex");

const runId = `feyo-e2e-${Date.now()}`;
const networkName = `${runId}-net`;
const volumeName = `${runId}-state`;
const verifyImg = `feyo-verify-server:${runId}`;
const watcherImg = `feyo-webhook-watcher:${runId}`;
const verifyName = `${runId}-verify`;
const receiverName = `${runId}-receiver`;
const watcherName = `${runId}-watcher`;

function docker(...args) {
  return execFileSync("docker", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function dockerBestEffort(...args) {
  try {
    docker(...args);
  } catch {
    // Ignore cleanup errors.
  }
}

async function waitFor(label, fn, timeoutMs = 20_000, intervalMs = 250) {
  const deadline = Date.now() + timeoutMs;
  let lastErr;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (err) {
      lastErr = err;
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error(`Timed out waiting for ${label}${lastErr ? `: ${lastErr.message}` : ""}`);
}

function makePaymentRecord(id, hash, amount) {
  return {
    id,
    paging_token: id,
    transaction_hash: hash,
    transaction_successful: true,
    source_account: SENDER,
    type: "payment",
    from: SENDER,
    to: ACCOUNT,
    amount,
    asset_type: "native",
    created_at: "2026-12-20T09:00:00Z",
  };
}

async function main() {
  const payments = [makePaymentRecord("100", "00".repeat(32), "1.0000000")];
  const txMap = new Map();
  let horizonFail = false;

  const fakeHorizon = createServer((req, res) => {
    if (horizonFail) {
      res.writeHead(503, { "Content-Type": "application/json" }).end(JSON.stringify({ status: 503 }));
      return;
    }
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname === `/accounts/${ACCOUNT}/payments`) {
      const records = [...payments].sort((a, b) => Number(b.id) - Number(a.id));
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ _embedded: { records } }));
      return;
    }
    const txMatch = /^\/transactions\/([0-9a-f]{64})$/.exec(url.pathname);
    if (txMatch && txMap.has(txMatch[1])) {
      const entry = txMap.get(txMatch[1]);
      res.writeHead(200, { "Content-Type": "application/json" }).end(
        JSON.stringify({
          hash: entry.hash,
          ledger: 500001,
          successful: true,
          created_at: "2026-12-20T09:00:00Z",
          source_account: SENDER,
          operation_count: 1,
        }),
      );
      return;
    }
    const opsMatch = /^\/transactions\/([0-9a-f]{64})\/operations$/.exec(url.pathname);
    if (opsMatch && txMap.has(opsMatch[1])) {
      const entry = txMap.get(opsMatch[1]);
      res.writeHead(200, { "Content-Type": "application/json" }).end(
        JSON.stringify({ _embedded: { records: [entry.record] } }),
      );
      return;
    }
    res.writeHead(404, { "Content-Type": "application/json" }).end(JSON.stringify({ status: 404 }));
  });

  await new Promise((resolve) => fakeHorizon.listen(0, "0.0.0.0", resolve));
  const horizonPort = fakeHorizon.address().port;
  const containerHorizonUrl = `http://host.docker.internal:${horizonPort}`;

  try {
    console.log("Building verify-server and webhook-watcher images...");
    docker("build", "-f", "packages/verify-server/Dockerfile", "-t", verifyImg, ".");
    docker("build", "-f", "packages/webhook-watcher/Dockerfile", "-t", watcherImg, ".");

    // Verify neither image runs as root.
    for (const image of [verifyImg, watcherImg]) {
      const configuredUser = docker("inspect", "--format", "{{.Config.User}}", image);
      assert.ok(configuredUser && configuredUser !== "0" && configuredUser !== "root", `${image} must set non-root USER`);
      const runtimeUid = docker("run", "--rm", "--entrypoint", "id", image, "-u");
      assert.notEqual(runtimeUid, "0", `${image} must not run as uid 0`);
      console.log(`Verified non-root user on ${image}: USER=${configuredUser}, uid=${runtimeUid}`);
    }

    docker("network", "create", networkName);
    docker("volume", "create", volumeName);

    const hostGateway = ["--add-host=host.docker.internal:host-gateway"];

    // 1. Start verify-server
    docker(
      "run", "-d", "--name", verifyName, "--network", networkName, ...hostGateway,
      "-p", "127.0.0.1::8787",
      "-e", "FEYO_TEST_MODE=1",
      "-e", `FEYO_TEST_HORIZON_URL=${containerHorizonUrl}`,
      verifyImg,
    );
    const verifyHostPort = docker("port", verifyName, "8787/tcp").split(":").pop();

    // 2. Start example-receiver
    docker(
      "run", "-d", "--name", receiverName, "--network", networkName,
      "-p", "127.0.0.1::8789",
      "-e", "FEYO_TEST_MODE=1",
      "-e", `FEYO_WEBHOOK_SECRET=${TEST_SECRET}`,
      watcherImg,
      "node", "dist/packages/webhook-watcher/receiver-main.js",
    );
    const receiverHostPort = docker("port", receiverName, "8789/tcp").split(":").pop();

    await waitFor("verify-server /v1/health", async () => (await fetch(`http://127.0.0.1:${verifyHostPort}/v1/health`)).ok);
    await waitFor("example-receiver /health", async () => (await fetch(`http://127.0.0.1:${receiverHostPort}/health`)).ok);

    // 3. Start webhook-watcher with persistent volume
    const startWatcher = () => {
      docker(
        "run", "-d", "--name", watcherName, "--network", networkName, ...hostGateway,
        "-v", `${volumeName}:/data`,
        "-p", "127.0.0.1::8788",
        "-e", "FEYO_TEST_MODE=1",
        "-e", `FEYO_TEST_HORIZON_URL=${containerHorizonUrl}`,
        "-e", `FEYO_ACCOUNT=${ACCOUNT}`,
        "-e", `FEYO_WEBHOOK_URL=http://${receiverName}:8789/hooks/feyo`,
        "-e", `FEYO_WEBHOOK_ALLOW_HTTP_HOST=${receiverName}`,
        "-e", `FEYO_WEBHOOK_SECRET=${TEST_SECRET}`,
        "-e", "FEYO_STATE_FILE=/data/feyo-watcher-state.json",
        "-e", "FEYO_POLL_INTERVAL_MS=500",
        "-e", "FEYO_HEALTH_MAX_STALE_MS=3000",
        watcherImg,
      );
      return docker("port", watcherName, "8788/tcp").split(":").pop();
    };

    let watcherHostPort = startWatcher();
    await waitFor("webhook-watcher healthy", async () => (await fetch(`http://127.0.0.1:${watcherHostPort}/health`)).status === 200);

    // Pre-existing payment 100 must NOT have been announced.
    const initialEvents = await (await fetch(`http://127.0.0.1:${receiverHostPort}/events`)).json();
    assert.equal(initialEvents.events.length, 0, "pre-existing payment must not be announced");

    // 4. Emit payment 101 and follow it to example-receiver and verify-server
    const rec101 = makePaymentRecord("101", HASH_101, "12.5000000");
    payments.push(rec101);
    txMap.set(HASH_101, { hash: HASH_101, record: rec101 });

    const after101 = await waitFor("payment 101 delivered", async () => {
      const data = await (await fetch(`http://127.0.0.1:${receiverHostPort}/events`)).json();
      return data.events.length === 1 ? data.events : null;
    });
    assert.equal(after101[0].operationId, "101");
    assert.equal(after101[0].event, "incoming_payment_seen");

    const verifyRes = await fetch(`http://127.0.0.1:${verifyHostPort}/v1/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        transactionHash: HASH_101,
        source: SENDER,
        destination: ACCOUNT,
        amount: "12.5000000",
        asset: { type: "native" },
      }),
    });
    assert.equal(verifyRes.status, 200, "verify-server must verify payment 101");
    const verifyBody = await verifyRes.json();
    assert.equal(verifyBody.status, "verified");

    // 5. Stop watcher, emit payment 102 while stopped, restart watcher -> no lost or duplicated payments
    docker("stop", "-t", "10", watcherName);
    docker("rm", watcherName);

    const rec102 = makePaymentRecord("102", HASH_102, "3.2500000");
    payments.push(rec102);
    txMap.set(HASH_102, { hash: HASH_102, record: rec102 });

    watcherHostPort = startWatcher();
    await waitFor("restarted watcher healthy", async () => (await fetch(`http://127.0.0.1:${watcherHostPort}/health`)).status === 200);

    const after102 = await waitFor("payment 102 delivered after restart", async () => {
      const data = await (await fetch(`http://127.0.0.1:${receiverHostPort}/events`)).json();
      return data.events.length === 2 ? data.events : null;
    });
    assert.deepEqual(after102.map((e) => e.operationId), ["101", "102"]);

    // 6. Fail fake Horizon -> watcher /health MUST return 503
    horizonFail = true;
    await waitFor("webhook-watcher unhealthy when ledger unreadable", async () => {
      const res = await fetch(`http://127.0.0.1:${watcherHostPort}/health`);
      return res.status === 503;
    });

    console.log("Docker E2E passed: non-root images, payment delivery, verify-server check, restart persistence, and health failure.");
  } finally {
    fakeHorizon.close();
    dockerBestEffort("rm", "-f", watcherName, receiverName, verifyName);
    dockerBestEffort("volume", "rm", "-f", volumeName);
    dockerBestEffort("network", "rm", networkName);
    dockerBestEffort("rmi", "-f", verifyImg, watcherImg);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

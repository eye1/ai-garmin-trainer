import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import next from "next";
import { adoptConfiguration, configureDesktopNext } from "./config";
import { acceptsDesktopRequest } from "./http-policy";
import { assertDesktopDatabase } from "../../src/lib/db/desktop-preflight";
import {
  ownsDatabaseWriter,
  releaseDatabaseWritersForProcessExit,
} from "../../src/lib/db/writer-ownership";
import {
  activationEnvironment,
  activationFailureCode,
  decodePrivateFrame,
  desktopValidationFailureCode,
  PRIVATE_FRAME_LIMIT,
  SECRET_SLOTS,
  validateSettings,
} from "./settings";
import { freshDatabase } from "./initialize";
import { checkGarminKey } from "./check-garmin-key";
import { initializeLiveConfiguration } from "../../src/lib/env";
import { initializeChatgptOwner } from "../../src/lib/ai/chatgpt-connection";
import { serveChatgptConnections } from "./chatgpt-connections";
import { serveLiveSettings } from "./live-settings";
import {
  createSummarySchedule,
  stopSummaryLifetime,
} from "../../src/lib/memory/summary-lifetime";
import { SUMMARY_DEADLINE_MS } from "../../src/lib/memory/summary-policy";
import { createAutoSyncSchedule } from "../../src/lib/garmin/auto-sync-lifetime";
import { noteLocalFailure } from "../../src/lib/diagnostics/local-failure";
import { pruneProviderFailureLog } from "../../src/lib/diagnostics/failure-log";

const protocol = process.stdout.write.bind(process.stdout);
const report = (value: object) => protocol(`${JSON.stringify(value)}\n`);
console.log = console.info = console.warn = console.error = () => {};
let stage = "configuration";

async function main(): Promise<void> {
  const nonce = process.env.TRAINER_DESKTOP_NONCE;
  if (!nonce || !/^[a-f0-9-]{36}$/.test(nonce) || process.argv.length !== 2)
    throw new Error("Missing native launch identity.");
  delete process.env.TRAINER_DESKTOP_NONCE;
  let parentLost = false;
  let onParentLost: () => void = () => process.exit(1);
  const windows = process.platform === "win32";
  process.stdin.once("end", () => {
    parentLost = !windows;
    setTimeout(() => {
      try {
        releaseDatabaseWritersForProcessExit();
      } finally {
        try {
          if (windows) process.exit(1);
          process.kill(-process.pid, "SIGKILL");
        } catch {
          process.exit(1);
        }
      }
    }, 6000);
    if (!windows)
      try {
        process.kill(-process.pid, "SIGTERM");
      } catch {
        return onParentLost();
      }
    onParentLost();
  });
  const snapshot = await readPrivateFrame();
  adoptConfiguration(snapshot);
  if (snapshot && typeof snapshot === "object" && "chatgpt" in snapshot)
    initializeChatgptOwner(snapshot.chatgpt);
  pruneProviderFailureLog();
  stage = "database";
  const adoptedDatabase = process.env.DATABASE_PATH!;
  assertDesktopDatabase(adoptedDatabase);
  stage = "resources";
  const root = process.cwd();
  const required = JSON.parse(
    readFileSync(join(root, ".next/required-server-files.json"), "utf8"),
  ) as { config: Record<string, unknown> };
  const app = next({
    dev: false,
    dir: root,
    conf: configureDesktopNext(required.config),
    hostname: "127.0.0.1",
  });
  await app.prepare();
  if (
    process.env.TRAINER_DESKTOP !== "1" ||
    process.env.DATABASE_PATH !== adoptedDatabase
  )
    throw new Error("Framework changed the validated adoption environment.");
  let origin = "";
  let ready = false;
  const handler = app.getRequestHandler();
  const server = createServer((request, response) => {
    if (!acceptsDesktopRequest(request.headers, origin)) {
      response.writeHead(403).end("Desktop origin refused.");
      return;
    }
    if (request.url === "/__desktop/chatgpt-connections") {
      serveChatgptConnections(request, response, nonce, () => ready).catch(
        () => {
          if (!response.headersSent) response.writeHead(409);
          response.end();
        },
      );
      return;
    }
    if (request.url === "/__desktop/live-settings") {
      serveLiveSettings(request, response, nonce, () => ready).catch(() => {
        if (!response.headersSent) response.writeHead(503);
        response.end();
      });
      return;
    }
    if (request.url === "/__desktop/ready") {
      if (!ready || request.headers["x-trainer-identity"] !== nonce) {
        response.writeHead(404).end();
        return;
      }
      response
        .writeHead(200, {
          "x-trainer-identity": nonce,
          "cache-control": "no-store",
        })
        .end("ready");
      return;
    }
    if (request.url === "/__desktop/memory-status") {
      if (
        !ready ||
        request.method !== "GET" ||
        request.headers["x-trainer-identity"] !== nonce
      ) {
        response.writeHead(404).end();
        return;
      }
      fetch(`${origin}/api/cross-chat-summary?view=native`, {
        signal: AbortSignal.timeout(2000),
      })
        .then(async (result) => {
          const body = Buffer.from(await result.arrayBuffer());
          if (!result.ok || body.length > 2048)
            throw new Error("Status unavailable");
          response
            .writeHead(200, {
              "x-trainer-identity": nonce,
              "cache-control": "no-store",
              "content-type": "application/json",
              "content-length": body.length,
            })
            .end(body);
        })
        .catch(() => {
          if (!response.headersSent) response.writeHead(503);
          response.end();
        });
      return;
    }
    handler(request, response).catch(() => {
      if (!response.headersSent) response.writeHead(500);
      response.end("Local request failed.");
    });
  });
  let stopping = false;
  const summarySchedule = createSummarySchedule(async () => {
    if (stopping) return false;
    try {
      const result = await fetch(`${origin}/api/cross-chat-summary`, {
        method: "POST",
        headers: { "x-trainer-identity": nonce },
        signal: AbortSignal.timeout(SUMMARY_DEADLINE_MS + 2000),
      });
      const status = (await result.json()) as {
        pending?: number;
        reason?: string | null;
        enabled?: boolean;
        model?: string;
      };
      return (
        result.ok &&
        status.enabled === true &&
        status.model === "gpt-6-luna" &&
        (Number(status.pending) > 0 ||
          result.headers.get("x-trainer-rebuild-pending") === "true") &&
        !status.reason
      );
    } catch {
      return false;
    }
  });
  const autoSyncSchedule = createAutoSyncSchedule(async (signal) => {
    if (!ready || stopping) return;
    const result = await fetch(`${origin}/api/sync/auto`, {
      method: "POST",
      headers: { "x-trainer-identity": nonce },
      signal: AbortSignal.any([signal, AbortSignal.timeout(1_802_000)]),
    });
    await result.arrayBuffer();
  });
  const shutdown = () => {
    if (stopping) return;
    stopping = true;
    ready = false;
    autoSyncSchedule.stop();
    summarySchedule.stop();
    stopSummaryLifetime();
    const deadline = setTimeout(() => {
      if (!parentLost) process.exit(0);
    }, 5000);
    server.close(() => {
      app.close().then(
        () => {
          clearTimeout(deadline);
          if (!parentLost) process.exit(0);
        },
        () => {
          if (!parentLost) process.exit(1);
        },
      );
    });
  };
  onParentLost = shutdown;
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
  stage = "listener";
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("No owned listener.");
  origin = `http://127.0.0.1:${address.port}`;
  process.env.NEXT_PUBLIC_APP_URL = origin;
  initializeLiveConfiguration(nonce);
  stage = "database-ownership";
  const summary = await fetch(`${origin}/api/summary`, {
    signal: AbortSignal.timeout(15000),
  });
  await summary.arrayBuffer();
  if (!summary.ok) throw new Error("Database owner warmup failed.");
  if (!ownsDatabaseWriter(adoptedDatabase))
    throw new Error("Selected database writer ownership was not established.");
  await summarySchedule.run();
  stage = "ready";
  ready = true;
  report({ type: "ready", version: 1, port: address.port });
  autoSyncSchedule
    .run()
    .catch((error: unknown) =>
      noteLocalFailure("Start automatic Garmin sync", error),
    );
}

function readPrivateFrame(): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let bytes = Buffer.alloc(0);
    const timer = setTimeout(
      () => finish(new Error("Activation timeout.")),
      10000,
    );
    function finish(error?: Error, value?: unknown) {
      clearTimeout(timer);
      process.stdin.off("data", onData);
      process.stdin.off("end", onEnd);
      bytes.fill(0);
      if (error) reject(error);
      else resolve(value);
    }
    function onEnd() {
      finish(new Error("Activation pipe closed."));
    }
    function onData(chunk: Buffer) {
      const next = Buffer.concat([bytes, chunk]);
      chunk.fill(0);
      bytes.fill(0);
      bytes = next;
      if (bytes.length > PRIVATE_FRAME_LIMIT)
        return finish(new Error("Activation too large."));
      const end = bytes.indexOf(10);
      if (end < 0) return;
      try {
        if (end !== bytes.length - 1)
          throw new Error("Unexpected activation data.");
        const value: unknown = decodePrivateFrame(bytes.subarray(0, end));
        finish(undefined, value);
      } catch {
        finish(new Error("Invalid activation."));
      }
    }
    process.stdin.on("data", onData);
    process.stdin.once("end", onEnd);
    process.stdin.resume();
  });
}

async function entry(): Promise<void> {
  if (process.argv[2] === "--check-garmin-key" && process.argv.length === 3) {
    try {
      const result = await checkGarminKey(await readPrivateFrame());
      await new Promise<void>((resolve, reject) => {
        protocol(`${JSON.stringify(result)}\n`, (error) =>
          error ? reject(error) : resolve(),
        );
      });
      process.exit(0);
    } catch {
      process.exit(1);
    }
  }
  if (
    process.argv[2] === "--initialize-database" &&
    process.argv.length === 3
  ) {
    try {
      const bytes = freshDatabase(await readPrivateFrame());
      await new Promise<void>((resolve, reject) => {
        protocol(bytes, (error) => (error ? reject(error) : resolve()));
      });
      process.exit(0);
    } catch {
      process.exit(1);
    }
  }
  if (
    ["--validate-new-activation", "--validate-existing-activation"].includes(
      process.argv[2],
    ) &&
    process.argv.length === 3
  ) {
    try {
      const fresh = process.argv[2] === "--validate-new-activation";
      const fields = activationEnvironment(
        await readPrivateFrame(),
        fresh ? "new" : "existing",
      );
      if (!fresh) assertDesktopDatabase(fields.DATABASE_PATH);
      for (const slot of SECRET_SLOTS) delete fields[slot];
      delete fields.CHAT_MODEL_CATALOG;
      delete fields.CHAT_SELECTION_COMPATIBILITY;
      report({ ok: true, fields });
      process.exit(0);
    } catch (error) {
      report({ ok: false, code: activationFailureCode(error) });
      process.exit(1);
    }
  }
  if (process.argv[2] === "--validate-settings" && process.argv.length === 3) {
    let stage = "fields";
    try {
      const fields = validateSettings(await readPrivateFrame());
      stage = "database";
      assertDesktopDatabase(fields.DATABASE_PATH);
      report({ ok: true, fields });
      process.exit(0);
    } catch (error) {
      report({ ok: false, stage, code: desktopValidationFailureCode(error) });
      process.exit(1);
    }
  }
  await main();
}
entry().catch(() => {
  report({ type: "failed", version: 1, code: stage });
  process.exit(1);
});

import Database from "better-sqlite3";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { join, basename } from "node:path";
import { pathToFileURL } from "node:url";
import { conversationHistory } from "../../src/lib/db/conversation-history";
import { summaryStorage } from "../../src/lib/db/summary-storage";
import { SUMMARY_DEBOUNCE_MS } from "../../src/lib/memory/summary-policy";
import {
  LATEST_SCHEMA_VERSION,
  currentSchemaVersion,
} from "../../src/lib/db/migrations";

export function seedSummary(root: string, diagnostics: boolean) {
  const task = diagnostics ? "T0343" : "T0270";
  if (
    !root ||
    realpathSync(root) !== root ||
    !/^ordinary-[a-f0-9-]{36}$/.test(basename(root))
  )
    throw new Error("Owned ordinary run root required.");
  const runId = basename(root).slice("ordinary-".length);
  if (readFileSync(join(root, "owner"), "utf8") !== runId)
    throw new Error("Run ownership mismatch.");
  const path = join(root, "trainer.sqlite");
  const info = lstatSync(path);
  if (
    !info.isFile() ||
    info.nlink !== 1 ||
    info.uid !== process.getuid?.() ||
    info.mode & 0o077 ||
    realpathSync(path) !== path
  )
    throw new Error("Private unaliased existing run DB required.");
  const probe = new Database(path, { readonly: true, fileMustExist: true });
  try {
    if (
      currentSchemaVersion(probe) !== LATEST_SCHEMA_VERSION ||
      probe.prepare("select 1 from conversation_turn limit 1").get()
    )
      throw new Error(
        "Fresh current-schema authored run required; never migrate or replay seed.",
      );
  } finally {
    probe.close();
  }
  process.env.DATABASE_PATH = path;
  summaryStorage.configure(true, "gpt-6-luna", 6000);
  for (let index = 0; index < 4; index++) {
    const turn = conversationHistory.admit(
      `${task}-${runId}-${index}`,
      "I prefer short weekday walks because of time; long weekdays were rejected.",
    );
    conversationHistory.complete(turn.admission, {
      content: "Authored acknowledgement, not a measurement or plan save.",
      grounding: null,
    });
  }
  conversationHistory.admit(
    `${task}-${runId}-incomplete`,
    "Pre-clear incomplete source must not be promoted or resurrected.",
  );
  summaryStorage.admit(Date.now(), `prepare-${runId}`);
  if (diagnostics) {
    Atomics.wait(
      new Int32Array(new SharedArrayBuffer(4)),
      0,
      0,
      SUMMARY_DEBOUNCE_MS + 50,
    );
    const job = summaryStorage.admit(Date.now(), `diagnostic-${runId}`);
    if (!job) throw new Error("Authored diagnostic admission unavailable");
    summaryStorage.fail(
      job,
      "summary_provider_failure",
      Date.now(),
      undefined,
      {
        category: "incomplete_sdk_decoding",
        stage: "sdk_decode",
        status: 200,
        elapsedMs: 12,
        requestId: "req_authored",
        responseCorrelation: {
          source: "response.created",
          id: "resp_67bd65392a088191a3b802a61f4fba14",
        },
        receipt: {
          receipt: "present",
          text: "different",
          calls: "mismatch",
          observedCalls: 0,
          receiptCalls: 1,
          callDifferences: ["count"],
        },
        dropped: [
          { kind: "response.output_item.added", count: 1 },
          { kind: "response.output_item.done", count: 1 },
        ],
      },
    );
  }
  return {
    task,
    runId,
    completed: 4,
    incomplete: 1,
    variant: diagnostics ? "keyless-diagnostics" : "keyless",
    providerCalls: 0,
    source: "authored synthetic preparation on stopped copy",
    schema: LATEST_SCHEMA_VERSION,
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const root = process.argv[2];
  const diagnostics = process.argv[3] === "diagnostics";
  if (process.argv.length !== 3 && !(process.argv.length === 4 && diagnostics))
    throw new Error("Owned ordinary run root required.");
  console.log(JSON.stringify(seedSummary(root, diagnostics)));
}

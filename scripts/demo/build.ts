import { randomUUID } from "node:crypto";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import Database from "better-sqlite3";
import {
  createPrivateDirectory,
  migrateAtTime,
  publishPrivateFile,
  requirePrivateScratch,
  verifySchemaState,
} from "../desktop/smoke_database";
import { loadScriptWithOverlays } from "./chat_overlay";
import {
  FixtureError,
  loadDataset,
  resolveScriptReferences,
  type LoadedDataset,
} from "./load";
import { readOverlays, sceneFileOverlays, type OverlayInput } from "./overlay";
import { DEMO_ENTRY_ID, insertDataset } from "./insert";
import { verifyDemo, type DemoCoverage } from "./verify";

export const REPLAY_PLACEHOLDER = "http://127.0.0.1:0/v1";

export type BuildResult = {
  directory: string;
  database: string;
  settings: string;
  provenance: string;
  script: string;
  coverage: DemoCoverage;
};

export function demoSettings(
  database: string,
  modelId: string,
  replayBaseUrl: string,
) {
  const catalog = {
    version: 1,
    defaultEntryId: DEMO_ENTRY_ID,
    entries: [
      {
        id: DEMO_ENTRY_ID,
        provider: "ollama",
        modelId,
        displayName: `Scripted demo — ${modelId}`,
      },
    ],
  };
  return {
    version: 3,
    keys: {},
    fields: {
      DATABASE_PATH: database,
      AI_PROVIDER: "ollama",
      OLLAMA_MODEL: modelId,
      OLLAMA_BASE_URL: replayBaseUrl,
      MEMORY_ENABLED: "true",
      MEMORY_EMBEDDING_PROVIDER: "deterministic",
      MEMORY_EMBEDDING_DIMS: "64",
      MEMORY_EXTRACTION_MODE: "off",
      SUMMARY_ENABLED: "true",
      SUMMARY_MODEL: JSON.stringify({
        version: 1,
        entryId: DEMO_ENTRY_ID,
        provider: "ollama",
        modelId,
      }),
      SUMMARY_CHAR_LIMIT: "6000",
      SUMMARY_CONTRACT_VERSION: "2",
    },
    chatCatalog: catalog,
    selectionCompatibility: { database: null, catalog },
  };
}

export function buildDatabase(loaded: LoadedDataset) {
  const anchorMs = loaded.dataset.anchor
    ? Date.parse(`${loaded.dataset.anchor}T12:00:00Z`)
    : Math.max(
        ...loaded.activities.map((activity) => activity.startedAt),
        loaded.profile.updatedAt,
      );
  const db = new Database(":memory:");
  try {
    migrateAtTime(db, anchorMs);
    insertDataset(db, loaded, anchorMs);
    verifySchemaState(db, "Demo schema/integrity/FK/inventory refused.");
    const coverage = verifyDemo(db, loaded);
    return { bytes: db.serialize(), coverage };
  } catch (error) {
    db.close();
    throw error;
  } finally {
    if (db.open) db.close();
  }
}

export function build(options: {
  repositoryRoot: string;
  dataset: string;
  scratch: string;
  anchor?: string;
  overlays?: string[];
  sceneFile?: string;
}): BuildResult {
  requirePrivateScratch(
    options.scratch,
    "Canonical owner-private scratch (absolute, real path, mode 0700) required.",
  );
  const overlays = readOverlays([
    ...(options.sceneFile ? sceneFileOverlays(options.sceneFile) : []),
    ...(options.overlays ?? []).map((file): OverlayInput => ({ file })),
  ]);
  const loaded = loadDataset(
    options.repositoryRoot,
    options.dataset,
    options.anchor,
    overlays,
  );
  const { script, origins } = loadScriptWithOverlays(
    options.repositoryRoot,
    loaded,
    overlays,
  );
  const { bytes, coverage } = buildDatabase(loaded);
  const directory = createPrivateDirectory(
    options.scratch,
    `demo-${randomUUID()}`,
  );
  const database = join(directory, "app.sqlite");
  const settings = join(directory, "settings-v3.json");
  const provenance = join(directory, "provenance.json");
  const scriptFile = join(directory, "chat-script.json");
  publishPrivateFile(database, bytes);
  publishPrivateFile(
    scriptFile,
    JSON.stringify(
      resolveScriptReferences(
        script,
        `demo-fixtures/chat/${script.name}.json`,
        loaded.activities.map((activity) => activity.id),
        origins,
      ),
      null,
      2,
    ),
  );
  publishPrivateFile(
    settings,
    JSON.stringify(
      demoSettings(database, loaded.dataset.model.modelId, REPLAY_PLACEHOLDER),
      null,
      2,
    ),
  );
  publishPrivateFile(
    provenance,
    JSON.stringify(
      {
        kind: "demo-dataset",
        dataset: loaded.dataset.name,
        chatScript: script.name,
        fixtureFiles: loaded.files,
        coverage,
        ...(loaded.overlays.length ? { overlays: loaded.overlays } : {}),
        keyless: true,
        realServices: "none",
      },
      null,
      2,
    ),
  );
  return {
    directory,
    database,
    settings,
    provenance,
    script: scriptFile,
    coverage,
  };
}

function values(args: string[], name: string): string[] {
  const found: string[] = [];
  for (let index = 0; index < args.length; index += 2) {
    if (args[index] !== name) continue;
    const value = args[index + 1];
    if (!value || value.startsWith("--"))
      throw new Error(`Missing ${name} <value>.`);
    found.push(value);
  }
  return found;
}

export function main(argv: string[]) {
  const usage =
    "Usage: npm run demo:build -- --dataset <name> --scratch <canonical 0700 directory> [--anchor YYYY-MM-DD] [--overlay <file>]... [--scene <scene file>]";
  const known = new Set([
    "--dataset",
    "--scratch",
    "--anchor",
    "--overlay",
    "--scene",
  ]);
  if (
    argv.length % 2 ||
    argv.filter((_, index) => index % 2 === 0).some((flag) => !known.has(flag))
  )
    throw new Error(usage);
  const once = (name: string) => {
    const found = values(argv, name);
    if (found.length > 1) throw new Error(`${name} may be given once.`);
    return found[0];
  };
  const dataset = once("--dataset");
  const scratch = once("--scratch");
  if (!dataset) throw new Error("Missing --dataset <value>.");
  if (!scratch) throw new Error("Missing --scratch <value>.");
  const result = build({
    repositoryRoot: resolve(import.meta.dirname, "../.."),
    dataset,
    scratch,
    anchor: once("--anchor"),
    overlays: values(argv, "--overlay"),
    sceneFile: once("--scene"),
  });
  console.log(JSON.stringify(result));
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(
      error instanceof FixtureError || error instanceof Error
        ? error.message
        : "demo:build refused.",
    );
    process.exitCode = 1;
  }
}

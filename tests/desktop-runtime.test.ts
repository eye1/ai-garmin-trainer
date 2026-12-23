import { afterEach, describe, expect, it, vi } from "vitest";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { join } from "node:path";
import Database from "better-sqlite3";
import { activateConfiguration } from "./desktop-configuration-fixture";
import { acceptsDesktopRequest } from "../scripts/desktop/http-policy";
import { assertDesktopDatabase } from "../src/lib/db/desktop-preflight";
import {
  acquireDatabaseWriter,
  ownsDatabaseWriter,
  releaseDatabaseWritersForProcessExit,
} from "../src/lib/db/writer-ownership";
import { migrateDatabase } from "../src/lib/db/migrations";
import { SUMMARY_DEADLINE_MS } from "../src/lib/memory/summary-policy";
import {
  integrationChildTimeoutMs,
  integrationTimeoutMs,
} from "./test-timeouts";

const directories: string[] = [];
const releases: Array<() => void> = [];
function directory(): string {
  const path = realpathSync.native(
    mkdtempSync(join(tmpdir(), "trainer-desktop-")),
  );
  directories.push(path);
  return path;
}
afterEach(() => {
  for (const release of releases.splice(0)) release();
  for (const path of directories.splice(0))
    rmSync(path, { recursive: true, force: true });
});

describe("bundled Garmin key check", () => {
  it.each([
    [200, true, "verified"],
    [400, false, "key-refused"],
    [401, false, "key-rejected"],
    [429, false, "inconclusive"],
    [503, false, "inconclusive"],
    [0, false, "inconclusive"],
    [404, false, "inconclusive"],
  ])(
    "maps wire status %s without echoing private input",
    (status, ok, state) => {
      const note = "synthetic-key-for-desktop-check";
      const preload = `globalThis.fetch = async (input, init) => {
      const url = new URL(input);
      if (url.origin !== 'http://127.0.0.1:49123' || new Headers(init.headers).get('x-trainer-fixture') !== 'f'.repeat(64)) {
        process.exit(91);
      }
      if (init.method === 'POST') {
        if (new Headers(init.headers).get('authorization') !== 'ApiKey ${note}') process.exit(92);
        if (!${status}) throw new Error('test network refusal');
        return new Response('synthetic-only-bearer', {status: ${status || 200}});
      }
      return Response.json({});
    };`;
      const result = spawnSync(
        process.execPath,
        [
          "--import",
          "tsx",
          "--import",
          `data:text/javascript,${encodeURIComponent(preload)}`,
          "scripts/desktop/runtime.ts",
          "--check-garmin-key",
        ],
        {
          input: `${JSON.stringify({ garminKey: note, garminFixture: { origin: "http://127.0.0.1:49123", capability: "f".repeat(64) } })}\n`,
          encoding: "utf8",
          timeout: integrationChildTimeoutMs,
        },
      );
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(0);
      expect(result.stderr).toBe("");
      expect(JSON.parse(result.stdout)).toEqual({ ok, state });
      expect(result.stdout).not.toContain(note);
    },
    integrationTimeoutMs,
  );
});

describe("desktop reference boundary", () => {
  it("derives the summary launcher timeout from the 300-second deadline plus its margin", () => {
    const runtime = readFileSync(
      join(process.cwd(), "scripts/desktop/runtime.ts"),
      "utf8",
    );
    expect(SUMMARY_DEADLINE_MS).toBe(300_000);
    expect(SUMMARY_DEADLINE_MS + 2000).toBe(302_000);
    expect(runtime).toMatch(
      /signal: AbortSignal\.timeout\(SUMMARY_DEADLINE_MS \+ 2000\)/,
    );
  });
  it("keeps production route/image caches out of immutable resources", () => {
    const original = {
      experimental: { isrFlushToDisk: true },
      images: { unoptimized: false },
    };
    const result = JSON.parse(
      execFileSync(
        process.execPath,
        [
          "--import",
          "tsx",
          "-e",
          `
      const {configureDesktopNext}=require(process.cwd()+'/scripts/desktop/config.ts');
      const original=JSON.parse(process.argv[1]);
      console.log(JSON.stringify({configuration:configureDesktopNext(original),original}));
    `,
          JSON.stringify(original),
        ],
        {
          cwd: process.cwd(),
          encoding: "utf8",
          env: {
            NODE_ENV: "production",
            PATH: process.env.PATH,
            HOME: process.env.HOME,
          },
        },
      ),
    );
    expect(result.original).toEqual(original);
    const configuration = result.configuration;
    expect(configuration.experimental?.isrFlushToDisk).toBe(false);
    expect(configuration.images?.unoptimized).toBe(true);
    expect(configuration.cacheMaxMemorySize).toBe(50 * 1024 * 1024);
    expect(original.experimental.isrFlushToDisk).toBe(true);
    expect(original.images.unoptimized).toBe(false);
  });
  it.each([false, true])(
    "applies immutable desktop config through the actual router loader (initial env captured: %s)",
    (captured) => {
      const base = directory();
      const script = `
      const {join}=require('node:path');
      const {configureDesktopNext}=require(join(process.cwd(),'scripts/desktop/config.ts'));
      const {loadEnvConfig}=require('@next/env');
      const loadConfig=require('next/dist/server/config').default;
      const {PHASE_PRODUCTION_SERVER}=require('next/constants');
      (async()=>{
        const captured=process.argv[2]==='true';
        if(captured) loadEnvConfig(process.argv[1],false,{info(){},error(){}},true);
        process.env.OPENAI_API_KEY='T0235-synthetic-private-overlay';
        configureDesktopNext({experimental:{isrFlushToDisk:true},images:{unoptimized:false}});
        if(captured){
          delete process.env.__NEXT_PRIVATE_STANDALONE_CONFIG;
          loadEnvConfig(process.argv[1],false,{info(){},error(){}},true);
        }
        // NextCustomServer's router loads config WITHOUT the direct conf option.
        const config=await loadConfig(PHASE_PRODUCTION_SERVER,process.argv[1],{silent:true});
        console.log(JSON.stringify({diskFlush:config.experimental.isrFlushToDisk,unoptimized:config.images.unoptimized,memoryBytes:config.cacheMaxMemorySize,overlayRetained:process.env.OPENAI_API_KEY==='T0235-synthetic-private-overlay',noProviderInConfig:!process.env.__NEXT_PRIVATE_STANDALONE_CONFIG.includes('T0235-synthetic-private-overlay')}));
      })().catch(()=>{console.error('Desktop config loader regression failed');process.exit(1)});
    `;
      const result = execFileSync(
        process.execPath,
        ["--import", "tsx", "-e", script, base, String(captured)],
        {
          cwd: process.cwd(),
          encoding: "utf8",
          env: {
            PATH: process.env.PATH,
            HOME: process.env.HOME,
            NODE_ENV: "production",
          },
        },
      );
      expect(JSON.parse(result)).toEqual({
        diskFlush: false,
        unoptimized: true,
        memoryBytes: 50 * 1024 * 1024,
        overlayRetained: true,
        noProviderInConfig: true,
      });
    },
  );
  it("retains the absolute private overlay across Next environment resets", () => {
    const base = directory();
    const database = join(base, "populated.sqlite");
    writeFileSync(database, "test-only-path-validation");
    const stray = join(base, ".env.local");
    writeFileSync(
      stray,
      "DATABASE_PATH=/wrong/default.sqlite\nOPENAI_API_KEY=stray-secret\n",
      { mode: 0o600 },
    );
    const snapshot = JSON.stringify({
      version: 1,
      fields: {
        DATABASE_PATH: database,
        GARMIN_HISTORY_START_DATE: "2025-01-01",
        AI_PROVIDER: "openai",
      },
      secrets: { OPENAI_API_KEY: "sentinel-private-frame" },
    });
    const script = `
      const {join}=require('node:path');
      (()=>{
        const {adoptConfiguration}=require(join(process.cwd(),'scripts/desktop/config.ts'));
        const {loadEnvConfig}=require('@next/env');
        adoptConfiguration(JSON.parse(process.argv[1]));
        const expected=process.env.DATABASE_PATH;
        loadEnvConfig(process.cwd(),false,{info(){},error(){}},true);
        console.log(JSON.stringify({database:process.env.DATABASE_PATH===expected,desktop:process.env.TRAINER_DESKTOP,provider:process.env.AI_PROVIDER,secretPreserved:process.env.OPENAI_API_KEY==='sentinel-private-frame',python:Object.keys(process.env).filter((k)=>/^(PYTHON|UV_)/.test(k))}));
      })();
    `;
    const result = execFileSync(
      process.execPath,
      ["--import", "tsx", "-e", script, snapshot],
      {
        cwd: process.cwd(),
        encoding: "utf8",
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          NODE_ENV: "production",
        },
      },
    );
    expect(JSON.parse(result)).toEqual({
      database: true,
      desktop: "1",
      provider: "openai",
      secretPreserved: true,
      python: [],
    });
  });
  it.skipIf(process.platform === "win32")(
    "clamps permissive GUI creation masks for backend descendants without adopting existing files",
    () => {
      const base = directory();
      const database = join(base, "synthetic.sqlite");
      writeFileSync(database, "test-only-path-validation");
      const snapshot = JSON.stringify({
        version: 1,
        fields: { DATABASE_PATH: database, AI_PROVIDER: "openai" },
        secrets: { OPENAI_API_KEY: "test-only-no-network" },
      });
      const parentMask = process.umask();
      const script = `
      const fs=require('node:fs');
      const {join}=require('node:path');
      const {execFileSync}=require('node:child_process');
      const {adoptConfiguration}=require(join(process.cwd(),'scripts/desktop/config.ts'));
      process.umask(0o022);
      const existing=join(process.argv[2],'existing-public-test-input');
      fs.writeFileSync(existing,'authored test only');
      adoptConfiguration(JSON.parse(process.argv[1]));
      const descendant=execFileSync(process.execPath,['-e',
        "const fs=require('node:fs'),p=require('node:path');const root=p.join(process.argv[1],'new-private-child');fs.mkdirSync(root);const token=p.join(root,'synthetic-token');fs.writeFileSync(token,'authored test only');process.stdout.write(JSON.stringify({mask:process.umask(),directory:fs.statSync(root).mode&511,file:fs.statSync(token).mode&511}));",
        process.argv[2]],{encoding:'utf8'});
      process.stdout.write(JSON.stringify({mask:process.umask(),existing:fs.statSync(existing).mode&511,descendant:JSON.parse(descendant)}));
    `;
      const result = execFileSync(
        process.execPath,
        ["--import", "tsx", "-e", script, snapshot, base],
        {
          cwd: process.cwd(),
          encoding: "utf8",
          env: {
            PATH: process.env.PATH,
            HOME: process.env.HOME,
            NODE_ENV: "production",
          },
        },
      );
      expect(JSON.parse(result)).toEqual({
        mask: 0o077,
        existing: 0o644,
        descendant: { mask: 0o077, directory: 0o700, file: 0o600 },
      });
      expect(process.umask()).toBe(parentMask);
    },
  );
  it("never resolves relative commands, shell text or unavailable tools through inherited PATH", () => {
    const database = join(directory(), "test.sqlite");
    writeFileSync(database, "authored-path");
    for (const command of [
      "./uv",
      "uv; echo unsafe",
      "/unavailable-trainer-test/uv",
    ])
      expect(() =>
        activateConfiguration({
          DATABASE_PATH: database,
          GARMIN_MCP_COMMAND: command,
        }),
      ).toThrow();
  });
});

describe("desktop loopback policy", () => {
  const origin = "http://127.0.0.1:49152";
  it("allows the exact origin and native/CLI requests only on the owned host", () => {
    expect(acceptsDesktopRequest({ host: "127.0.0.1:49152" }, origin)).toBe(
      true,
    );
    expect(
      acceptsDesktopRequest(
        { host: "127.0.0.1:49152", origin, "sec-fetch-site": "same-origin" },
        origin,
      ),
    ).toBe(true);
  });
  it("refuses foreign/null origin, DNS rebinding and cross-site requests", () => {
    for (const headers of [
      { host: "evil.test:49152" },
      { host: "127.0.0.1:49152", origin: "http://localhost:49152" },
      { host: "127.0.0.1:49152", origin: "null" },
      { host: "127.0.0.1:49152", "sec-fetch-site": "cross-site" },
      { host: "127.0.0.1:49152", "sec-fetch-site": "same-site" },
    ])
      expect(acceptsDesktopRequest(headers, origin)).toBe(false);
  });
});

describe("desktop database admission", () => {
  it("refuses missing, empty, corrupt and unsupported-schema files without creating/upgrading them", () => {
    const path = join(directory(), "existing.sqlite");
    expect(() => assertDesktopDatabase(path)).toThrow();
    expect(existsSync(path)).toBe(false);
    writeFileSync(path, "");
    expect(() => assertDesktopDatabase(path)).toThrow();
    writeFileSync(path, "not sqlite");
    expect(() => assertDesktopDatabase(path)).toThrow();
    rmSync(path);
    const db = new Database(path);
    db.exec(
      "create table app_metadata(key text primary key,value text,updated_at integer);insert into app_metadata values('schema_version','999',0)",
    );
    db.close();
    const original = readFileSync(path);
    expect(() => assertDesktopDatabase(path)).toThrow(/schema/);
    expect(readFileSync(path).equals(original)).toBe(true);
  });
  it("accepts a current-schema populated copy without changing bytes; refuses aliases", () => {
    const path = join(directory(), "copy.sqlite");
    const db = new Database(path);
    migrateDatabase(db);
    db.prepare(
      "insert into conversation(id,title,created_at,updated_at) values (?,?,?,?)",
    ).run("test-only", "Desktop admission", 1, 1);
    db.close();
    const original = readFileSync(path);
    expect(() => assertDesktopDatabase(path)).not.toThrow();
    expect(readFileSync(path).equals(original)).toBe(true);
    const alias = `${path}.alias`;
    symlinkSync(path, alias);
    expect(() => assertDesktopDatabase(alias)).toThrow();
  });
  it("ignores a leftover lock or legacy lease file that no live process holds", () => {
    const path = join(directory(), "copy.sqlite");
    writeFileSync(`${path}.trainer-lock`, "", { mode: 0o600 });
    writeFileSync(
      `${path}.trainer-writer`,
      "legacy lease from an older build",
      {
        mode: 0o600,
      },
    );
    const release = acquireDatabaseWriter(path);
    releases.push(release);
    expect(ownsDatabaseWriter(path)).toBe(true);
    expect(readFileSync(`${path}.trainer-writer`, "utf8")).toBe(
      "legacy lease from an older build",
    );
  });
  it("refuses while another live process holds the lock and admits once it is killed", async () => {
    const path = join(directory(), "held.sqlite");
    const holder = spawn(
      process.execPath,
      [
        "--import",
        "tsx",
        "-e",
        "import('./src/lib/db/writer-ownership.ts').then((m) => { m.acquireDatabaseWriter(process.argv[1]); process.stdout.write('held'); setInterval(() => {}, 1000); })",
        path,
      ],
      { cwd: process.cwd(), stdio: ["ignore", "pipe", "ignore"] },
    );
    try {
      await new Promise<void>((resolve, reject) => {
        holder.stdout!.once("data", () => resolve());
        holder.once("exit", () => reject(new Error("holder exited")));
      });
      expect(() => acquireDatabaseWriter(path)).toThrow(
        /Another Outbeat window or database tool is using this database/,
      );
      expect(ownsDatabaseWriter(path)).toBe(false);
    } finally {
      holder.kill("SIGKILL");
      await new Promise((resolve) => holder.once("exit", resolve));
    }
    const release = acquireDatabaseWriter(path);
    releases.push(release);
    expect(ownsDatabaseWriter(path)).toBe(true);
  });
  it("shares canonical ownership across parent aliases and module reloads without extra exit listeners", async () => {
    const root = directory();
    const actual = join(root, "source.sqlite");
    const alias = join(root, "directory-alias");
    symlinkSync(root, alias);
    const release = acquireDatabaseWriter(join(alias, "source.sqlite"));
    releases.push(release);
    const listeners = process.listenerCount("exit");
    vi.resetModules();
    const fresh = await import("../src/lib/db/writer-ownership");
    expect(() => fresh.acquireDatabaseWriter(actual)).not.toThrow();
    expect(fresh.ownsDatabaseWriter(actual)).toBe(true);
    expect(process.listenerCount("exit")).toBe(listeners);
  });
  it("process exit releases every held lock and an old release callback cannot drop a later lock", () => {
    const path = join(directory(), "restart.sqlite");
    const old = acquireDatabaseWriter(path);
    releaseDatabaseWritersForProcessExit();
    expect(ownsDatabaseWriter(path)).toBe(false);
    const current = acquireDatabaseWriter(path);
    releases.push(current);
    old();
    expect(ownsDatabaseWriter(path)).toBe(true);
    releaseDatabaseWritersForProcessExit();
    expect(ownsDatabaseWriter(path)).toBe(false);
  });
  it("release frees the lock for the next owner", () => {
    const path = join(directory(), "new.sqlite");
    const release = acquireDatabaseWriter(path);
    expect(ownsDatabaseWriter(path)).toBe(true);
    release();
    expect(ownsDatabaseWriter(path)).toBe(false);
    releases.push(acquireDatabaseWriter(path));
  });
});

import {
  upgradeDesktopDatabase,
  type UpgradeObserver,
} from "../src/lib/db/schema-upgrade";
import { acquireDatabaseWriter } from "../src/lib/db/writer-ownership";

function holdUntilKilled(): void {
  process.stdout.write("holding\n");
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
}

const [path, stop] = process.argv.slice(2) as [
  string,
  Parameters<UpgradeObserver>[0] | "lock",
];

async function main(): Promise<void> {
  if (stop === "lock") {
    acquireDatabaseWriter(path);
    holdUntilKilled();
    return;
  }
  await upgradeDesktopDatabase(path, {
    observe(step, { db }) {
      if (step !== stop) return;
      if (step !== "backup-progress" && step !== "backup-copied") {
        db.pragma("cache_size = 1");
        db.exec(
          "create table spill(x); with recursive c(i) as (select 1 union all select i+1 from c where i<400) insert into spill select zeroblob(4000) from c",
        );
      }
      holdUntilKilled();
    },
  });
}

main().catch((error: unknown) => {
  process.stderr.write(String(error));
  process.exit(1);
});

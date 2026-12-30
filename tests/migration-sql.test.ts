import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { LATEST_SCHEMA_VERSION } from "@/lib/db/migrations";
import { migrationSql } from "./migration-sql-fixture";

const pinnedSql: Partial<Record<number, string>> = {
  1: "e87a898db9aa1b2ae22a0ba5108a2c857b2f3e0919d82536fd03db0da1042d4b",
  2: "3eeea6116527d45b65af2ee549ace8c2ff48040918fc40d3a9eb87e4248fa75e",
  3: "fcf0c7350a21f9e7793993db9e2cc1591859874e2b6c27caa01f29db444b5af3",
  4: "e16aa3216de42eb282db1a301441e37dd6bc57ca4610cca883ec2338e2ed13db",
  5: "3fa3eec994ea02437ba282dea04bc30c50a575ec33a13f27158e9229b7182c09",
  6: "432df550c7733517048b773301b8f473166b99ee742704027e1e1bd5c2d4d25e",
  7: "4267687a971d3cfc69c675818d8d146366ddccfa2e1c481443beb293581572f5",
  8: "3b0c83c9db7b7b76c7f7091ff7036a24c20687803167552e1df5aa414de76a2b",
  9: "6f121fa9d1734730487e3e0b72cf6734a024563dcbf91a77c6fb85b84293ffb8",
  10: "33d386b5d16698e3a21eb5accae75d213c710594bd37a4f589658e41b7a02430",
  11: "620c507fcf61a189400dad49a29bae808ecb5ad6e1985971cb2634e491e2fe59",
  12: "f1b3d17732948d97a7ed419d75b03ce336d1c4ec1acc8b66a9d4d189aaa6164b",
  13: "0dae5353392f87687ac4071baf564eecef45100ccc4784ca19d53b9c7b70a403",
  14: "7fe10168b8679b5c42697421f317573265ad1c1fe01c6c2a031a8c9b8f309bb6",
  15: "2d14d3120ce87a44975f80159cbb868e71f340ee62a3b10ba4f0fbc7f3b1abe8",
  16: "9dbfb1238a71acf7880edd2cdc204f8d179260e8b18d44042b9d31ff72a6eeb9",
  17: "3888110226e8ecaf0657365e5364e817842ad52c0cb301796869f56c3b687901",
  18: "d12c020cd099fe87c6144b083c0171233f5b4251e524f4f355f74ae800eb6955",
  19: "0096d926510bb3fcb2b914aeb96f9750672effac4a80ea7fa8697e386308b3bb",
  20: "668beaefde59232df13588a4f733d0744631f268d6226b696b6e0fa868fc67c6",
  21: "a0e2622da7c9d73833185687f6c841a93bae9bb488ab8a099335a1401772c974",
  22: "9f7b4e112b7821cec4cf5537c7c610b639f5170b430c9f98c6b446678e8191a5",
  23: "6641d6590b6fab2c5973f1848fbff038e85fbdcf1c70cc7b5ff3f2e85e85e426",
  24: "3ff34d98fc3348ea4fd08b082eb997a584ff7139f60685f3cf8885de56777b19",
  25: "c0527ef5114805c577bd7dea5671b572c1059fc695ca6a4297bb77e737c2f226",
  26: "d0cff5f4f59c4fe45c369b8307bfa9ca60384314852183f807f323f53d99f4e1",
  27: "10078f3edb87d19db2b59e26e9922379cb34aa4964400c7741a15b6eac3d1436",
  28: "7058807516a72993e55096f701f66575708b9db33c1774d01c66e91f85d8a6ca",
  29: "87708a2876a80612053cdd3eb28102c28011c4e94b04cebece0bd955890e11ec",
  30: "ad2423bd49da4c99d93b661d4887e91b7ffae32bfb96d5094df3b6319146cc32",
  31: "f27f4c5a336624aa345003227ab9f55583173d8f59c32340998a0c1f427bd62a",
  32: "e9a947d335d6cd65fe85af9b2a89edfb4918f4e73af3bb0220e1c9b4f41c3fd7",
};

const sqlToken =
  /--[^\n]*|\/\*[\s\S]*?\*\/|[xX]?'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]|[\w$\u0080-\u{10ffff}]+|->>|->|[!<>=]=|<>|<<|>>|\|\||\S/gu;

function fingerprint(statements: readonly string[]): string {
  return createHash("sha256")
    .update(JSON.stringify(statements.map((sql) => sql.match(sqlToken) ?? [])))
    .digest("hex");
}

it("keeps database migrations immutable once they have run", () => {
  const migrations = migrationSql();
  const versions = migrations.map(({ version }) => version);
  for (const version of Object.keys(pinnedSql).map(Number)) {
    expect(
      versions,
      `Migration ${version} has already run on databases; restore it rather than removing or renumbering it.`,
    ).toContain(version);
  }
  expect(
    versions,
    "Migrations must run in order through LATEST_SCHEMA_VERSION",
  ).toEqual(
    Array.from({ length: LATEST_SCHEMA_VERSION }, (_, index) => index + 1),
  );
  for (const { version, statements } of migrations) {
    const actual = fingerprint(statements);
    expect(
      pinnedSql[version],
      `Migration ${version} is not pinned. Add this line to pinnedSql:\n  ${version}: "${actual}",`,
    ).toBeDefined();
    expect(
      actual,
      `Migration ${version} has already run on databases; undo the SQL edit and add a new version instead.`,
    ).toBe(pinnedSql[version]);
  }
});

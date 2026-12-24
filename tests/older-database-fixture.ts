import Database from "better-sqlite3";
import { SCHEMA_MIGRATIONS } from "./historical-schema-fixture";

const ROWS: [number, string][] = [
  [
    26,
    `insert into activity(id,garmin_id,name,sport,started_at,duration_sec,distance_meters,steps,avg_heart_rate) values('garmin-1','1','Synthetic run','running',1700000000,1800,5000,4200,141);
     insert into activity_lap(garmin_id,lap_number,duration_sec,distance_meters) values('1',1,900,2500);
     insert into daily_health(date,sleep_minutes,resting_heart_rate,steps) values('2026-01-02',420,51,9000);
     insert into conversation(id,title,created_at,updated_at) values('c1','Synthetic chat',1,2);
     insert into message(id,conversation_id,role,content,created_at) values('m1','c1','user','How was my week?',1),('m2','c1','assistant','Steady.',2);
     insert into conversation_turn(turn_id,conversation_id,user_id,assistant_id,status,boot_id,privacy_generation) values('t1','c1','m1','m2','completed','boot',0);
     insert into conversation_completion(turn_id) values('t1');
     insert into trainer_profile(id,goals_json,updated_at) values('default','["Run 10 km"]',3);
     insert into semantic_memory(id,user_id,kind,text,status,embedding_json,embedding_model,source,created_at,updated_at) values('s1','local','fact','Prefers mornings','active','[]','none','user',1,1);
     insert into training_plan(id,title,content_markdown,revised_at,updated_at) values('default','Plan','Run twice',1,1);
     insert into weekly_artifact(week_start,document_json) values('2026-01-05','{"plan":true}');
     insert into weekly_kpi(week_start,state_json) values('2026-01-05','{"kpis":[]}');
     insert into garmin_body_weight_history(date,weight_kg,source,fetched_at) values('2026-01-02',72.5,'synthetic',1);
     insert into sync_run(id,status,started_at) values('r1','completed',1);
     insert into sync_checkpoint(key,value,updated_at) values('activities','2026-01-02',1);
     insert into app_metadata(key,value,updated_at) values('chat.active_conversation.v1','c1',1);`,
  ],
  [
    28,
    `insert into weekly_kpi_recipe(concept_id,version,recipe_json) values('distance',1,'{}');`,
  ],
  [
    30,
    `insert into activity_snow_split(garmin_id,split_key,message_index,source_order,split_type,fetched_at) values('1','run-1',0,0,'run',1);`,
  ],
];

export function createOlderDatabase(path: string, version: number): void {
  const db = new Database(path);
  try {
    db.transaction(() => {
      for (const migration of SCHEMA_MIGRATIONS)
        if (migration.version <= version)
          for (const statement of migration.statements) db.exec(statement);
      db.exec(
        `update summary_state set format_version=2,payload='{"version":2,"text":""}' where id=1`,
      );
      db.prepare(
        "insert into app_metadata(key,value,updated_at) values('schema_version',?,1)",
      ).run(String(version));
      for (const [since, sql] of ROWS) if (version >= since) db.exec(sql);
    })();
  } finally {
    db.close();
  }
}

export type Rows = Record<string, Record<string, unknown>[]>;

export function readRows(path: string): Rows {
  const db = new Database(path, { readonly: true, fileMustExist: true });
  try {
    const tables = db
      .prepare(
        "select name from sqlite_master where type='table' order by name",
      )
      .all() as { name: string }[];
    return Object.fromEntries(
      tables.map(({ name }) => [
        name,
        db.prepare(`select * from "${name}"`).all() as Record<
          string,
          unknown
        >[],
      ]),
    );
  } finally {
    db.close();
  }
}

export function comparable(before: Rows, after: Rows): Rows {
  return Object.fromEntries(
    Object.entries(before).map(([table, rows]) => {
      const columns = Object.keys(rows[0] ?? {});
      const kept = (after[table] ?? [])
        .filter((row) => {
          const id = { app_metadata: "key", sqlite_sequence: "name" }[table];
          return !id || rows.some((earlier) => earlier[id] === row[id]);
        })
        .map((row) =>
          Object.fromEntries(columns.map((column) => [column, row[column]])),
        )
        .map((row) =>
          table === "app_metadata" && row.key === "schema_version"
            ? rows.find((earlier) => earlier.key === "schema_version")!
            : row,
        );
      return [table, kept];
    }),
  );
}

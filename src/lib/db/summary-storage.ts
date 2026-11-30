import { createHash, randomUUID } from "node:crypto";
import { getDatabase } from "./connection";
import { getTrainerProfile } from "./profile-repository";
import { safeFailureDiagnostic } from "../diagnostics/provider-failure";
import {
  LocalFailure,
  localException,
  noteLocalFailure,
} from "../diagnostics/local-failure";
import {
  summarySourceRestricted,
  restrictSummaryInputs,
} from "./summary-privacy";
import type { DensifyStorage } from "../memory/summary-densify";
import { readSummaryImportBatch, publishSummaryImport } from "./summary-import";
import {
  readSummaryRebuildBatch,
  stageSummaryRebuild,
  interruptSummaryRebuild,
} from "./summary-rebuild";
import {
  characters,
  scalarText,
  summaryCap,
  emptySummary,
  validSummaryValue,
  validSummaryDiagnostic,
  summaryPolicyIdentity,
  summaryModelAvailable,
  summaryPriceBasis,
  SUMMARY_PATCH_REJECTIONS,
  SUMMARY_DEBOUNCE_MS,
  SUMMARY_PRICE_BASIS,
  type SummaryBatch,
  type SummarySource,
  type SummaryStatus,
  type SummaryStorage,
  type SummaryValue,
  type ManualPreference,
  type SummaryVersion,
} from "../memory/summary-policy";

type State = {
  format_version: number;
  revision: number;
  frontier: number;
  payload: string;
  checksum: string;
  privacy_generation: number;
  published_at: number | null;
};
type Control = {
  enabled: number;
  coverage_lost: number;
  configured_enabled: number;
  model: string;
  cap: number;
  generation: number;
  manual_revision: number;
  cutoff: number;
  job_id: string | null;
  lease_until: number;
  pending_since: number | null;
  last_started: number;
  retry_at: number;
  failures: number;
  reason: string | null;
  day: string;
};
const EMPTY = JSON.stringify(emptySummary());
function state(): State {
  return getDatabase()
    .prepare("select * from summary_state where id=1")
    .get() as State;
}
function control(): Control {
  return getDatabase()
    .prepare("select * from summary_control where id=1")
    .get() as Control;
}
function hash(
  row: Pick<State, "revision" | "frontier" | "privacy_generation" | "payload">,
): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        row.revision,
        row.frontier,
        row.privacy_generation,
        row.payload,
      ]),
    )
    .digest("hex");
}
function currentValue(row: State, cap: number): SummaryValue {
  summaryCap(cap); // Configuration validity is independent of generated text size.
  if (row.format_version !== 2)
    throw new LocalFailure(
      "summary_unknown_version",
      "Saved summary format is not supported by this build.",
    );
  const checkpoint = (
    getDatabase()
      .prepare(
        "select coalesce(max(event_seq),0) as n from summary_disposition",
      )
      .get() as { n: number }
  ).n;
  const privacy = (
    getDatabase()
      .prepare(
        "select memory_generation as n from conversation_history_control where id=1",
      )
      .get() as { n: number }
  ).n;
  const requireIntegrity = (valid: boolean, rule: string) => {
    if (!valid) throw new LocalFailure("summary_corrupt", rule);
  };
  requireIntegrity(
    Number.isSafeInteger(row.revision) && row.revision >= 0,
    "Saved summary revision is invalid.",
  );
  requireIntegrity(
    Number.isSafeInteger(row.frontier) &&
      row.frontier >= 0 &&
      row.frontier === checkpoint,
    "Saved summary checkpoint does not match its disposition history.",
  );
  requireIntegrity(
    row.privacy_generation === privacy,
    "Saved summary privacy version does not match conversation history.",
  );
  if (!row.checksum && row.payload === EMPTY) return emptySummary();
  requireIntegrity(
    row.payload.length <= 1024 * 1024,
    "Saved summary exceeds its storage limit.",
  );
  requireIntegrity(
    row.checksum === hash(row),
    "Saved summary checksum does not match.",
  );
  let value: unknown;
  try {
    value = JSON.parse(row.payload);
  } catch (error) {
    throw new LocalFailure(
      "summary_corrupt",
      "Saved summary is not valid JSON.",
      error,
    );
  }
  if (validSummaryValue(value)) return value;
  throw new LocalFailure(
    "summary_corrupt",
    "Saved summary does not match the supported document shape.",
  );
}
function sources(frontier: number, upper?: number): SummarySource[] {
  const c = control();
  const rows = getDatabase()
    .prepare(
      `with batch as (
        select e.event_seq as eventSeq,t.turn_id as turnId,t.admission_seq as admissionSeq,t.source_version as version,t.user_id,t.conversation_id,
        case when t.summary_eligible=1 and t.status='completed' and t.admission_seq>? and not exists(select 1 from summary_suppression s where s.source_id=t.turn_id||':'||t.source_version) then 1 else 0 end as eligible
        from conversation_completion e join conversation_turn t on t.turn_id=e.turn_id
        where e.event_seq>? and e.event_seq<=? order by e.event_seq limit 20
      )
      select b.eventSeq,b.turnId,b.admissionSeq,b.version,b.eligible,b.user_id as messageId,u.created_at as createdAt,
        (select p.user_id from conversation_turn p where p.conversation_id=b.conversation_id and p.admission_seq<b.admissionSeq and p.status='completed' order by p.admission_seq desc limit 1) as contextUserMessageId,
        (select p.turn_id||':'||p.source_version from conversation_turn p where p.conversation_id=b.conversation_id and p.admission_seq<b.admissionSeq and p.status='completed' order by p.admission_seq desc limit 1) as contextSourceId,
        (select m.created_at from conversation_turn p join message m on m.id=p.assistant_id where p.conversation_id=b.conversation_id and p.admission_seq<b.admissionSeq and p.status='completed' order by p.admission_seq desc limit 1) as referentCreatedAt,
        case when b.eligible=1 then u.content else null end as user,
        case when b.eligible=1 then
          (select case when p.summary_eligible=1 and p.admission_seq>(select cutoff from summary_control where id=1) and not exists(select 1 from summary_suppression x where x.source_id=p.turn_id||':'||p.source_version) then m.content else null end from conversation_turn p join message m on m.id=p.assistant_id where p.conversation_id=b.conversation_id and p.admission_seq<b.admissionSeq and p.status='completed' order by p.admission_seq desc limit 1) else null end as referent
      from batch b left join message u on u.id=b.user_id order by b.eventSeq`,
    )
    .all(c.cutoff, frontier, upper ?? Number.MAX_SAFE_INTEGER) as Array<
    Omit<SummarySource, "eligible"> & {
      turnId: string;
      eligible: number;
      messageId: string;
      contextUserMessageId: string | null;
      contextSourceId: string;
    }
  >;
  return rows.map((row) => {
    const eligible =
      Boolean(row.eligible) &&
      !summarySourceRestricted(`${row.turnId}:${row.version}`, row.messageId);
    const referent =
      eligible &&
      row.contextUserMessageId &&
      !summarySourceRestricted(row.contextSourceId, row.contextUserMessageId)
        ? row.referent
        : null;
    return {
      eventSeq: row.eventSeq,
      sourceId: `${row.turnId}:${row.version}`,
      admissionSeq: row.admissionSeq,
      version: row.version,
      eligible,
      user: eligible ? row.user : null,
      referent,
      identity: {
        messageId: row.messageId,
        contextUserMessageId: row.contextUserMessageId,
      },
      ...(eligible ? { createdAt: row.createdAt } : {}),
      ...(referent ? { referentCreatedAt: row.referentCreatedAt } : {}),
    };
  });
}
function pending(frontier: number): number {
  return (
    getDatabase()
      .prepare(
        "select count(*) as n from conversation_completion where event_seq>?",
      )
      .get(frontier) as { n: number }
  ).n;
}
function sameSources(batch: SummaryBatch): boolean {
  try {
    const current = batch.rebuild
      ? readSummaryRebuildBatch(batch.rebuild)?.sources.slice(
          0,
          batch.sources.length,
        )
      : batch.import
        ? readSummaryImportBatch(batch.import)?.sources.slice(
            0,
            batch.sources.length,
          )
        : sources(batch.frontier, batch.upper);
    return JSON.stringify(current) === JSON.stringify(batch.sources);
  } catch {
    return false;
  }
}
function current(batch: SummaryBatch, now: number): boolean {
  const c = control(),
    s = state();
  try {
    currentValue(s, c.cap);
  } catch {
    return false;
  }
  return (
    c.enabled === 1 &&
    (batch.profile === undefined ||
      JSON.stringify(batch.profile) === JSON.stringify(getTrainerProfile())) &&
    c.job_id === batch.jobId &&
    c.lease_until > now &&
    c.generation === batch.controlGeneration &&
    c.manual_revision === batch.manualRevision &&
    s.privacy_generation === batch.privacyGeneration &&
    s.revision === batch.revision &&
    s.frontier === batch.frontier &&
    (batch.manualRewrite
      ? currentValue(s, c.cap).text === batch.previous.text
      : sameSources(batch))
  );
}
function spend(now: number) {
  const c = control();
  const date = new Date(now);
  const today = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  const day = today > c.day ? today : c.day;
  return {
    day,
    ...((getDatabase()
      .prepare(
        "select attempts,reserved_usd as usd from summary_spend where day=?",
      )
      .get(day) as { attempts: number; usd: number } | undefined) ?? {
      attempts: 0,
      usd: 0,
    }),
  };
}

function summaryCostObservations(day: string) {
  // Aggregate in SQLite rather than materializing an ever-growing attempt log
  // on every passive status read. Malformed/partial historical usage stays unknown.
  return getDatabase()
    .prepare(
      `with counters as (
    select reserved_usd,spend_day,price_basis,
      case when json_valid(usage_json) then json_extract(usage_json,'$.input') end as input,
      case when json_valid(usage_json) then json_extract(usage_json,'$.output') end as output,
      case when json_valid(usage_json) then json_type(usage_json,'$.input') end as inputKind,
      case when json_valid(usage_json) then json_type(usage_json,'$.output') end as outputKind
    from summary_attempt where reserved=1
  ), observations as (
    select *,coalesce(inputKind='integer' and input between 0 and 9007199254740991
      and outputKind='integer' and output between 0 and 9007199254740991,0) as known from counters
  ) select
    coalesce(sum(case when known and price_basis=? and spend_day=? then (input*0.1+output*0.5)/1000000 else 0 end),0) as estimatedUsdToday,
    coalesce(sum(case when not known or price_basis is not ? then coalesce(reserved_usd,0) else 0 end),0) as unknownReservedUsd,
    coalesce(sum(case when not known or price_basis is not ? then 1 else 0 end),0) as unpricedAttempts
  from observations`,
    )
    .get(
      SUMMARY_PRICE_BASIS,
      day,
      SUMMARY_PRICE_BASIS,
      SUMMARY_PRICE_BASIS,
    ) as {
    estimatedUsdToday: number;
    unknownReservedUsd: number;
    unpricedAttempts: number;
  };
}

/** One relevant attempt only; old/configuration-unrelated history is not current failure. */
function currentProviderFailure(c: Control, s: State) {
  if (!c.reason || c.job_id || !c.enabled || !summaryModelAvailable(c.model))
    return undefined;
  const row = getDatabase()
    .prepare(
      `select outcome,prior_revision,privacy_generation,
    case when length(usage_json)<=8192 then usage_json end as metadata
    from summary_attempt where control_generation=? and policy_identity=?
    order by started_at desc,rowid desc limit 1`,
    )
    .get(c.generation, summaryPolicyIdentity(c.model)) as
    | {
        outcome: string;
        prior_revision: number;
        privacy_generation: number;
        metadata: string | null;
      }
    | undefined;
  if (
    !row ||
    row.outcome !== c.reason ||
    row.prior_revision !== s.revision ||
    row.privacy_generation !== s.privacy_generation ||
    !row.metadata
  )
    return undefined;
  try {
    const value: unknown = JSON.parse(row.metadata);
    return value && typeof value === "object" && !Array.isArray(value)
      ? safeFailureDiagnostic(
          (value as Record<string, unknown>).providerFailure,
        )
      : undefined;
  } catch {
    return undefined;
  }
}

function assertVersion(expected: SummaryVersion): void {
  if (JSON.stringify(expected) !== JSON.stringify(summaryStorage.version()))
    throw new Error("summary_stale_action");
}
function writeValue(value: SummaryValue, now: number): void {
  const s = state();
  const next = {
    ...s,
    revision: s.revision + 1,
    payload: JSON.stringify(value),
  };
  // Match the existing serialized read envelope, independently of the target.
  if (next.payload.length > 1024 * 1024)
    throw new Error("summary_input_capacity");
  getDatabase()
    .prepare(
      "update summary_state set revision=?,payload=?,checksum=?,published_at=? where id=1",
    )
    .run(next.revision, next.payload, hash(next), now);
}
// Bounded local debugging history: never an input to chat, generation, import
// or rebuild. Rows are written only inside the committing writer transaction.
const DEBUG_REVISIONS = 50;
type DebugRecord = {
  kind:
    | "routine"
    | "import"
    | "rebuild"
    | "densify"
    | "manual-edit"
    | "preference-change";
  model: string | null;
  domain:
    "completion-events" | "import-selection" | "reviewed-history" | "none";
  first?: number | null;
  last?: number | null;
  count: number;
  /** Committed generated text; null when this revision did not change it. */
  text: string | null;
};
function recordDebugRevision(
  parent: number,
  now: number,
  record: DebugRecord,
): void {
  const db = getDatabase(),
    s = state(),
    c = control();
  const memory = (
    db
      .prepare(
        "select memory_generation as n from conversation_history_control where id=1",
      )
      .get() as { n: number }
  ).n;
  db.prepare(
    "insert into summary_debug_revision(revision,parent_revision,recorded_at,kind,model,memory_generation,control_generation,source_domain,source_first,source_last,source_count,payload) values(?,?,?,?,?,?,?,?,?,?,?,?)",
  ).run(
    s.revision,
    parent,
    now,
    record.kind,
    record.model || null,
    memory,
    c.generation,
    record.domain,
    record.first ?? null,
    record.last ?? null,
    record.count,
    record.text,
  );
  db.prepare(
    "delete from summary_debug_revision where revision<=(select revision from summary_debug_revision order by revision desc limit 1 offset ?)",
  ).run(DEBUG_REVISIONS);
}
function purgeDebugPayloads(now: number): void {
  getDatabase()
    .prepare(
      "update summary_debug_revision set payload=null,purged_at=? where payload is not null",
    )
    .run(now);
}
/** Preference text is never archived; generated text is unchanged. */
function writePreferenceRevision(now: number): void {
  const parent = state().revision;
  writeValue(currentValue(state(), control().cap), now);
  recordDebugRevision(parent, now, {
    kind: "preference-change",
    model: null,
    domain: "none",
    count: 0,
    text: null,
  });
}
function invalidateManualJobs(now: number): void {
  getDatabase()
    .prepare(
      "update summary_control set manual_revision=manual_revision+1,job_id=null,lease_until=0,reason=null where id=1",
    )
    .run();
  getDatabase()
    .prepare(
      "update summary_attempt set outcome='superseded',finished_at=? where outcome='admitted'",
    )
    .run(now);
}
function preferences(): ManualPreference[] {
  const rows = getDatabase()
    .prepare("select id,text from summary_preference order by id")
    .all() as ManualPreference[];
  if (
    rows.some(
      (row) =>
        typeof row.id !== "string" ||
        !/^[a-zA-Z0-9_-]{1,80}$/.test(row.id) ||
        typeof row.text !== "string" ||
        !row.text.trim() ||
        scalarText(row.text) !== row.text,
    )
  )
    throw new Error("summary_preferences_corrupt");
  return rows;
}

// Completion notification only records pending age; no provider or timer in SQL.
export function noteSummaryActivity(now: number): void {
  getDatabase()
    .prepare(
      "update summary_control set pending_since=coalesce(pending_since,?) where id=1 and enabled=1",
    )
    .run(now);
}

function assertDensifyIdle(): void {
  const db = getDatabase();
  if (
    control().job_id ||
    db.prepare("select 1 from summary_rebuild where state='active'").get() ||
    db
      .prepare(
        "select 1 from summary_import where state in ('active','paused','review-required')",
      )
      .get()
  )
    throw new Error("summary_densify_busy");
}
export function summaryDensifyAvailable(): boolean {
  const c = control();
  try {
    assertDensifyIdle();
    return c.enabled === 1 && !!currentValue(state(), c.cap).text.trim();
  } catch {
    return false;
  }
}
export const summaryDensifyStorage: DensifyStorage = {
  admit(id, expected, now, model) {
    return getDatabase().transaction(() => {
      assertVersion(expected);
      assertDensifyIdle();
      if (!summaryDensifyAvailable())
        throw new Error("summary_densify_unavailable");
      const c = control(),
        s = state();
      const jobId = `densify_${id}`;
      // Unique durable identity refuses replay even after process restart.
      getDatabase()
        .prepare(
          "insert into summary_attempt(job_id,started_at,outcome,reserved,policy_identity,source_ids_json,upper_event,prior_revision,privacy_generation,control_generation) values(?,?,'admitted',0,?,'[]',?,?,?,?)",
        )
        .run(
          jobId,
          now,
          `${summaryPolicyIdentity(model ?? c.model)}/manual-densify`,
          s.frontier,
          s.revision,
          s.privacy_generation,
          c.generation,
        );
      getDatabase()
        .prepare("update summary_control set job_id=?,lease_until=? where id=1")
        .run(jobId, now + 30000);
      return {
        jobId,
        manualRewrite: true as const,
        manualModel: model ?? c.model,
        revision: s.revision,
        privacyGeneration: s.privacy_generation,
        controlGeneration: c.generation,
        manualRevision: c.manual_revision,
        frontier: s.frontier,
        upper: s.frontier,
        cap: c.cap,
        previous: currentValue(s, c.cap),
        sources: [],
      };
    })();
  },
  current(batch) {
    const c = control(),
      s = state();
    try {
      return (
        c.enabled === 1 &&
        c.generation === batch.controlGeneration &&
        c.manual_revision === batch.manualRevision &&
        s.privacy_generation === batch.privacyGeneration &&
        s.revision === batch.revision &&
        currentValue(s, c.cap).text === batch.previous.text
      );
    } catch {
      return false;
    }
  },
  reserve: (batch, now) => summaryStorage.reserve(batch, now),
  heartbeat: (batch, now) => summaryStorage.heartbeat(batch, now),
  usage: (batch, usage) => summaryStorage.usage(batch, usage),
  settle(batch, outcome, now) {
    getDatabase().transaction(() => {
      getDatabase()
        .prepare(
          "update summary_attempt set outcome=?,finished_at=? where job_id=? and outcome in ('admitted','densify_previewed')",
        )
        .run(outcome, now, batch.jobId);
      // Do not change routine failures/retry/frontier or any newer writer.
      getDatabase()
        .prepare(
          "update summary_control set job_id=null,lease_until=0 where id=1 and job_id=?",
        )
        .run(batch.jobId);
    })();
  },
  accept(batch, value, now) {
    getDatabase().transaction(() => {
      assertDensifyIdle();
      if (
        !batch.manualRewrite ||
        !summaryDensifyStorage.current(batch) ||
        !validSummaryValue(value) ||
        !value.text.trim() ||
        characters(value.text) >= characters(batch.previous.text)
      )
        throw new Error("summary_stale_action");
      const attempt = getDatabase()
        .prepare("select outcome from summary_attempt where job_id=?")
        .get(batch.jobId) as { outcome: string } | undefined;
      if (attempt?.outcome !== "densify_previewed")
        throw new Error("summary_densify_unavailable");
      preferences();
      writeValue(value, now);
      recordDebugRevision(batch.revision, now, {
        kind: "densify",
        model: batch.manualModel ?? null,
        domain: "none",
        count: 0,
        text: value.text,
      });
      getDatabase()
        .prepare(
          "update summary_attempt set outcome='densify_accepted' where job_id=?",
        )
        .run(batch.jobId);
    })();
  },
};

export const summaryStorage: SummaryStorage = {
  inspect() {
    return currentValue(state(), control().cap);
  },
  version() {
    const s = state(),
      c = control();
    currentValue(s, c.cap);
    return {
      revision: s.revision,
      privacy: s.privacy_generation,
      control: c.generation,
      manual: c.manual_revision,
    };
  },
  preferences,
  editSummary(expected, text, now) {
    getDatabase().transaction(() => {
      assertVersion(expected);
      const value: SummaryValue = { version: 2, text: scalarText(text) };
      if (!validSummaryValue(value)) throw new Error("summary_invalid_text");
      invalidateManualJobs(now);
      const parent = state().revision;
      writeValue(value, now);
      // A direct replacement keeps only its own new committed text.
      purgeDebugPayloads(now);
      recordDebugRevision(parent, now, {
        kind: "manual-edit",
        model: null,
        domain: "none",
        count: 0,
        text: value.text,
      });
    })();
  },
  edit(expected, id, text, now) {
    getDatabase().transaction(() => {
      assertVersion(expected);
      const current = preferences();
      if (id !== null && !current.some((row) => row.id === id))
        throw new Error("summary_preference_unavailable");
      text = scalarText(text).trim();
      if (!text) throw new Error("summary_invalid_preference");
      getDatabase()
        .prepare(
          "insert into summary_preference(id,text) values(?,?) on conflict(id) do update set text=excluded.text",
        )
        .run(id ?? `manual_${randomUUID()}`, text);
      invalidateManualJobs(now);
      writePreferenceRevision(now);
    })();
  },
  forget(expected, id, now) {
    getDatabase().transaction(() => {
      assertVersion(expected);
      if (!preferences().some((row) => row.id === id))
        throw new Error("summary_preference_unavailable");
      getDatabase()
        .prepare("delete from summary_preference where id=?")
        .run(id);
      invalidateManualJobs(now);
      writePreferenceRevision(now);
    })();
  },
  revision() {
    const c = control(),
      s = state();
    if (
      !c.enabled ||
      !summaryModelAvailable(c.model) ||
      (s.published_at === null && preferences().length === 0)
    )
      return null;
    const value = summaryStorage.read();
    return {
      value,
      preferences: preferences(),
      stamp: {
        version: 1,
        revision: s.revision,
        privacyGeneration: s.privacy_generation,
        controlGeneration: c.generation,
        manualRevision: c.manual_revision,
        validUntil: null,
      },
    };
  },
  isGenerationCurrent(stamp) {
    const c = control(),
      s = state();
    try {
      currentValue(s, c.cap);
    } catch {
      return false;
    }
    // Ordinary publication is intentionally NOT an invalidation. A future pin
    // owner retains/seals its own immutable revision; this checks authority only.
    return (
      stamp.version === 1 &&
      c.enabled === 1 &&
      summaryModelAvailable(c.model) &&
      (stamp.validUntil === null || stamp.validUntil > Date.now()) &&
      s.privacy_generation === stamp.privacyGeneration &&
      c.generation === stamp.controlGeneration &&
      c.manual_revision === stamp.manualRevision
    );
  },
  configure(enabled, model, cap) {
    summaryCap(cap);
    const db = getDatabase();
    db.transaction(() => {
      const c = control();
      currentValue(state(), c.cap); // Never reset corrupt/newer state through configuration.
      if (
        c.configured_enabled === Number(enabled) &&
        c.model === model &&
        c.cap === cap
      )
        return;
      // A smaller drafting target preserves the complete valid publication.
      // Configuration generation still invalidates old in-flight authority.
      db.prepare(
        "update summary_control set enabled=?,configured_enabled=?,model=?,cap=?,generation=generation+1,job_id=null,lease_until=0 where id=1",
      ).run(Number(enabled), Number(enabled), model, cap);
      db.prepare(
        "update summary_attempt set outcome='interrupted' where outcome='admitted'",
      ).run();
    })();
  },
  read() {
    const c = control();
    if (!c.enabled || !summaryModelAvailable(c.model)) return emptySummary();
    return currentValue(state(), c.cap);
  },
  status(now) {
    const c = control(),
      s = state(),
      budget = spend(now),
      count = pending(s.frontier);
    let value = emptySummary(),
      reason = c.reason,
      result: SummaryStatus["state"],
      failureDetail: string | undefined;
    try {
      value = currentValue(s, c.cap);
      result =
        s.published_at === null ? "never-produced" : count ? "stale" : "fresh";
    } catch (error) {
      result = "unavailable";
      noteLocalFailure("Read saved summary", error);
      reason = error instanceof LocalFailure ? error.code : "summary_corrupt";
      const { code, errorClass } = localException(error);
      failureDetail =
        error instanceof LocalFailure
          ? error.rule
          : `Read saved summary failed (${code ?? errorClass}).`;
    }
    if (!c.enabled) result = "disabled";
    else if (!c.model) result = "unselected";
    else if (!summaryModelAvailable(c.model)) {
      result = "unavailable";
      reason = "summary_unsupported_model";
    } else if (reason) result = value.text ? "stale" : "unavailable";
    return {
      version: 1,
      state: result,
      reason,
      ...(failureDetail && (result === "unavailable" || result === "stale")
        ? { failureDetail }
        : {}),
      processing:
        !c.enabled || !summaryModelAvailable(c.model) || reason !== c.reason
          ? { state: "inactive" }
          : c.job_id
            ? { state: c.lease_until > now ? "running" : "parked" }
            : c.retry_at === Number.MAX_SAFE_INTEGER
              ? { state: "parked" }
              : c.retry_at > now
                ? { state: "delayed", retryAt: c.retry_at }
                : { state: "eligible" },
      ...(reason === c.reason
        ? { providerFailure: currentProviderFailure(c, s) }
        : {}),
      revision: s.revision,
      frontier: s.frontier,
      pending: count,
      items: value.text ? 1 : 0,
      characters: characters(value.text),
      cap: c.cap,
      publishedAt: s.published_at,
      enabled: Boolean(c.enabled),
      coverageLost: c.coverage_lost === 1,
      model: c.model,
      usedByChat: false,
      attemptsToday: budget.attempts,
      reservedUsdToday: budget.usd,
      ...summaryCostObservations(budget.day),
      priceBasis: summaryPriceBasis(c.model),
    };
  },
  admit(now, jobId) {
    const db = getDatabase();
    return db.transaction(() => {
      const c = control(),
        s = state();
      if (!c.enabled || !summaryModelAvailable(c.model) || c.retry_at > now)
        return null;
      const previous = currentValue(s, c.cap);
      if (c.job_id) {
        if (c.lease_until > now) return null;
        // A manual request is never routine backlog or a retry candidate.
        if (c.job_id.startsWith("densify_")) {
          db.prepare(
            "update summary_attempt set outcome='densify_unknown',finished_at=? where job_id=? and outcome='admitted'",
          ).run(now, c.job_id);
          db.prepare(
            "update summary_control set job_id=null,lease_until=0 where id=1",
          ).run();
          return null;
        }
        // An expired admitted provider effect is uncertain, never blind replay.
        const attempt = db
          .prepare("select reserved from summary_attempt where job_id=?")
          .get(c.job_id) as { reserved: number } | undefined;
        db.prepare(
          "update summary_attempt set outcome='interrupted' where job_id=? and outcome='admitted'",
        ).run(c.job_id);
        interruptSummaryRebuild("summary_interrupted");
        db.prepare(
          "update summary_control set job_id=null,lease_until=0,reason='summary_interrupted',retry_at=? where id=1",
        ).run(attempt?.reserved ? Number.MAX_SAFE_INTEGER : now + 300000);
        return null;
      }
      let rebuilt: ReturnType<typeof readSummaryRebuildBatch> = null;
      try {
        rebuilt = readSummaryRebuildBatch();
      } catch (error) {
        const changed =
          error instanceof Error &&
          error.message === "summary_rebuild_source_changed";
        if (changed) interruptSummaryRebuild("summary_rebuild_source_changed");
        db.prepare("update summary_control set reason=? where id=1").run(
          changed
            ? "summary_rebuild_review_required"
            : "summary_rebuild_unavailable",
        );
        return null;
      }
      let imported: ReturnType<typeof readSummaryImportBatch> = null;
      try {
        imported = rebuilt ? null : readSummaryImportBatch();
      } catch {
        db.prepare(
          "update summary_import set state='review-required' where state='active'",
        ).run();
        db.prepare(
          "update summary_control set reason='summary_import_review_required' where id=1",
        ).run();
        return null;
      }
      const batch =
        rebuilt?.sources ?? imported?.sources ?? sources(s.frontier);
      if (!batch.length) return null;
      const since = c.pending_since ?? now;
      db.prepare("update summary_control set pending_since=? where id=1").run(
        since,
      );
      // The native lifetime coalesces activity; storage independently bounds
      // dispatch even for concurrent explicit catch-up callers or clock rollback.
      if (
        now - c.last_started < SUMMARY_DEBOUNCE_MS ||
        now - since < SUMMARY_DEBOUNCE_MS
      )
        return null;
      db.prepare(
        "update summary_control set job_id=?,lease_until=?,last_started=? where id=1",
      ).run(jobId, now + 30000, now);
      db.prepare(
        "insert into summary_attempt(job_id,started_at,outcome,reserved,policy_identity,source_ids_json,upper_event,prior_revision,privacy_generation,control_generation) values(?,?,'admitted',0,?,?,?,?,?,?)",
      ).run(
        jobId,
        now,
        summaryPolicyIdentity(c.model),
        JSON.stringify(batch.map((source) => source.sourceId)),
        batch.at(-1)?.eventSeq ?? s.frontier,
        s.revision,
        s.privacy_generation,
        c.generation,
      );
      if (imported)
        db.prepare("update summary_attempt set import_id=? where job_id=?").run(
          imported.identity.id,
          jobId,
        );
      return {
        jobId,
        ...(imported ? { import: imported.identity } : {}),
        ...(rebuilt
          ? {
              rebuild: {
                ...rebuilt.identity,
                upperCompletion: rebuilt.upperCompletion,
              },
            }
          : {}),
        revision: s.revision,
        privacyGeneration: s.privacy_generation,
        controlGeneration: c.generation,
        manualRevision: c.manual_revision,
        frontier: s.frontier,
        upper: batch.at(-1)?.eventSeq ?? s.frontier,
        cap: c.cap,
        previous: rebuilt?.previous ?? previous,
        profile: getTrainerProfile(),
        sources: batch,
      };
    })();
  },
  reserve(batch, now) {
    const db = getDatabase();
    return db.transaction(() => {
      // Refuse obsolete callers requesting a secondary effect at runtime too.
      if (arguments.length !== 2 || !current(batch, now)) return false;
      const requestId = batch.jobId;
      const attempt = db
        .prepare("select reserved from summary_attempt where job_id=?")
        .get(requestId) as { reserved: number } | undefined;
      if (!attempt || attempt.reserved) return false;
      const budget = spend(now);
      // Admission history remains durable, but no app-imposed spending or
      // attempt cap/reservation. Historical monetary liabilities stay intact.
      db.prepare(
        "insert into summary_spend(day,attempts,reserved_usd) values(?,1,?) on conflict(day) do update set attempts=attempts+1,reserved_usd=reserved_usd+excluded.reserved_usd",
      ).run(budget.day, 0);
      db.prepare("update summary_control set day=? where id=1").run(budget.day);
      db.prepare(
        "update summary_attempt set reserved=1,reserved_usd=?,spend_day=?,price_basis=? where job_id=?",
      ).run(
        null,
        budget.day,
        summaryPriceBasis(batch.manualModel ?? control().model),
        requestId,
      );
      return true;
    })();
  },
  heartbeat(batch, now) {
    if (!current(batch, now)) return false;
    getDatabase()
      .prepare(
        "update summary_control set lease_until=? where id=1 and job_id=?",
      )
      .run(now + 30000, batch.jobId);
    return true;
  },
  publish(batch, candidate, now) {
    const db = getDatabase();
    return db.transaction(() => {
      const attempt = db
        .prepare("select outcome from summary_attempt where job_id=?")
        .get(batch.jobId) as { outcome: string } | undefined;
      if (attempt?.outcome === "committed" || attempt?.outcome === "staged")
        return true;
      if (
        batch.manualRewrite ||
        !current(batch, now) ||
        !validSummaryValue(candidate.value) ||
        candidate.dispositions.length !== batch.sources.length ||
        candidate.dispositions.some(
          (entry, index) =>
            entry.eventSeq !== batch.sources[index]?.eventSeq ||
            entry.sourceId !== batch.sources[index]?.sourceId,
        )
      )
        return false;
      // Preferences are independent: generation cannot rewrite them or count
      // their text toward the generated-summary-only drafting target.
      preferences();
      const value = candidate.value;
      // Refuse before staging/publication rather than creating unreadable state.
      if (JSON.stringify(value).length > 1024 * 1024)
        throw new Error("summary_input_capacity");
      const staged =
        batch.rebuild && !stageSummaryRebuild(batch, candidate, now);
      restrictSummaryInputs(batch.sources, candidate);
      if (staged) {
        db.prepare(
          "update summary_attempt set outcome='staged',finished_at=?,source_ids_json=? where job_id in (?,?) and outcome='admitted'",
        ).run(
          now,
          JSON.stringify(batch.sources.map((source) => source.sourceId)),
          batch.jobId,
          `${batch.jobId}:condense`,
        );
        db.prepare(
          "update summary_control set job_id=null,lease_until=0,retry_at=0,failures=0,reason=null where id=1",
        ).run();
        return true;
      }
      const payload = JSON.stringify(value);
      const next = {
        revision: batch.revision + 1,
        frontier: batch.rebuild
          ? batch.rebuild.upperCompletion
          : batch.import
            ? batch.frontier
            : batch.upper,
        privacy_generation: batch.privacyGeneration,
        payload,
      };
      if (batch.rebuild) {
        // The sealed full-pool inventory also accounted for excluded completions.
        // Advance routine coverage only in the final replacement transaction,
        // never by pretending an excluded event was exported or represented.
        const rows = db
          .prepare(
            "select e.event_seq,t.turn_id||':'||t.source_version as source_id from conversation_completion e join conversation_turn t on t.turn_id=e.turn_id where e.event_seq>? and e.event_seq<=? order by e.event_seq",
          )
          .all(batch.frontier, next.frontier) as {
          event_seq: number;
          source_id: string;
        }[];
        for (const row of rows)
          db.prepare(
            "insert into summary_disposition(event_seq,source_id,reason,revision) values(?,?,?,?)",
          ).run(
            row.event_seq,
            row.source_id,
            "reviewed-by-rebuild",
            next.revision,
          );
      } else if (batch.import)
        publishSummaryImport(batch.import, candidate.dispositions);
      else
        for (const item of candidate.dispositions)
          db.prepare(
            "insert into summary_disposition(event_seq,source_id,reason,revision) values(?,?,?,?)",
          ).run(item.eventSeq, item.sourceId, item.reason, next.revision);
      db.prepare(
        "update summary_state set revision=?,frontier=?,payload=?,checksum=?,published_at=? where id=1",
      ).run(next.revision, next.frontier, payload, hash(next), now);
      const model = control().model;
      recordDebugRevision(
        batch.revision,
        now,
        batch.rebuild
          ? {
              kind: "rebuild",
              model,
              domain: "reviewed-history",
              count: (
                db
                  .prepare(
                    "select position as n from summary_rebuild where id=?",
                  )
                  .get(batch.rebuild.id) as { n: number }
              ).n,
              text: value.text,
            }
          : batch.import
            ? {
                kind: "import",
                model,
                domain: "import-selection",
                count: candidate.dispositions.length,
                text: value.text,
              }
            : {
                kind: "routine",
                model,
                domain: "completion-events",
                first: batch.sources[0]?.eventSeq ?? null,
                last: batch.upper,
                count: batch.sources.length,
                text: value.text,
              },
      );
      // Only a completed explicit reviewed history update settles known loss.
      if (batch.rebuild)
        db.prepare(
          "update summary_control set coverage_lost=0 where id=1",
        ).run();
      db.prepare(
        "update summary_attempt set outcome='committed',finished_at=?,policy_identity=?,upper_event=?,source_ids_json=? where job_id in (?,?) and outcome='admitted'",
      ).run(
        now,
        summaryPolicyIdentity(control().model),
        batch.upper,
        JSON.stringify(batch.sources.map((source) => source.sourceId)),
        batch.jobId,
        `${batch.jobId}:condense`,
      );
      db.prepare(
        "update summary_control set job_id=null,lease_until=0,pending_since=case when exists(select 1 from conversation_completion where event_seq>?) then coalesce(pending_since,?) else null end,retry_at=0,failures=0,reason=null where id=1",
      ).run(next.frontier, now);
      return true;
    })();
  },
  usage(batch, usage, rejection, diagnostic) {
    if (
      (diagnostic !== undefined &&
        (rejection !== "value" || !validSummaryDiagnostic(diagnostic))) ||
      (rejection !== undefined &&
        !SUMMARY_PATCH_REJECTIONS.includes(rejection)) ||
      Object.values(usage).some(
        (value) =>
          value !== null && (!Number.isSafeInteger(value) || value < 0),
      )
    )
      throw new Error("summary_invalid_usage");
    getDatabase()
      .prepare(
        "update summary_attempt set usage_json=? where job_id=? and (outcome='admitted' or policy_identity like '%/manual-densify') and usage_json is null",
      )
      .run(
        JSON.stringify({
          ...usage,
          ...(rejection ? { rejection } : {}),
          ...(diagnostic ? { diagnostic } : {}),
        }),
        batch.jobId,
      );
  },
  fail(batch, reason, now, retryDelay, providerFailure) {
    const db = getDatabase();
    db.transaction(() => {
      if (batch.rebuild) interruptSummaryRebuild(reason, batch.rebuild.id);
      const safe = safeFailureDiagnostic(providerFailure);
      // json_set preserves actual usage/rejection/value metadata. Invalid old
      // envelopes remain untouched, never replaced with fabricated usage.
      const metadata = safe ? JSON.stringify(safe) : null;
      db.prepare(
        `update summary_attempt set outcome=?,finished_at=?,usage_json=
        case when ? is null then usage_json
          when usage_json is null then json_object('providerFailure',json(?))
          when json_valid(usage_json) then case when json_type(usage_json)='object'
            then json_set(usage_json,'$.providerFailure',json(?)) else usage_json end
          else usage_json end
        where job_id in (?,?) and outcome='admitted'`,
      ).run(
        reason,
        now,
        metadata,
        metadata,
        metadata,
        batch.jobId,
        `${batch.jobId}:condense`,
      );
      const c = control();
      if (c.job_id !== batch.jobId) return;
      const retryAt =
        retryDelay === undefined
          ? Number.MAX_SAFE_INTEGER
          : now + (c.failures === 0 ? retryDelay : 300000);
      db.prepare(
        "update summary_control set job_id=null,lease_until=0,failures=failures+1,reason=?,retry_at=? where id=1",
      ).run(reason, retryAt);
    })();
  },
  control(action, now) {
    const db = getDatabase();
    db.transaction(() => {
      const c = control();
      currentValue(state(), c.cap);
      if (
        action === "enable" &&
        (!c.configured_enabled || !summaryModelAvailable(c.model))
      )
        throw new Error("summary_not_configured");
      if (action === "retry") {
        db.prepare(
          "update summary_control set reason=null,retry_at=0 where id=1",
        ).run();
        return;
      }
      db.prepare(
        "update summary_control set generation=generation+1,job_id=null,lease_until=0 where id=1",
      ).run();
      if (action === "disable" || action === "enable")
        db.prepare("update summary_control set enabled=? where id=1").run(
          Number(action === "enable"),
        );
      if (action === "clear") {
        db.prepare(
          "update summary_original_boundary set floor=max(floor,(select coalesce(max(rowid),0) from message)),clear_floor=max(clear_floor,(select coalesce(max(rowid),0) from message)) where id=1",
        ).run();
        db.prepare(
          "update summary_control set cutoff=(select coalesce(max(admission_seq),0) from conversation_turn),manual_revision=manual_revision+1,reason=null,retry_at=0 where id=1",
        ).run();
        db.prepare(
          "update summary_state set payload=?,checksum='',revision=revision+1,published_at=null where id=1",
        ).run(EMPTY);
        db.prepare("delete from summary_suppression").run();
        db.prepare("delete from summary_manual").run();
        db.prepare("delete from summary_preference").run();
        db.prepare(
          "update summary_control set coverage_lost=0 where id=1",
        ).run();
        db.prepare("delete from summary_debug_revision").run();
        db.prepare("delete from summary_debug_event").run();
      }
      db.prepare(
        "update summary_attempt set outcome='interrupted',finished_at=? where outcome='admitted'",
      ).run(now);
    })();
  },
};

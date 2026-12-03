export * from "../src/lib/db/activity-repository";
export * from "../src/lib/db/activity-detail-repository";
export * from "../src/lib/db/activity-read-model-repository";
export * from "../src/lib/db/app-metadata-repository";
export * from "../src/lib/db/athlete-baseline-repository";
export * from "../src/lib/db/body-metrics-repository";
export * from "../src/lib/db/daily-health-repository";
export * from "../src/lib/db/import-summary-repository";
export * from "../src/lib/db/profile-repository";
export * from "../src/lib/db/raw-payload-repository";
export * from "../src/lib/db/sync-state-repository";
export type {
  ActivityDashboardDetail,
  ActivityEffortCoverage,
} from "../src/lib/local-data/contracts";
export * from "../src/lib/db/connection";
export * from "../src/lib/db/conversation-repository";
export { clearConversationHistory } from "../src/lib/db/conversation-lifecycle";
export {
  clearChatAndProfile,
  clearGarminData,
} from "../src/lib/db/local-data-lifecycle";
export {
  DEFAULT_CONVERSATION_ID,
  safeConversationId,
  normalizeConversationTitle,
  initialConversationTitle,
} from "../src/lib/chat/conversation-policy";
export { verifyActivityReference } from "../src/lib/local-data/composition";

import { getDatabase } from "../src/lib/db/connection";

export function saveCheckpoint(key: string, value: string): void {
  getDatabase()
    .prepare(
      "insert into sync_checkpoint (key, value, updated_at) values (?, ?, ?) on conflict(key) do update set value=excluded.value, updated_at=excluded.updated_at",
    )
    .run(key, value, Date.now());
}

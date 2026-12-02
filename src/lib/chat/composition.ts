import { weekly } from "../weekly/composition";
import { notifySummaryActivity } from "../memory/summary-lifetime";
import { noteSummaryActivity } from "../db/summary-storage";
import { getOptionalEnv, withConfiguration, type AppEnv } from "../env";
import type { PreparedChatTurn } from "./turn";
import { fallbackLlmDebugTrace } from "@/lib/ai/debug-trace";
import { orchestrateTrainerChat } from "@/lib/ai/composition";
import { conversationHistory } from "@/lib/db/conversation-history";
import { createConversationCompactionGeneration } from "@/lib/ai/provider-generation";
import type { ChatGenerator } from "./ports";
import { selectedTrainerModel } from "@/lib/model-settings/composition";
import {
  appendChatMessage,
  claimConversationTitle,
  claimManualConversationTitle,
  conversationTitlePending,
  finishConversationTitle,
  getConversation,
  manualTitleCandidate,
  ensureConversation,
  listRecentChatMessages,
} from "@/lib/db/conversation-repository";
import {
  dataCounts,
  getGarminAthleteBaseline,
  getGarminBodyMetrics,
  listActivityDetailAvailability,
  listRecentActivities,
  listTrainerRecoveryPreview,
} from "@/lib/local-data/composition";
import {
  trainingPlanStatus,
  readCompleteTrainingPlan,
} from "@/lib/training-plan/composition";
import { readPlanningPreload } from "@/lib/ai/planning-preload";
import { trainerProfile } from "@/lib/profile/composition";
import { createChatContext } from "./context";
import { createChatTurns } from "./turn";
import { generateConversationTitle } from "./title-adapter";
import { noteLocalFailure } from "../diagnostics/local-failure";
import { liveTitleAttempts } from "./title-attempts";

const buildSystemContext = createChatContext({
  dataCounts,
  getGarminAthleteBaseline,
  getGarminBodyMetrics,
  getTrainerProfile: trainerProfile.read,
  listActivityDetailAvailability,
  listRecentActivities,
  listTrainerRecoveryPreview,
  trainingPlanStatus,
  now: () => new Date(),
  searchMemories: async () => [],
});

const turns = createChatTurns({
  history: conversationHistory,
  claimConversationTitle,
  finishConversationTitle,
  generateConversationTitle,
  conversationTitlePending,
  currentDate: () => new Date().toISOString().slice(0, 10),
  weeklyContext: weekly.context,
  planningPreload: (turn) =>
    readPlanningPreload(
      {
        now: () => new Date(),
        trainingPlan: readCompleteTrainingPlan,
        readWeek: weekly.read,
        readKpis: weekly.readKpis,
      },
      turn,
    ),
  appendChatMessage,
  ensureConversation,
  listRecentChatMessages,
  buildSystemContext,
  fallbackDebugTrace: fallbackLlmDebugTrace,
  selectGeneration: (assertCurrent) => {
    const {
      model,
      provider,
      modelName,
      conversationCount,
      conversationReplay,
      assertCurrent: providerCurrent,
    } = selectedTrainerModel(assertCurrent);
    const generate: ChatGenerator = ({
      executionLimit,
      conversation,
      assertCurrent,
      system,
      userRequest,
      weeklyTurn,
      planningPreload,
      turnContext,
      onStatus,
      debugTraceEnabled,
    }) =>
      orchestrateTrainerChat({
        model,
        ...(executionLimit ? { executionLimit } : {}),
        ...(conversation ? { conversation } : {}),
        ...(assertCurrent ? { assertCurrent } : {}),
        system,
        userRequest,
        weeklyTurn,
        planningPreload,
        turnContext,
        ...(onStatus ? { onStatus } : {}),
        debug: { enabled: debugTraceEnabled, provider, model: modelName },
      });
    generate.assertCurrent = providerCurrent;
    if (provider === "chatgpt") generate.replayReason = "subscription-replay";
    if (conversationCount || conversationReplay)
      generate.compaction = createConversationCompactionGeneration(
        model,
        conversationCount,
      );
    return generate;
  },
});

const admitted = new WeakMap<PreparedChatTurn["userRecord"], AppEnv>();
const admittedChecks = new WeakMap<
  PreparedChatTurn["userRecord"],
  () => void
>();
export const prepareChatTurn: typeof turns.prepareChatTurn = (...args) => {
  const env = getOptionalEnv();
  const prepared = withConfiguration(env, () => turns.prepareChatTurn(...args));
  admitted.set(prepared.userRecord, env);
  if (prepared.titleAdmitted) liveTitleAttempts().add(prepared.conversationId);
  return prepared;
};
export const generateChatTurn: typeof turns.generateChatTurn = (...args) =>
  withConfiguration(admitted.get(args[0].userRecord) ?? getOptionalEnv(), () =>
    turns.generateChatTurn(...args).then((answer) => {
      if (args[0].assertCurrent)
        admittedChecks.set(args[0].userRecord, args[0].assertCurrent);
      return answer;
    }),
  );
export const completeChatTurn: typeof turns.completeChatTurn = (...args) => {
  args[0].assertCurrent =
    admittedChecks.get(args[0].userRecord) ?? args[0].assertCurrent;
  return withConfiguration(
    admitted.get(args[0].userRecord) ?? getOptionalEnv(),
    () =>
      turns.completeChatTurn(...args).then((result) => {
        try {
          noteSummaryActivity(Date.now());
          notifySummaryActivity();
        } catch (error) {
          noteLocalFailure("Notify memory of committed chat answer", error);
        }
        return result;
      }),
  );
};
export const completeConversationTitle: typeof turns.completeConversationTitle =
  async (...args) => {
    const live = liveTitleAttempts();
    const id = args[0].conversationId;
    try {
      await withConfiguration(
        admitted.get(args[0].userRecord) ?? getOptionalEnv(),
        () => turns.completeConversationTitle(...args),
      );
    } finally {
      if (args[0].titleAdmitted) live.delete(id);
    }
  };

export type ManualTitleResult =
  | { status: "generated"; title: string }
  | { status: "unavailable" | "ineligible" | "busy" };

export async function generateConversationTitleNow(
  conversationId: string,
): Promise<ManualTitleResult> {
  const live = liveTitleAttempts();
  const candidate = manualTitleCandidate(conversationId);
  if (!candidate) return { status: "ineligible" };
  const id = candidate.message.conversationId;
  if (live.has(id)) return { status: "busy" };
  if (!claimManualConversationTitle(candidate)) return { status: "ineligible" };
  live.add(id);
  let title: string | null = null;
  try {
    title = await withConfiguration(getOptionalEnv(), () =>
      generateConversationTitle(candidate.message.content),
    );
  } finally {
    finishConversationTitle(candidate.message, title);
    live.delete(id);
  }
  const current = getConversation(id);
  return title && current && current.title !== candidate.excerpt
    ? { status: "generated", title: current.title }
    : { status: current ? "unavailable" : "ineligible" };
}

import {
  ensureConversation,
  listRecentChatMessages,
  createConversation,
  listConversations,
  getConversation,
  renameConversation,
  listChatMessagePage,
} from "@/lib/db/conversation-repository";
import {
  clearConversationHistory,
  deleteConversation,
} from "@/lib/db/conversation-lifecycle";
import {
  getAppMetadata,
  setAppMetadata,
} from "@/lib/db/app-metadata-repository";
import { isLlmDebugTraceEnabled } from "@/lib/env";

const selectionKey = "chat.active_conversation.v1";
import { createConversationUseCases } from "./conversations";
import { liveTitleAttempts } from "./title-attempts";
import { summaryConfiguration } from "@/lib/memory/summary-configuration";

function titleModelConfigured(): boolean {
  try {
    return Boolean(summaryConfiguration());
  } catch {
    return false;
  }
}

export const conversations = createConversationUseCases({
  createConversation: (input) => createConversation(input),
  listConversations: (limit) => {
    const titleModel = titleModelConfigured();
    return listConversations(limit).map((item) => ({
      ...item,
      ...(item.titlePending && !liveTitleAttempts().has(item.id)
        ? { titlePending: false }
        : {}),
      ...(item.titleExcerpt && !titleModel ? { titleExcerpt: false } : {}),
    }));
  },
  getConversation: (id) => getConversation(id),
  renameConversation: (id, title) => renameConversation(id, title),
  ensureConversation: (id) => ensureConversation(id),
  listRecentChatMessages: (id, limit) => listRecentChatMessages(id, limit),
  listChatMessagePage: (input) => listChatMessagePage(input),
  deleteConversation: (id) => deleteConversation(id),
  clearConversationHistory: (id) => clearConversationHistory(id),
  isDebugTraceEnabled: () => isLlmDebugTraceEnabled(),
  getSelection: () => getAppMetadata(selectionKey),
  setSelection: (id) => setAppMetadata(selectionKey, id ?? ""),
});

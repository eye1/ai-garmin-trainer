export type ChatProvider =
  "openai" | "deepseek" | "ollama" | "openrouter" | "anthropic" | "chatgpt";
export type ChatEntry = {
  id: string;
  provider: ChatProvider;
  modelId: string;
  registrationId?: string;
  displayName?: string;
};
export type ChatCatalog = {
  version: 1;
  entries: ChatEntry[];
  defaultEntryId: string | null;
};
export type ChatModelId = string;
type ModelOption = ChatEntry & {
  label: string;
  available: boolean;
  unavailableReason?: string;
};
export type ModelSettingsSnapshot = {
  version: 3;
  options: ModelOption[];
  selected: ChatModelId | null;
  status: "selected" | "unselected" | "unresolved";
  available: boolean;
  unavailableReason?: string;
};
export type ModelConfiguration = {
  catalog: ChatCatalog;
  compatibilityCatalog?: ChatCatalog | null;
  configured: Record<Exclude<ChatProvider, "chatgpt">, boolean> & {
    chatgpt?: boolean;
  };
  availableSubscriptionEntries?: string[];
  subscriptionLabels?: Record<string, string>;
};

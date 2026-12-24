import { acceptFailure } from "@/lib/diagnostics/accepted-failure";
import {
  validProgressCounters,
  type TrainerProgress,
} from "@/lib/ai/trainer-progress";
import {
  mergeConversationRename,
  savedTrainingPlan,
  shouldRefreshWeekly,
} from "./chat-rules";
import type { Dispatch, SetStateAction } from "react";
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import {
  type ChatMessage,
  type ChatPayload,
  type ConversationCreatePayload,
  type ConversationDeletePayload,
  type ConversationListPayload,
  type ConversationRenamePayload,
  type ConversationSummary,
  type Status,
} from "./contracts";
import { readJsonResponse } from "./transport";
import { useActiveConversation } from "../use-active-conversation";
import { chatChannelFailure, useChatChannel } from "./use-chat-channel";

type AnswerView = {
  row: ConversationSummary;
  running: boolean;
  unread: boolean;
  progress: TrainerProgress | null;
  messages: ChatMessage[];
  failure?: { text: string; message: string; cancelled: boolean };
  cancelError?: string;
};

function includeMessages(history: ChatMessage[], extra: ChatMessage[]) {
  const existing = new Set(history.map((message) => message.id));
  const user = extra.find((message) => message.role === "user");
  const userIndex = user
    ? history.findIndex((message) => message.id === user.id)
    : -1;
  const answerPersisted =
    userIndex >= 0 && history[userIndex + 1]?.role === "assistant";
  return [
    ...history,
    ...extra.filter(
      (message) =>
        !existing.has(message.id) &&
        !(answerPersisted && message.id.startsWith("streaming-assistant-")),
    ),
  ];
}

export function useChatFeature({
  setStatus,
  rememberTranscriptFollowIntent,
  forceNextScrollRef,
  transcriptRef,
  closeConversationMenu,
  runInBackground,
  loadMemories,
  loadTrainingPlan,
  loadWeekly,
  messageInputRef,
}: {
  setStatus: Dispatch<SetStateAction<Status>>;
  rememberTranscriptFollowIntent: () => void;
  forceNextScrollRef: RefObject<boolean>;
  transcriptRef: RefObject<HTMLDivElement | null>;
  closeConversationMenu: () => void;
  runInBackground: (work: Promise<unknown>) => void;
  loadMemories: (showStatus?: boolean) => Promise<void>;
  loadTrainingPlan: (
    trigger: "startup" | "manual" | "chat-save",
    showStatus?: boolean,
  ) => Promise<void>;
  loadWeekly?: () => Promise<void>;
  messageInputRef: RefObject<HTMLTextAreaElement | null>;
}) {
  const [message, setMessage] = useState("");

  const [historyMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [answers, setAnswers] = useState(() => new Map<string, AnswerView>());
  const runningRef = useRef(new Map<string, { cancel: () => Promise<void> }>());
  const channel = useChatChannel();

  function updateAnswer(
    id: string,
    update: (answer: AnswerView) => AnswerView,
  ) {
    setAnswers((items) => {
      const answer = items.get(id);
      if (!answer) return items;
      const next = new Map(items);
      next.set(id, update(answer));
      return next;
    });
  }

  const [conversationId, setConversationId] = useActiveConversation();
  const selectedIdRef = useRef(conversationId);
  const selectionRevisionRef = useRef(0);
  const selectionQueueRef = useRef(Promise.resolve());
  const listRequestRef = useRef(0);
  const deletedIdsRef = useRef(new Set<string>());
  const creatingRef = useRef(false);
  const mountedRef = useRef(true);
  const [selectionError, setSelectionError] = useState("");

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  function queueSelection<T>(work: () => Promise<T>): Promise<T> {
    const result = selectionQueueRef.current.then(work);
    selectionQueueRef.current = result.then(
      () => undefined,
      (error: unknown) => acceptFailure("caller-receives-failure", error),
    );
    return result;
  }

  function applySelection(id: string | null | undefined) {
    selectionRevisionRef.current++;
    setSelectionError("");
    if (id) updateAnswer(id, (answer) => ({ ...answer, unread: false }));
    if (selectedIdRef.current === id) return;
    selectedIdRef.current = id;
    chatHistoryRequestRef.current++;
    skipInitialHistoryRef.current = null;
    setConversationId(id);
    setChatMessages([]);
    setHistoryCursor(null);
    setIsHistoryLoading(false);
    forceNextScrollRef.current = true;
  }

  async function writeSelection(id: string) {
    const payload = await readJsonResponse<{ conversationId: string }>(
      await fetch("/api/conversations/selection", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ conversationId: id }),
      }),
    );
    if (payload.conversationId !== id)
      throw new Error("Selection was not saved");
  }

  async function resolveConversationSelection() {
    const revision = selectionRevisionRef.current;
    try {
      const payload = await queueSelection(async () =>
        readJsonResponse<{ conversationId: string | null }>(
          await fetch("/api/conversations/selection", { method: "GET" }),
        ),
      );
      if (!mountedRef.current || revision !== selectionRevisionRef.current)
        return;
      if (
        payload.conversationId !== null &&
        (typeof payload.conversationId !== "string" || !payload.conversationId)
      )
        throw new Error("Invalid selection response");
      applySelection(payload.conversationId);
    } catch {
      if (mountedRef.current && revision === selectionRevisionRef.current)
        setSelectionError(
          "Conversation selection could not be loaded. Retry selection or choose a saved chat.",
        );
    }
  }

  async function persistSelection(id: string) {
    const revision = selectionRevisionRef.current;
    try {
      await queueSelection(() => writeSelection(id));
      if (mountedRef.current && revision === selectionRevisionRef.current)
        setSelectionError("");
    } catch {
      if (mountedRef.current && revision === selectionRevisionRef.current)
        setSelectionError(
          "Conversation selection is not saved. Retry selection before relaunching.",
        );
    }
  }

  async function retryConversationSelection() {
    const id = selectedIdRef.current;
    if (id) await persistSelection(id);
    else await resolveConversationSelection();
  }

  const [conversations, setConversations] = useState<ConversationSummary[]>([]);

  const [historyCursor, setHistoryCursor] = useState<string | null>(null);

  const [isHistoryLoading, setIsHistoryLoading] = useState(false);

  const [renameTarget, setRenameTarget] = useState<Pick<
    ConversationSummary,
    "id" | "title"
  > | null>(null);

  const [renameTitle, setRenameTitle] = useState("");

  const [renameError, setRenameError] = useState("");

  const renameRevisionRef = useRef(0);
  const acknowledgedRenamesRef = useRef(
    new Map<string, { revision: number; title: string; updatedAt: string }>(),
  );

  const [isRenamingConversation, setIsRenamingConversation] = useState(false);

  const selectedAnswer = conversationId
    ? answers.get(conversationId)
    : undefined;
  const isChatLoading = selectedAnswer?.running ?? false;
  const chatMessages = useMemo(
    () =>
      selectedAnswer?.messages.length
        ? includeMessages(historyMessages, selectedAnswer.messages)
        : historyMessages,
    [historyMessages, selectedAnswer?.messages],
  );

  const [llmDebugTracesEnabled, setLlmDebugTracesEnabled] = useState(false);

  const chatHistoryRequestRef = useRef(0);
  const skipInitialHistoryRef = useRef<string | null>(null);

  const titleRefreshRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingTitlesRef = useRef(new Map<string, number>());

  useEffect(
    () => () => {
      if (titleRefreshRef.current) clearTimeout(titleRefreshRef.current);
    },
    [],
  );

  const renameInputRef = useRef<HTMLInputElement>(null);

  const renameReturnFocusRef = useRef<HTMLElement | null>(null);

  const activeConversation = useMemo(
    () => conversations.find((item) => item.id === conversationId) ?? null,
    [conversationId, conversations],
  );

  const debugTraceMessages = useMemo(
    () =>
      [...chatMessages].filter((item) => item.role === "assistant").reverse(),
    [chatMessages],
  );

  async function cancelChat() {
    const id = selectedIdRef.current;
    const turn = id ? runningRef.current.get(id) : undefined;
    if (!id || !turn) return;
    updateAnswer(id, (answer) => ({ ...answer, cancelError: undefined }));
    try {
      await turn.cancel();
    } catch (error) {
      if (runningRef.current.get(id) === turn)
        updateAnswer(id, (answer) => ({
          ...answer,
          cancelError: `Cancel failed: ${error instanceof Error ? error.message : "try again."}`,
        }));
    }
  }

  function conversationUrl(id: string, cursor?: string | null): string {
    const params = new URLSearchParams({ limit: "30" });
    if (cursor) params.set("cursor", cursor);
    return `/api/conversations/${encodeURIComponent(id)}?${params.toString()}`;
  }

  async function loadConversations(showStatus = true) {
    const request = ++listRequestRef.current;
    const renameRevision = renameRevisionRef.current;
    if (showStatus)
      setStatus({ kind: "busy", message: "Conversations: loading…" });
    try {
      const payload = await readJsonResponse<ConversationListPayload>(
        await fetch("/api/conversations", { method: "GET" }),
      );
      if (!mountedRef.current || request !== listRequestRef.current) return;
      const reconciled = (payload.conversations ?? [])
        .filter((item) => !deletedIdsRef.current.has(item.id))
        .map((item) => {
          const renamed = acknowledgedRenamesRef.current.get(item.id);
          return renamed && renamed.revision > renameRevision
            ? mergeConversationRename(item, renamed)
            : item;
        });
      setConversations(reconciled);
      if (showStatus)
        setStatus({
          kind: "ok",
          message: `Conversations: loaded ${payload.conversations?.length ?? 0} local conversations.`,
        });
      return reconciled;
    } catch (error) {
      if (
        showStatus &&
        mountedRef.current &&
        request === listRequestRef.current
      )
        setStatus({
          kind: "error",
          message: `Conversation list failed: ${error instanceof Error ? error.message : "unknown error"}`,
        });
    }
  }

  function refreshPendingTitle(id: string) {
    const pending = pendingTitlesRef.current;
    pending.set(id, 4);
    function schedule() {
      if (!mountedRef.current || titleRefreshRef.current || !pending.size)
        return;
      let remaining = 1;
      for (const count of pending.values())
        remaining = Math.max(remaining, count);
      const delays = [250, 750, 1500, 2500];
      titleRefreshRef.current = setTimeout(
        () => runInBackground(poll()),
        delays[4 - remaining],
      );
    }
    async function poll() {
      const checked = [...pending];
      const items = await loadConversations(false);
      titleRefreshRef.current = null;
      for (const [chat, remaining] of checked) {
        if (
          deletedIdsRef.current.has(chat) ||
          remaining <= 1 ||
          items?.find((item) => item.id === chat)?.titlePending === false
        )
          pending.delete(chat);
        else pending.set(chat, remaining - 1);
      }
      schedule();
    }
    schedule();
  }

  async function selectConversation(id: string) {
    if (deletedIdsRef.current.has(id)) return;
    applySelection(id);
    await persistSelection(id);
  }

  async function loadChatHistory(id: string) {
    if (!id || id !== selectedIdRef.current || deletedIdsRef.current.has(id))
      return;
    if (skipInitialHistoryRef.current === id) {
      skipInitialHistoryRef.current = null;
      return;
    }
    const requestId = chatHistoryRequestRef.current + 1;
    chatHistoryRequestRef.current = requestId;
    try {
      const response = await fetch(conversationUrl(id), { method: "GET" });
      if (!mountedRef.current || chatHistoryRequestRef.current !== requestId)
        return;
      if (response.status === 404) {
        applySelection(undefined);
        await resolveConversationSelection();
        await loadConversations(false);
        return;
      }
      const payload = await readJsonResponse<ChatPayload>(response);
      if (!mountedRef.current || chatHistoryRequestRef.current !== requestId)
        return;
      if (!Array.isArray(payload.messages))
        throw new Error("Invalid history response");
      const nextMessages = payload.messages ?? [];
      rememberTranscriptFollowIntent();
      setChatMessages((items) => includeMessages(nextMessages, items));
      setLlmDebugTracesEnabled(payload.llmDebugTracesEnabled === true);
      setHistoryCursor(payload.nextCursor ?? null);
      forceNextScrollRef.current = true;
    } catch (error) {
      if (mountedRef.current && chatHistoryRequestRef.current === requestId)
        setStatus({
          kind: "error",
          message: `Chat history failed: ${error instanceof Error ? error.message : "unknown error"}`,
        });
    }
  }

  async function loadOlderMessages() {
    if (!conversationId || !historyCursor || isHistoryLoading) return;
    const requestId = chatHistoryRequestRef.current;
    const transcript = transcriptRef.current;
    const previousHeight = transcript?.scrollHeight ?? 0;
    setIsHistoryLoading(true);
    try {
      const payload = await readJsonResponse<ChatPayload>(
        await fetch(conversationUrl(conversationId, historyCursor), {
          method: "GET",
        }),
      );
      if (!mountedRef.current || requestId !== chatHistoryRequestRef.current)
        return;
      const olderMessages = payload.messages ?? [];
      if (typeof payload.llmDebugTracesEnabled === "boolean")
        setLlmDebugTracesEnabled(payload.llmDebugTracesEnabled);
      setChatMessages((items) => [...olderMessages, ...items]);
      setHistoryCursor(payload.nextCursor ?? null);
      requestAnimationFrame(() => {
        const nextTranscript = transcriptRef.current;
        if (
          !mountedRef.current ||
          !nextTranscript ||
          requestId !== chatHistoryRequestRef.current
        )
          return;
        nextTranscript.scrollTop +=
          nextTranscript.scrollHeight - previousHeight;
      });
    } catch (error) {
      if (!mountedRef.current || requestId !== chatHistoryRequestRef.current)
        return;
      setStatus({
        kind: "error",
        message: `Older history failed: ${error instanceof Error ? error.message : "unknown error"}`,
      });
    } finally {
      if (mountedRef.current && requestId === chatHistoryRequestRef.current)
        setIsHistoryLoading(false);
    }
  }

  function closeConversationRenameDialog(restoreFocus = true) {
    setRenameTarget(null);
    setRenameTitle("");
    setRenameError("");
    setIsRenamingConversation(false);
    if (restoreFocus) renameReturnFocusRef.current?.focus();
    renameReturnFocusRef.current = null;
  }

  function cancelConversationRename() {
    if (isRenamingConversation) return;
    closeConversationRenameDialog();
  }

  function startConversationRename(
    target: Pick<ConversationSummary, "id" | "title">,
    trigger?: HTMLElement,
  ) {
    closeConversationMenu();
    if (isRenamingConversation) return;
    setRenameError("");
    renameReturnFocusRef.current =
      trigger ??
      [
        ...document.querySelectorAll<HTMLElement>(".conversation-menu-trigger"),
      ].find((item) => item.dataset.conversationMenuId === target.id) ??
      null;
    setRenameTarget(target);
    setRenameTitle(target.title);
  }

  async function saveConversationRename() {
    if (!renameTarget || isRenamingConversation) return;
    const nextTitle = renameTitle.trim();
    if (!nextTitle) {
      setStatus({
        kind: "error",
        message: "Conversation rename failed: enter a non-empty title.",
      });
      renameInputRef.current?.focus();
      return;
    }
    if (nextTitle === renameTarget.title) {
      closeConversationRenameDialog();
      setStatus({
        kind: "ok",
        message: "Conversation rename cancelled; title is unchanged.",
      });
      return;
    }
    setIsRenamingConversation(true);
    setRenameError("");
    setStatus({ kind: "busy", message: "Conversation: renaming…" });
    try {
      const payload = await readJsonResponse<ConversationRenamePayload>(
        await fetch(
          `/api/conversations/${encodeURIComponent(renameTarget.id)}`,
          {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ title: nextTitle }),
          },
        ),
      );
      const renamed = payload.conversation;
      renameRevisionRef.current += 1;
      acknowledgedRenamesRef.current.set(renamed.id, {
        revision: renameRevisionRef.current,
        title: renamed.title,
        updatedAt: renamed.updatedAt,
      });
      setConversations((items) =>
        items.map((item) =>
          item.id === renamed.id
            ? mergeConversationRename(item, renamed)
            : item,
        ),
      );
      closeConversationRenameDialog();
      setStatus({
        kind: "ok",
        message:
          "Conversation renamed locally. Messages, Garmin data, Profile, and saved memories stay unchanged.",
      });
    } catch (error) {
      setIsRenamingConversation(false);
      const message = `Conversation rename failed: ${error instanceof Error ? error.message : "unknown error"}`;
      setRenameError(message);
      setStatus({ kind: "error", message });
      renameInputRef.current?.focus();
    }
  }

  const [titleGeneration, setTitleGeneration] = useState<{
    id: string;
    state: "running" | "failed";
    message?: string;
  } | null>(null);

  async function generateConversationTitle(targetId: string) {
    if (titleGeneration?.state === "running") return;
    setTitleGeneration({ id: targetId, state: "running" });
    try {
      const payload = await readJsonResponse<{ title: string }>(
        await fetch(
          `/api/conversations/${encodeURIComponent(targetId)}/title`,
          { method: "POST" },
        ),
      );
      if (!mountedRef.current) return;
      setConversations((items) =>
        items.map((item) =>
          item.id === targetId
            ? { ...item, title: payload.title, titleExcerpt: false }
            : item,
        ),
      );
      setTitleGeneration(null);
      runInBackground(loadConversations(false));
    } catch {
      if (!mountedRef.current) return;
      setTitleGeneration({
        id: targetId,
        state: "failed",
        message: "Title unavailable right now. Try again later.",
      });
      runInBackground(loadConversations(false));
    }
  }

  async function deleteConversationById(targetId: string) {
    if (runningRef.current.has(targetId) || deletedIdsRef.current.has(targetId))
      return;
    deletedIdsRef.current.add(targetId);
    listRequestRef.current++;
    if (selectedIdRef.current === targetId) {
      chatHistoryRequestRef.current++;
      setIsHistoryLoading(false);
    }
    setStatus({ kind: "busy", message: "Conversation: deleting…" });
    try {
      await queueSelection(async () => {
        const payload = await readJsonResponse<ConversationDeletePayload>(
          await fetch(`/api/conversations/${encodeURIComponent(targetId)}`, {
            method: "DELETE",
          }),
        );
        if (!mountedRef.current) return;
        listRequestRef.current++;
        setAnswers((items) => {
          const next = new Map(items);
          next.delete(targetId);
          return next;
        });
        setConversations(
          (payload.conversations ?? []).filter(
            (item) => !deletedIdsRef.current.has(item.id),
          ),
        );
        if (selectedIdRef.current === targetId) {
          rememberTranscriptFollowIntent();
          applySelection(payload.nextConversationId);
          const replacementRevision = selectionRevisionRef.current;
          try {
            await writeSelection(payload.nextConversationId);
          } catch {
            if (
              mountedRef.current &&
              replacementRevision === selectionRevisionRef.current
            )
              setSelectionError(
                "Conversation deletion completed, but selection may not be saved. Retry selection.",
              );
            return;
          }
        }
        setStatus({
          kind: "ok",
          message: payload.deleted
            ? "Conversation deleted; a safe conversation is selected. Garmin data, Profile, and saved memories stay unchanged."
            : "Conversation was already absent; saved chats were refreshed.",
        });
      });
    } catch (error) {
      deletedIdsRef.current.delete(targetId);
      setStatus({
        kind: "error",
        message: `Conversation delete failed: ${error instanceof Error ? error.message : "unknown error"}`,
      });
    }
  }

  async function createConversation(firstSend = false) {
    if (creatingRef.current) return;
    creatingRef.current = true;
    let revision = ++selectionRevisionRef.current;
    setStatus({
      kind: "busy",
      message: "New chat: giving pending memory up to 8 seconds to catch up…",
    });
    try {
      const id = await queueSelection(async () => {
        const payload = await readJsonResponse<ConversationCreatePayload>(
          await fetch("/api/conversations", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ title: "New chat" }),
          }),
        );
        if (!payload.conversation?.id)
          throw new Error("Conversation was not created");
        if (!mountedRef.current || revision !== selectionRevisionRef.current)
          return;
        const id = payload.conversation.id;
        listRequestRef.current++;
        setConversations((items) => [
          payload.conversation,
          ...items.filter((item) => item.id !== id),
        ]);
        applySelection(id);
        if (firstSend) skipInitialHistoryRef.current = id;
        revision = selectionRevisionRef.current;
        await writeSelection(id);
        if (!mountedRef.current || revision !== selectionRevisionRef.current)
          return;
        setStatus({
          kind: "ok",
          message: `New chat created. Prior transcripts, Profile and Garmin data are preserved. ${payload.memoryNotice ?? "Inspect Memory for the actual selected snapshot and pending updates; later work requires explicit Refresh."}`,
        });
        return id;
      });
      if (!firstSend) await loadConversations(false);
      return id;
    } catch (error) {
      if (!mountedRef.current || revision !== selectionRevisionRef.current)
        return;
      setSelectionError(
        "New chat selection may not be saved. Retry selection.",
      );
      setStatus({
        kind: "error",
        message: `New chat failed: ${error instanceof Error ? error.message : "unknown error"}`,
      });
    } finally {
      creatingRef.current = false;
    }
  }

  async function startNewChat() {
    await createConversation();
  }

  function canSendToSelection(id: typeof conversationId) {
    return id !== undefined && (id !== null || !selectionError);
  }

  async function submitChat(text: string) {
    const trimmed = text.trim();
    let id = selectedIdRef.current;
    if (
      !trimmed ||
      (id && runningRef.current.has(id)) ||
      creatingRef.current ||
      !canSendToSelection(id)
    )
      return;
    const firstSend = id === null;
    if (firstSend) {
      id = await createConversation(true);
      if (id) runInBackground(loadConversations(false));
    }
    if (!id || id !== selectedIdRef.current || deletedIdsRef.current.has(id))
      return;
    await startAnswer(id, trimmed, firstSend);
  }

  async function startAnswer(
    id: string,
    trimmed: string,
    preserveNewDraft: boolean,
  ) {
    if (runningRef.current.has(id)) return;
    const turnId = crypto.randomUUID();
    const pendingId = `streaming-assistant-${turnId}`;
    const now = new Date().toISOString();
    const row = conversations.find((item) => item.id === id) ?? {
      id,
      title: "Trainer chat",
      updatedAt: now,
      createdAt: now,
    };
    const previous = answers.get(id);
    if (previous?.messages.length)
      setChatMessages((items) => includeMessages(items, previous.messages));
    setAnswers((items) =>
      new Map(items).set(id, {
        row,
        running: true,
        unread: false,
        messages: [],
        progress: { message: "Starting your request…" },
      }),
    );
    setMessage((draft) =>
      preserveNewDraft && draft.trim() !== trimmed ? draft : "",
    );
    forceNextScrollRef.current = true;
    let partial = "";
    const isCurrent = () =>
      mountedRef.current &&
      !deletedIdsRef.current.has(id) &&
      runningRef.current.get(id) === handle;

    function finish(assistant?: ChatMessage, failure?: AnswerView["failure"]) {
      if (!isCurrent()) return;
      runningRef.current.delete(id);
      const unread = selectedIdRef.current !== id && !failure?.cancelled;
      updateAnswer(id, (answer) => ({
        ...answer,
        running: false,
        progress: null,
        unread,
        failure,
        cancelError: undefined,
        messages: [
          ...answer.messages.filter((item) => item.id !== pendingId),
          ...(assistant ? [assistant] : []),
        ],
      }));
      runInBackground(loadConversations(false));
    }
    function fail(message: string, cancelled = false) {
      finish(undefined, { text: trimmed, message, cancelled });
    }
    const handle = channel.start(turnId, trimmed, {
      conversationId: id,
      disconnected: () => fail(chatChannelFailure()),
      event(event) {
        if (!isCurrent()) return;
        switch (event.type) {
          case "start":
            if (event.conversationId !== id) return;
            updateAnswer(id, (answer) => ({
              ...answer,
              messages: [event.userMessage],
            }));
            return;
          case "status":
            if (!partial)
              updateAnswer(id, (answer) => ({
                ...answer,
                progress: {
                  message: event.message,
                  counters: validProgressCounters(event.counters),
                },
              }));
            return;
          case "metadata":
            return;
          case "delta": {
            partial += event.textDelta;
            const content = partial;
            updateAnswer(id, (answer) => ({
              ...answer,
              progress: null,
              messages: [
                ...answer.messages.filter((item) => item.id !== pendingId),
                {
                  id: pendingId,
                  role: "assistant",
                  content,
                  createdAt: now,
                },
              ],
            }));
            return;
          }
          case "done": {
            if (event.conversationId !== id) return;
            finish(event.assistantMessage);
            if (selectedIdRef.current === id)
              setLlmDebugTracesEnabled(event.llmDebugTracesEnabled === true);
            const grounding = event.assistantMessage.grounding;
            runInBackground(loadMemories(false));
            if (savedTrainingPlan(grounding))
              runInBackground(loadTrainingPlan("chat-save", false));
            if (loadWeekly && shouldRefreshWeekly(grounding))
              runInBackground(loadWeekly());
            return;
          }
          case "error":
            fail(event.message, event.code === "aborted");
        }
      },
    });
    runningRef.current.set(id, handle);
    try {
      const { titlePending } = await handle.started;
      if (titlePending && mountedRef.current && !deletedIdsRef.current.has(id))
        refreshPendingTitle(id);
    } catch (error) {
      fail(
        error instanceof Error ? error.message : "The answer could not start.",
      );
    }
  }

  async function sendChat() {
    await submitChat(messageInputRef.current?.value ?? message);
  }

  const readingRows = new Set(conversations.map((item) => item.id));
  const trackedRows = [...answers.entries()].flatMap(([id, answer]) =>
    (answer.running || answer.unread) &&
    !readingRows.has(id) &&
    !deletedIdsRef.current.has(id)
      ? [answer.row]
      : [],
  );
  const conversationRows = [...trackedRows, ...conversations];
  if (
    conversationId &&
    !activeConversation &&
    !trackedRows.some((row) => row.id === conversationId)
  )
    conversationRows.unshift({
      id: conversationId,
      title: "Trainer chat",
      updatedAt: "",
      createdAt: "",
    });
  return {
    resolveConversationSelection,
    retryConversationSelection,
    selectionError,
    loadConversations,
    loadChatHistory,
    cancelConversationRename,
    conversationId,
    chatMessages,
    isChatLoading,
    canSendChat: canSendToSelection(conversationId) && !isChatLoading,
    chatPendingStatus: selectedAnswer?.progress ?? null,
    chatNotice: selectedAnswer?.cancelError ?? selectedAnswer?.failure?.message,
    chatNoticeCancelled:
      !selectedAnswer?.cancelError &&
      selectedAnswer?.failure?.cancelled === true,
    answerMarkers: new Map(
      [...answers].map(([id, answer]) => [
        id,
        { running: answer.running, unread: answer.unread },
      ]),
    ),
    renameTarget,
    renameInputRef,
    conversationRows,
    startNewChat,
    selectConversation,
    startConversationRename,
    deleteConversationById,
    generateConversationTitle,
    titleGeneration,
    saveConversationRename,
    renameTitle,
    renameError,
    setRenameTitle,
    isRenamingConversation,
    historyCursor,
    loadOlderMessages,
    isHistoryLoading,
    message,
    setMessage,
    sendChat,
    lastFailedMessage: selectedAnswer?.failure?.text ?? "",
    submitChat,
    cancelChat,
    llmDebugTracesEnabled,
    debugTraceMessages,
  };
}

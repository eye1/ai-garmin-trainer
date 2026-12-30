import type { Dispatch, SetStateAction } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Status } from "./contracts";
import type {
  SummaryCommand,
  SummaryRebuildInspection,
  SummaryRebuildSelection,
} from "@/lib/memory/summary-controls";
import type { DensifyReview } from "@/lib/memory/summary-densify";
import { JsonResponseError, readJsonResponse } from "./transport";
import { canDensifyWithModel } from "./memory-rules";
import {
  decodeMemoryInspection,
  validRebuildInspection,
  type SummaryInspection,
} from "./memory-inspection";

function memoryFailure(error: unknown): string {
  if (error instanceof JsonResponseError) return error.message;
  if (error instanceof TypeError)
    return "The local connection or response was interrupted.";
  return "The local operation did not return a usable result.";
}

const MEMORY_SUCCESS_NOTICE_MS = 6000;
const NO_NOTICE = { text: "", transient: false };
const INITIAL_NOTICE = {
  text: "Memory has not been inspected.",
  transient: false,
};
const CAVEAT_NOTICE_ACTIONS: ReadonlySet<string> = new Set(["retry", "enable"]);

export type MemoryAction = SummaryCommand extends infer C
  ? C extends SummaryCommand
    ? Omit<C, "version" | "expected">
    : never
  : never;

export function useMemoryFeature({
  setStatus,
  onChangeCommitted,
}: {
  setStatus: Dispatch<SetStateAction<Status>>;
  onChangeCommitted?: (conversationId: string | null) => Promise<void>;
}) {
  const [memory, setMemory] = useState<SummaryInspection | null>(null);
  const [summaryExpanded, setSummaryExpanded] = useState(false);
  const [memoryNotice, setMemoryNotice] = useState(INITIAL_NOTICE);
  const memoryMessage = memoryNotice.text;
  const setMemoryMessage = useCallback(
    (text: string, transient = false) =>
      setMemoryNotice((current) =>
        !transient && !current.transient && current.text === text
          ? current
          : { text, transient },
      ),
    [],
  );
  useEffect(() => {
    if (!memoryNotice.transient) return;
    const timer = setTimeout(
      () => setMemoryNotice(NO_NOTICE),
      MEMORY_SUCCESS_NOTICE_MS,
    );
    return () => clearTimeout(timer);
  }, [memoryNotice]);
  const [isMemoryLoading, setIsMemoryLoading] = useState(false);
  const [isMemoryReadUnavailable, setIsMemoryReadUnavailable] = useState(false);
  const reading = useRef<number | null>(null);
  const [pendingMemoryAction, setPendingMemoryAction] = useState<
    MemoryAction["action"] | null
  >(null);
  const [densifyReview, setDensifyReview] = useState<DensifyReview | null>(
    null,
  );
  const [densifyModel, setDensifyModel] = useState<string | undefined>();
  const densifyPending = useRef(false);
  const densifySequence = useRef(0);
  const settledDensifyId = useRef<string | null>(null);
  const applyDensifyReview = useCallback((review: DensifyReview) => {
    setDensifyReview(review);
    if (
      (review.state === "accepted" || review.state === "discarded") &&
      settledDensifyId.current !== review.id
    ) {
      settledDensifyId.current = review.id;
      setDensifyModel(undefined);
    }
  }, []);
  const currentInspection = useRef<SummaryInspection | null>(null);
  const editorOriginal = useRef("");
  const [editingMemoryId, setEditingMemoryId] = useState<string | null>(null);
  const [pendingMemoryDiscard, setPendingMemoryDiscard] = useState<
    (() => void) | null
  >(null);
  const [editingMemoryText, setEditingMemoryText] = useState("");
  const selected = useRef<string | null>(null);
  const sequence = useRef(0);
  const changing = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    const generation = sequence;
    return () => {
      mounted.current = false;
      generation.current++;
    };
  }, []);

  const loadMemories = useCallback(
    async (showStatus = true, conversationId?: string | null) => {
      if (!mounted.current) return;
      if (conversationId !== undefined && selected.current !== conversationId) {
        selected.current = conversationId;
        sequence.current++;
        if (currentInspection.current) {
          const global = { ...currentInspection.current, selectedChat: null };
          currentInspection.current = global;
          setMemory(global);
        }
      }
      if (changing.current) return;
      if (reading.current === sequence.current) return;
      const request = ++sequence.current;
      reading.current = request;
      setIsMemoryLoading(currentInspection.current === null);
      try {
        const query = new URLSearchParams({ view: "content" });
        if (selected.current) query.set("conversationId", selected.current);
        const body = await readJsonResponse<unknown>(
          await fetch(`/api/cross-chat-summary?${query}`, {
            cache: "no-store",
          }),
          true,
        );
        const result = decodeMemoryInspection(body);
        if (request !== sequence.current) return;
        const same =
          JSON.stringify(currentInspection.current) === JSON.stringify(result);
        if (!same) {
          currentInspection.current = result;
          setMemory(result);
        }
        if (result.densify?.review) applyDensifyReview(result.densify.review);
        setIsMemoryReadUnavailable(false);
        setMemoryMessage("");
        if (showStatus)
          setStatus({ kind: "ok", message: "Memory inspected locally." });
      } catch (error) {
        if (request !== sequence.current) return;
        setIsMemoryReadUnavailable(true);
        setMemoryMessage(
          `Connection lost or memory unavailable. ${memoryFailure(error)} Shown progress is last known; no update is repeated.`,
        );
        if (showStatus)
          setStatus({
            kind: "error",
            message: "Memory inspection unavailable.",
          });
      } finally {
        if (reading.current === request) reading.current = null;
        if (request === sequence.current) setIsMemoryLoading(changing.current);
      }
    },
    [setStatus, setMemoryMessage, applyDensifyReview],
  );
  const processing = memory?.processing?.state;
  const observeOrdinary =
    !!memory?.enabled &&
    memory.pending > 0 &&
    (processing === "eligible" ||
      processing === "running" ||
      processing === "delayed" ||
      (memory.reason === null &&
        ["never-produced", "stale", "fresh"].includes(memory.state)));
  useEffect(() => {
    if (
      !observeOrdinary &&
      memory?.rebuild?.operation?.state !== "active" &&
      !isMemoryReadUnavailable
    )
      return;
    const timer = setInterval(
      () => {
        loadMemories(false).catch(() => setIsMemoryReadUnavailable(true));
      },
      processing === "delayed" && !isMemoryReadUnavailable ? 30_000 : 2000,
    );
    return () => clearInterval(timer);
  }, [
    observeOrdinary,
    processing,
    memory?.rebuild?.operation?.state,
    isMemoryReadUnavailable,
    loadMemories,
  ]);
  async function reviewHistory(selection: SummaryRebuildSelection) {
    if (!memory || changing.current || isMemoryReadUnavailable) return;
    const request = ++sequence.current;
    changing.current = true;
    const before = memory;
    setIsMemoryLoading(true);
    try {
      const result = await readJsonResponse<{
        rebuild: SummaryRebuildInspection;
      }>(
        await fetch("/api/cross-chat-summary", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            version: 2,
            expected: before.expected,
            action: "rebuild-review",
            selection,
          }),
        }),
        true,
      );
      if (request !== sequence.current) return;
      if (!validRebuildInspection(result.rebuild))
        throw new Error("Unsupported review");
      const reviewed = { ...before, rebuild: result.rebuild };
      currentInspection.current = reviewed;
      setMemory(reviewed);
      setMemoryMessage("");
    } catch (error) {
      if (request !== sequence.current) return;
      currentInspection.current = null;
      setMemory(null);
      setMemoryMessage(
        `History review failed; nothing was started. ${memoryFailure(error)}`,
      );
    } finally {
      changing.current = false;
      if (mounted.current) {
        setIsMemoryLoading(false);
        if (request !== sequence.current) await loadMemories(false);
      }
    }
  }
  async function changeMemory(
    action: MemoryAction,
    reviewed?: SummaryInspection,
  ) {
    if (!memory || changing.current || isMemoryReadUnavailable) return;
    if (action.action === "rebuild-review")
      return reviewHistory(action.selection);
    if (
      action.action === "densify-request" ||
      action.action === "densify-accept" ||
      action.action === "densify-discard" ||
      action.action === "densify-cancel"
    )
      return densifyMemory(
        action.action,
        action.id,
        action.action === "densify-request" ? action.model : undefined,
      );
    if (
      reviewed &&
      (reviewed !== currentInspection.current || reviewed !== memory)
    ) {
      setMemoryMessage(
        "Memory changed. Review the current information before confirming again.",
      );
      return;
    }
    if (
      action.action === "refresh" &&
      (action.conversationId !== selected.current ||
        action.segmentRevision !== memory.selectedChat?.segmentRevision)
    )
      return;
    sequence.current++;
    densifySequence.current++;
    setDensifyReview(null);
    setDensifyModel(undefined);
    changing.current = true;
    currentInspection.current = null;
    setPendingMemoryAction(action.action);
    setMemory(null);
    setMemoryMessage(
      "Applying memory change; prior projection hidden until reinspection.",
    );
    setIsMemoryLoading(true);
    try {
      await readJsonResponse(
        await fetch("/api/cross-chat-summary", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            version: 2,
            expected: memory.expected,
            ...action,
          }),
        }),
        true,
      );
      setEditingMemoryId(null);
      setEditingMemoryText("");
      await onChangeCommitted?.(selected.current);
      changing.current = false;
      await loadMemories(false);
      const feedback: Partial<Record<MemoryAction["action"], string>> = {
        "edit-summary":
          "Complete generated summary saved. A future regeneration replaces it; separate preferences are unchanged.",
        edit:
          action.action === "edit" && action.id === null
            ? "Preference added."
            : "Preference edited.",
        forget:
          "Preference removed. Conversations and generated summary remain.",
        clear:
          "Saved memory and chat snapshots cleared. Original transcripts remain; future new turns may create memory.",
        disable:
          "Memory is Off. Saved items stay; automatic titles are separate.",
        enable:
          "Memory is On. Earlier Off history was not automatically imported.",
        retry:
          "Summary scheduling retry requested. Previous unknown costs remain reserved.",
        refresh:
          "This chat update checked. Only the available memory was saved; review this chat and any pending updates below.",
        "rebuild-review": "History reviewed locally; nothing started.",
        "rebuild-start":
          "History update started. Keep the app open. Saved memory changes only after the update finishes.",
        "rebuild-cancel":
          "Cancellation checked. Review the actual update status; sent requests and costs cannot be recalled.",
      };
      setMemoryMessage(
        currentInspection.current
          ? (feedback[action.action] ?? "Memory change checked.")
          : "Change committed, but saved state could not be inspected. Check again before another action.",
        !!currentInspection.current &&
          !CAVEAT_NOTICE_ACTIONS.has(action.action),
      );
    } catch (error) {
      currentInspection.current = null;
      setMemoryMessage(
        `Memory change failed or outcome unknown. ${memoryFailure(error)} Reload and review; nothing was retried.`,
      );
      setMemory(null);
      setIsMemoryReadUnavailable(true);
    } finally {
      changing.current = false;
      setIsMemoryLoading(false);
      setPendingMemoryAction(null);
    }
  }
  async function densifyMemory(
    action:
      | "densify-request"
      | "densify-accept"
      | "densify-discard"
      | "densify-cancel",
    existingId?: string,
    model = densifyModel,
  ) {
    const before = currentInspection.current;
    if (!before || isMemoryReadUnavailable || changing.current) return;
    if (
      action === "densify-request" &&
      (densifyPending.current ||
        editingMemoryId ||
        !canDensifyWithModel(before.densify, model))
    )
      return;
    if (
      action === "densify-accept" &&
      (editingMemoryId || !densifyReview?.shorter)
    )
      return;
    const id = existingId ?? crypto.randomUUID();
    const request = ++densifySequence.current;
    if (action === "densify-request") {
      densifyPending.current = true;
      setDensifyReview({
        id,
        state: "running",
        text: null,
        before: before.characters,
        after: null,
        target: before.cap,
        shorter: false,
      });
      setMemoryMessage("");
    }
    try {
      const result = await readJsonResponse<{ densify: DensifyReview }>(
        await fetch("/api/cross-chat-summary", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            version: 2,
            expected: before.expected,
            action,
            id,
            ...(action === "densify-request" && model !== undefined
              ? { model }
              : {}),
          }),
        }),
        true,
      );
      if (!mounted.current || request !== densifySequence.current) return;
      applyDensifyReview(result.densify);
      if (action === "densify-accept") {
        await loadMemories(false);
        setMemoryMessage(
          "Shorter generated summary saved. Separate preferences and existing chat snapshots are unchanged.",
          true,
        );
      }
    } catch (error) {
      if (request !== densifySequence.current) return;
      setDensifyReview(null);
      setMemoryMessage(
        `Densify failed or its outcome is unknown. ${memoryFailure(error)} Use Retry connection to check the outcome; no request was repeated and previous costs remain.`,
      );
      setIsMemoryReadUnavailable(true);
    } finally {
      if (action === "densify-request") densifyPending.current = false;
    }
  }
  function beginMemoryEdit(id: string, text: string) {
    editorOriginal.current = text;
    setEditingMemoryId(id);
    setEditingMemoryText(text);
  }
  function requestMemoryDiscard(action = cancelMemoryEdit) {
    if (pendingMemoryDiscard) return;
    if (editingMemoryId && editingMemoryText !== editorOriginal.current)
      setPendingMemoryDiscard(() => action);
    else action();
  }
  function resolveMemoryDiscard(discard: boolean) {
    setPendingMemoryDiscard(null);
    if (discard) pendingMemoryDiscard?.();
  }
  function cancelMemoryEdit() {
    setEditingMemoryId(null);
    setEditingMemoryText("");
  }
  return {
    memory,
    summaryExpanded,
    setSummaryExpanded,
    densifyReview,
    densifyModel,
    setDensifyModel,
    densifyMemory,
    memoryMessage,
    isMemoryLoading,
    isMemoryReadUnavailable,
    pendingMemoryAction,
    beginMemoryEdit,
    pendingMemoryDiscard: pendingMemoryDiscard !== null,
    requestMemoryDiscard,
    resolveMemoryDiscard,
    loadMemories,
    changeMemory,
    reviewHistory,
    editingMemoryId,
    editingMemoryText,
    setEditingMemoryId,
    setEditingMemoryText,
    cancelMemoryEdit,
  };
}

import { useEffect, useEffectEvent, useRef, useState } from "react";
import {
  isChatEntryId,
  containsControlCharacters,
  validateChatCatalog,
} from "@/lib/model-settings/catalog";
import type {
  ChatModelId,
  ModelSettingsSnapshot,
} from "@/lib/model-settings/contracts";

import { JsonResponseError, readJsonResponse } from "./transport";

function settingsFailure(error: unknown): string {
  if (error instanceof JsonResponseError) return error.message;
  if (error instanceof TypeError)
    return "The local model-settings connection was interrupted.";
  return "The model-settings response did not match the expected catalog.";
}

async function readSettings(
  response: Response,
): Promise<ModelSettingsSnapshot> {
  const body = await readJsonResponse<unknown>(response, true);
  if (!body || typeof body !== "object") throw new Error("invalid settings");
  const value = body as Partial<ModelSettingsSnapshot>;
  const modelId = isChatEntryId;
  const bounded = (text: unknown, max: number) =>
    typeof text === "string" &&
    text.length <= max &&
    !containsControlCharacters(text);
  if (
    value.version !== 3 ||
    !Array.isArray(value.options) ||
    value.options.length > 32 ||
    !value.options.every(
      (option) =>
        option &&
        modelId(option.id) &&
        bounded(option.label, 450) &&
        typeof option.available === "boolean" &&
        (option.unavailableReason === undefined ||
          bounded(option.unavailableReason, 400)),
    ) ||
    !(value.selected === null || modelId(value.selected)) ||
    !["selected", "unselected", "unresolved"].includes(
      value.status as string,
    ) ||
    (value.status === "selected") !== (value.selected !== null) ||
    typeof value.available !== "boolean" ||
    (value.unavailableReason !== undefined &&
      !bounded(value.unavailableReason, 400))
  )
    throw new Error("invalid settings");
  validateChatCatalog({
    version: 1,
    defaultEntryId: null,
    entries: value.options.map(
      ({ id, provider, modelId, displayName, registrationId }) => ({
        id,
        provider,
        modelId,
        ...(displayName !== undefined ? { displayName } : {}),
        ...(registrationId !== undefined ? { registrationId } : {}),
      }),
    ),
  });
  if (
    value.available !==
    value.options.some(
      (entry) => entry.id === value.selected && entry.available,
    )
  )
    throw new Error("inconsistent settings");
  return value as ModelSettingsSnapshot;
}

export function useModelSettings(open: boolean) {
  const [snapshot, setSnapshot] = useState<ModelSettingsSnapshot | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "saving" | "error">(
    "loading",
  );
  const [message, setMessage] = useState("");
  const generation = useRef(0);
  const saving = useRef(false);
  const activationPending = useRef(false);

  async function load() {
    if (saving.current) return;
    const request = ++generation.current;
    setState("loading");
    setMessage("");
    try {
      const response = await fetch("/api/model-settings", {
        cache: "no-store",
      });
      const body = await readSettings(response);
      if (request !== generation.current) return;
      setSnapshot(body);
      setState("ready");
    } catch (error) {
      if (request !== generation.current) return;
      setSnapshot(null);
      setState("error");
      setMessage(
        `Model settings could not be loaded. ${settingsFailure(error)} Use Retry model availability in chat.`,
      );
    }
  }
  function retry() {
    load().catch(() => {
      setState("error");
      setMessage("Model settings could not be loaded.");
    });
  }
  const loadOnOpen = useEffectEvent(() => retry());
  useEffect(() => {
    // Schedule the external read after navigation commits; cancel unopened work.
    const timer = open ? setTimeout(() => loadOnOpen(), 0) : undefined;
    return () => {
      clearTimeout(timer);
      generation.current += 1;
    };
  }, [open]);
  useEffect(() => {
    // Native emits no keys, paths or preference mutation. Existing request
    // generations reject older reads; stream/transcript/focus remain untouched.
    const refresh = () => {
      if (saving.current) activationPending.current = true;
      else loadOnOpen();
    };
    window.addEventListener("trainer-live-settings-applied", refresh);
    return () =>
      window.removeEventListener("trainer-live-settings-applied", refresh);
  }, []);

  async function save(modelId: ChatModelId) {
    if (saving.current) return;
    saving.current = true;
    generation.current += 1;
    setState("saving");
    setMessage("");
    try {
      const response = await fetch("/api/model-settings", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ modelId }),
      });
      const body = await readSettings(response);
      setSnapshot(body);
      setState("ready");
      setMessage(
        "Saved. Subsequent trainer turns use this setting; running turns are unchanged.",
      );
    } catch (error) {
      setState("error");
      setMessage(
        `Model setting could not be confirmed. ${settingsFailure(error)} Use Retry model availability in chat to refresh saved state.`,
      );
    } finally {
      saving.current = false;
      if (activationPending.current) {
        activationPending.current = false;
        retry();
      }
    }
  }
  function choose(modelId: ChatModelId) {
    save(modelId).catch(() => {
      setState("error");
      setMessage("Model setting could not be confirmed.");
    });
  }
  return { snapshot, state, message, choose, retry };
}

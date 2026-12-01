// The chat script a build replays: the dataset's committed script with every
// overlay's `chat.turns` applied in order.
import { FixtureError } from "./fixture_error";
import {
  checkTurns,
  loadChatScript,
  type LoadedDataset,
  type TurnOrigin,
} from "./load";
import { fieldPath, type LoadedOverlay } from "./overlay";
import type { ChatScript } from "./schema";

/**
 * The dataset's chat script with every overlay's `chat.turns` applied in order:
 * a turn with an existing id replaces that turn in place, and new turns are
 * prepended so they win the first match. `chat.base` names another committed
 * script, or null for the overlay turns alone (the default for an empty base).
 */
export function loadScriptWithOverlays(
  repositoryRoot: string,
  loaded: LoadedDataset,
  overlays: LoadedOverlay[],
): { script: ChatScript; origins: TurnOrigin[] } {
  let base: string | null = loaded.emptyBase ? null : loaded.dataset.chatScript;
  for (const overlay of overlays)
    if (overlay.value.chat?.base !== undefined) base = overlay.value.chat.base;
  const committed = base === null ? null : loadChatScript(repositoryRoot, base);
  let turns: ChatScript["turns"] = committed ? [...committed.turns] : [];
  let origins: TurnOrigin[] = turns.map(() => null);
  for (const overlay of overlays) {
    const added = overlay.value.chat?.turns ?? [];
    const prefix = fieldPath(overlay.prefix, "chat");
    checkTurns(added, overlay.shown, prefix);
    const fresh: ChatScript["turns"] = [];
    const freshOrigins: TurnOrigin[] = [];
    added.forEach((turn, index) => {
      const origin = {
        file: overlay.shown,
        prefix: `${prefix}.turns[${index}]`,
      };
      const existing = turns.findIndex((item) => item.id === turn.id);
      if (existing >= 0) {
        turns[existing] = turn;
        origins[existing] = origin;
      } else {
        fresh.push(turn);
        freshOrigins.push(origin);
      }
    });
    turns = [...fresh, ...turns];
    origins = [...freshOrigins, ...origins];
  }
  if (!turns.length)
    throw new FixtureError(
      overlays[0]?.shown ?? "overlay",
      fieldPath(overlays[0]?.prefix ?? "", "chat.turns"),
      "no chat turns: add turns here or name a committed script in chat.base",
    );
  if (turns.length > 200)
    throw new FixtureError(
      overlays[0]?.shown ?? "overlay",
      fieldPath(overlays[0]?.prefix ?? "", "chat.turns"),
      `${turns.length} turns exceed the cap of 200`,
    );
  return {
    script: { schemaVersion: 1, name: base ?? loaded.dataset.name, turns },
    origins,
  };
}

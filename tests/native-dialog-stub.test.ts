// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";
import { stubNativeDialog } from "./native-dialog-stub";

beforeEach(stubNativeDialog);

it("clears open immediately and queues one non-bubbling close event", async () => {
  const parent = document.createElement("div");
  const dialog = document.createElement("dialog");
  parent.append(dialog);
  const onClose = vi.fn<(event: Event) => void>();
  const onParentClose = vi.fn();
  dialog.addEventListener("close", onClose);
  parent.addEventListener("close", onParentClose);

  dialog.showModal();
  expect(dialog.open).toBe(true);
  dialog.close();
  dialog.close();
  expect(dialog.open).toBe(false);
  expect(onClose).not.toHaveBeenCalled();

  await Promise.resolve();
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(onClose.mock.calls[0]?.[0].bubbles).toBe(false);
  expect(onParentClose).not.toHaveBeenCalled();
});

it("does not fire close for a dialog that was never opened", async () => {
  const dialog = document.createElement("dialog");
  const onClose = vi.fn();
  dialog.addEventListener("close", onClose);

  dialog.close();
  await Promise.resolve();

  expect(dialog.open).toBe(false);
  expect(onClose).not.toHaveBeenCalled();
});

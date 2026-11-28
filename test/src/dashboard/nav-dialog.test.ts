// [fork] W28: the narrow-screen menu's dialog follows its open state.
import { openNavDialog } from "../../../dashboard/src/lib/navDialog";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** Like the browser's dialog: `close` is sent after close() returns. */
class FakeDialog extends EventTarget {
  open = false;
  showModal() {
    if (this.open) throw new Error("already open");
    this.open = true;
  }
  close() {
    if (!this.open) return;
    this.open = false;
    queueMicrotask(() => this.dispatchEvent(new Event("close")));
  }
}

class FakeMedia extends EventTarget {
  matches = false;
  set(matches: boolean) {
    this.matches = matches;
    this.dispatchEvent(new Event("change"));
  }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("openNavDialog", () => {
  let dialog: FakeDialog;
  let desktop: FakeMedia;
  let onClose: ReturnType<typeof vi.fn<() => void>>;

  beforeEach(() => {
    dialog = new FakeDialog();
    desktop = new FakeMedia();
    onClose = vi.fn<() => void>();
  });

  it("opens the dialog as a modal", async () => {
    openNavDialog(dialog, desktop, onClose);
    await settle();
    expect(dialog.open).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("reports a close by the browser (Escape)", async () => {
    openNavDialog(dialog, desktop, onClose);
    dialog.close();
    await settle();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("closes when the screen becomes wide enough for the sidebar", async () => {
    openNavDialog(dialog, desktop, onClose);
    desktop.set(true);
    await settle();
    expect(dialog.open).toBe(false);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("stays open when the screen changes but is still narrow", async () => {
    openNavDialog(dialog, desktop, onClose);
    desktop.set(false);
    await settle();
    expect(dialog.open).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("closes on cleanup without reporting it", async () => {
    const cleanup = openNavDialog(dialog, desktop, onClose);
    expect(dialog.open).toBe(true);
    cleanup();
    await settle();
    expect(dialog.open).toBe(false);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("stops following the screen width after cleanup", async () => {
    const cleanup = openNavDialog(dialog, desktop, onClose);
    expect(dialog.open).toBe(true);
    cleanup();
    dialog.showModal();
    desktop.set(true);
    await settle();
    expect(dialog.open).toBe(true);
  });

  it("ignores the late close event of an earlier opening", async () => {
    // StrictMode runs the effect, its cleanup and the effect again at once.
    openNavDialog(dialog, desktop, onClose)();
    openNavDialog(dialog, desktop, onClose);
    await settle();
    expect(dialog.open).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
  });
});

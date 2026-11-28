// [fork] W28: keeps the narrow-screen menu's <dialog> in step with its state.

/** Where the fixed sidebar replaces the menu: Tailwind's `lg` breakpoint. */
export const SIDEBAR_QUERY = "(min-width: 64rem)";

/** The parts of HTMLDialogElement used here. */
type Dialog = Pick<
  HTMLDialogElement,
  "open" | "showModal" | "close" | "addEventListener" | "removeEventListener"
>;

/** The parts of MediaQueryList used here. */
type Media = Pick<
  MediaQueryList,
  "matches" | "addEventListener" | "removeEventListener"
>;

/**
 * Opens the menu as a modal: the browser traps focus, makes the page inert,
 * closes on Escape and returns focus to the menu button. `onClose` runs when
 * it closes by itself. It also closes when the sidebar appears, because CSS
 * then hides the dialog and a hidden modal would still block the page.
 * Returns the cleanup, which closes the menu.
 */
export function openNavDialog(
  dialog: Dialog,
  sidebar: Media,
  onClose: () => void,
): () => void {
  // `close` arrives late: skip one sent for an earlier opening.
  const handleClose = () => {
    if (!dialog.open) onClose();
  };
  const handleWidth = () => {
    if (sidebar.matches) dialog.close();
  };
  dialog.showModal();
  dialog.addEventListener("close", handleClose);
  sidebar.addEventListener("change", handleWidth);
  return () => {
    dialog.removeEventListener("close", handleClose);
    sidebar.removeEventListener("change", handleWidth);
    dialog.close();
  };
}

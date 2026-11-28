// [fork] W28: below `lg` the sidebar is replaced by a top bar whose menu button
// opens the same links in a modal dialog.
import { openNavDialog, SIDEBAR_QUERY } from "../lib/navDialog";
import { Menu, X } from "lucide-react";
import { ReactNode, useEffect, useRef, useState } from "react";
import { useLocation } from "react-router-dom";

const ICON_BUTTON =
  "shrink-0 rounded-md p-2.5 text-gray-600 hover:bg-gray-100 hover:text-gray-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500";

export function MobileNav({
  brand,
  children,
}: {
  brand: ReactNode;
  /** The sidebar's links and account section. */
  children: ReactNode;
}) {
  const location = useLocation();
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);

  // A new key on every navigation, also to the page already shown.
  useEffect(() => setOpen(false), [location.key]);

  useEffect(() => {
    if (!open || !dialog.current) return;
    return openNavDialog(dialog.current, window.matchMedia(SIDEBAR_QUERY), () =>
      setOpen(false),
    );
  }, [open]);

  return (
    <>
      <header className="flex shrink-0 items-center justify-between gap-2 border-b border-gray-200 bg-white py-2 pl-4 pr-2 lg:hidden">
        <div className="flex min-w-0 items-center gap-2">{brand}</div>
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-label="Open menu"
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-controls="mobile-nav"
          className={ICON_BUTTON}
        >
          <Menu size={20} />
        </button>
      </header>

      {/* The panel fills the dialog, so a click on the dialog itself is one on
          the backdrop. */}
      <dialog
        ref={dialog}
        id="mobile-nav"
        aria-label="Menu"
        onClick={(e) => e.target === e.currentTarget && setOpen(false)}
        className="h-dvh max-h-none w-72 max-w-[85vw] bg-white text-gray-900 shadow-xl backdrop:bg-black/40 lg:hidden"
      >
        <div className="flex h-full flex-col">
          <div className="flex items-center justify-between gap-2 border-b border-gray-100 py-2 pl-4 pr-2">
            <div className="flex min-w-0 items-center gap-2">{brand}</div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Close menu"
              className={ICON_BUTTON}
            >
              <X size={20} />
            </button>
          </div>
          {children}
        </div>
      </dialog>
    </>
  );
}

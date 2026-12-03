"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";

import { ownsThePage } from "@/lib/chrome";
import { useEffect, useRef, useState } from "react";
import Wordmark from "./Wordmark";
import { waLink } from "@/lib/whatsapp";
import { cartCount, countItems, useCart } from "@/lib/cart";

/**
 * A quiet top bar. Restaurants are not links up here: they are the content of
 * the home page, and a row of scrolling text links never looks finished.
 */
export default function SiteHeader({
  tagline,
  counters = [],
  whatsapp = "",
}: {
  tagline: string;
  /** The shop's WhatsApp number, for the button beside the search. Empty
   *  and there is no button, rather than one that goes nowhere. */
  whatsapp?: string;
  /** The counters that are open, in the order they go in the nav. Passed
   *  in rather than listed here, because a link to a counter that is
   *  switched off is a link to a not-found, and this is a client component
   *  with no way to ask. */
  counters?: [string, string][];
}) {
  const cart = useCart();
  const count = cartCount(cart);
  const path = usePathname();
  const router = useRouter();
  const [menu, setMenu] = useState(false);
  const [searching, setSearching] = useState(false);
  const [term, setTerm] = useState("");

  /*
   * The arrow went home from every page, so anyone who had come from their
   * orders, or a restaurant, was thrown out of what they were doing. It goes
   * back where they came from, and only falls home when there is no back.
   *
   * Which of those it is has to be counted, because neither guess works.
   * Asking whether the history has more than one entry counts what is ahead
   * as well as what is behind, so somebody who opened a link from WhatsApp,
   * went forward and came back had two entries and nothing behind them.
   * Going back and checking a moment later whether the address moved is
   * worse: this router holds the address unchanged until the next page is
   * ready, so a page that reads the database looks like a back that did
   * nothing, and the arrow threw people home from the list they were on.
   *
   * So the pages of ours they have walked through are counted. Forward is
   * one more, and a back or forward button is one fewer, which leaves zero
   * meaning exactly one thing: whatever is behind this is not ours.
   *
   * Kept for the tab rather than the page, so a reload does not lose the
   * trail and send somebody home from the middle of it.
   */
  const DEPTH = "sudu_depth";
  const depth = useRef(0);
  const first = useRef(true);
  const popped = useRef(false);

  useEffect(() => {
    try {
      depth.current = Number(window.sessionStorage.getItem(DEPTH) ?? "0") || 0;
    } catch {
      /* Without storage it starts at nothing, which only means the first
         back on a reloaded page goes home. */
    }

    const onPop = () => {
      popped.current = true;
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }

    if (popped.current) {
      popped.current = false;
      depth.current = Math.max(0, depth.current - 1);
    } else {
      depth.current += 1;
    }

    try {
      window.sessionStorage.setItem(DEPTH, String(depth.current));
    } catch {
      /* A convenience, not the trail itself. */
    }
  }, [path]);

  // The drawer never survives a page. Tapping a link closes it, but the
  // back button is a page change nothing else hears.
  useEffect(() => {
    setMenu(false);
  }, [path]);

  const back = () => {
    if (depth.current > 0) router.back();
    else router.push("/");
  };

  // The promoter's page draws its own Ink bar, the same way admin does, and
  // the board has nothing above it. Two bars stacked was a shop header over
  // a page that is not the shop.
  if (ownsThePage(path)) return null;

  const deep = path !== "/";

  const LINKS: [string, string][] = [
    ["/products", "Menu"],
    ["/collections", "Collections"],
    ["/parcel", "Parcels"],
    ...counters,
    ["/parents", "For parents"],
  ];

  return (
    <header className="sticky top-0 z-30 border-b-2 border-ink bg-shell">
      {/* The board's header.

          On a phone it is the wordmark, search and a menu button, and
          nothing else: five text links on a 390px line is the row that
          scrolls off the side and gets read by nobody. The links are all
          still there, one tap inside the menu button.

          From md up the nav is on the bar itself, where there is room for
          it, with the two account links and the cart pill. */}
      {searching && (
        <form
          role="search"
          onSubmit={(event) => {
            event.preventDefault();
            const q = term.trim();
            setSearching(false);
            router.push(q === "" ? "/products" : `/products?q=${encodeURIComponent(q)}`);
          }}
          className="absolute inset-0 z-10 flex items-center gap-2 bg-shell px-4"
        >
          <input
            autoFocus
            value={term}
            onChange={(event) => setTerm(event.target.value)}
            placeholder="Search jollof, wings, pizza…"
            aria-label="Search the menu"
            enterKeyHint="search"
            className="field min-h-[46px] flex-1 rounded-full border-2 border-ink bg-paper px-4 text-base"
          />
          <button type="submit" className="btn-primary px-4 text-sm">
            Search
          </button>
          <button
            type="button"
            onClick={() => setSearching(false)}
            className="px-1 text-sm font-semibold underline"
          >
            Cancel
          </button>
        </form>
      )}
      <div className="shell flex items-center gap-x-8 py-2.5 md:py-3.5">
        {/* Back, on a phone only. On a laptop the nav is right there, and
            an arrow beside five links is an arrow nobody presses. */}
        {deep && (
          <button
            type="button"
            onClick={back}
            aria-label="Back"
            className="-ml-1 mr-1 grid size-10 shrink-0 place-items-center rounded-full text-lg hover:bg-ink hover:text-paper md:hidden"
          >
            ←
          </button>
        )}

        <Link href="/" className="shrink-0" aria-label="Sudu home">
          <Wordmark size={32} />
          <span className="sr-only">{tagline}</span>
        </Link>

        <nav
          aria-label="Main"
          className="hidden flex-1 gap-6 font-semibold md:flex"
        >
          {LINKS.map(([href, label]) => (
            <Link
              key={href}
              href={href}
              className={`whitespace-nowrap transition ${
                path === href ? "text-brand-dark underline" : "hover:text-brand-dark"
              }`}
            >
              {label}
            </Link>
          ))}
        </nav>

        <div className="ml-auto flex items-center gap-1 md:gap-3">
          <Link
            href="/reorder"
            className="hidden items-center gap-1.5 font-semibold md:flex"
          >
            <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="M4 12a8 8 0 0 1 14-5.3L20 9" />
              <path d="M20 4v5h-5" />
              <path d="M20 12a8 8 0 0 1-14 5.3L4 15" />
              <path d="M4 20v-5h5" />
            </svg>
            Order again
          </Link>
          <Link href="/orders" className="hidden font-semibold md:block">
            My orders
          </Link>

          {/* The phone's pair. Search goes to the menu, which is where the
              search box lives and always has.

              To the box itself, not just the page. A plain link to
              /products does nothing when /products is already under you,
              which is exactly where somebody is most likely to reach for a
              magnifier, and a button that does nothing reads as broken. */}
          <button
            type="button"
            onClick={() => setSearching(true)}
            aria-label="Search"
            className="grid size-11 place-items-center rounded-full"
          >
            <svg viewBox="0 0 24 24" className="size-[22px]" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <circle cx="11" cy="11" r="7" />
              <path d="M20 20l-4-4" />
            </svg>
          </button>
          {waLink(whatsapp, "Hi Sudu, ") && (
            <a
              href={waLink(whatsapp, "Hi Sudu, ") ?? "#"}
              target="_blank"
              rel="noopener noreferrer"
              aria-label="Message us on WhatsApp"
              className="inline-flex h-10 items-center gap-1.5 rounded-full border-2 border-ink bg-[#25D366] px-3 text-sm font-bold text-ink shadow-[2px_2px_0_0_#141210]"
            >
              <svg viewBox="0 0 24 24" className="size-[20px]" fill="currentColor" aria-hidden>
                <path d="M12.04 2a9.9 9.9 0 0 0-8.5 14.9L2 22l5.25-1.5A9.9 9.9 0 1 0 12.04 2Zm0 1.8a8.1 8.1 0 1 1-4.3 15l-.3-.2-3 .85.9-2.9-.2-.3A8.1 8.1 0 0 1 12.04 3.8Zm-3 4.1c-.2 0-.5.1-.7.3-.3.3-1 1-1 2.4s1.1 2.8 1.2 3c.2.2 2.1 3.3 5.2 4.5 2.5 1 3.1.8 3.7.7.5-.1 1.7-.7 2-1.4.2-.7.2-1.3.2-1.4-.1-.1-.3-.2-.6-.3l-1.9-.9c-.3-.1-.5-.1-.7.1l-.9 1.1c-.1.2-.3.2-.6.1-.3-.1-1.2-.5-2.3-1.4-.9-.8-1.4-1.700-1.600-2-.2-.3 0-.5.1-.6l.4-.5c.1-.2.2-.3.3-.5.1-.2.1-.4 0-.5l-.9-2.200c-.2-.5-.4-.5-.6-.5Z" />
              </svg>
              Chat
            </a>
          )}
          <button
            type="button"
            onClick={() => setMenu(true)}
            aria-label="Open menu"
            className="grid size-11 place-items-center rounded-full md:hidden"
          >
            <svg viewBox="0 0 24 24" className="size-[22px]" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
              <path d="M4 7h16" />
              <path d="M4 12h16" />
              <path d="M4 17h10" />
            </svg>
          </button>

          <Link
            href="/cart"
            aria-label={`Cart, ${count} item${count === 1 ? "" : "s"}`}
            className="hidden min-h-11 shrink-0 items-center gap-2 rounded-full bg-ink px-[18px] font-bold text-shell transition active:scale-95 md:flex"
          >
            <CartIcon />
            Cart
            {count > 0 && (
              <span className="grid size-[22px] shrink-0 place-items-center rounded-full bg-brand font-mono text-xs text-white">
                {count}
              </span>
            )}
          </Link>
        </div>
      </div>

      {/* The menu button's drawer. Everything the bar cannot hold on a
          phone, at thumb size, over the page rather than pushing it down. */}
      {menu && (
        <div className="fixed inset-0 z-50 md:hidden">
          <button
            type="button"
            aria-label="Close menu"
            onClick={() => setMenu(false)}
            className="absolute inset-0 bg-ink/50"
          />
          <div className="absolute inset-x-0 top-0 max-h-full overflow-y-auto border-b-2 border-ink bg-shell pb-6">
            <div className="flex items-center justify-between px-4 py-2.5">
              <Wordmark size={32} />
              <button
                type="button"
                onClick={() => setMenu(false)}
                aria-label="Close menu"
                className="grid size-11 place-items-center rounded-full text-2xl"
              >
                ×
              </button>
            </div>
            <nav aria-label="Menu" className="flex flex-col border-t-2 border-ink">
              {[
                ...LINKS,
                ["/custom-order", "Anything else"],
                ["/group", "Order together"],
                ["/reorder", "Order again"],
                ["/orders", "My orders"],
              ].map(([href, label]) => (
                <Link
                  key={href}
                  href={href}
                  onClick={() => setMenu(false)}
                  className="flex min-h-[54px] items-center justify-between border-b border-line px-4 font-display text-[26px] font-extrabold uppercase leading-none"
                >
                  {label}
                  <span aria-hidden className="text-brand">
                    →
                  </span>
                </Link>
              ))}
            </nav>
            <div className="px-4 pt-5">
              <Link
                href="/cart"
                onClick={() => setMenu(false)}
                className="btn-primary w-full"
              >
                <CartIcon />
                Cart
                {count > 0 && (
                  <span className="grid size-[22px] shrink-0 place-items-center rounded-full bg-ink font-mono text-xs text-white">
                    {count}
                  </span>
                )}
              </Link>
            </div>
          </div>
        </div>
      )}
    </header>
  );
}

function CartIcon() {
  /* The board's bag, not a trolley. */
  return (
    <svg
      viewBox="0 0 24 24"
      className="size-5"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M6 7h12l-1 13H7L6 7z" />
      <path d="M9 7a3 3 0 0 1 6 0" />
    </svg>
  );
}

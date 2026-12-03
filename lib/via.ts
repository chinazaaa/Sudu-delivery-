"use client";

/**
 * How somebody found their way to the food in their cart.
 *
 * "picker: Pizza" when they chose it through the front page picker, "starter
 * cart" when a shared cart link filled their basket. Kept in the browser
 * until the order is placed, then written on the order so the shop can see
 * which new ways of ordering are being used. A label for the shop to read:
 * nothing is priced or decided by it.
 */
const KEY = "sudu_via";
/** Half a day: a tag from this morning is not why they ordered tonight. */
const FRESH = 12 * 60 * 60 * 1000;

export function setVia(tag: string): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify({ tag, at: Date.now() }));
  } catch {
    /* No storage, no tag. The order is unaffected. */
  }
}

export function readVia(): string {
  try {
    const saved = JSON.parse(window.localStorage.getItem(KEY) ?? "null") as
      | { tag?: string; at?: number }
      | null;
    const own =
      saved?.tag && saved.at && Date.now() - saved.at <= FRESH ? String(saved.tag) : "";
    // "home" adds nothing to a picker or a shared cart: the picker is on it.
    const trail = readTrail().filter((one) => !(own !== "" && one === "home"));
    return [own, ...trail].filter(Boolean).join(" · ").slice(0, 60);
  } catch {
    return "";
  }
}

/**
 * The pages the food was added from, in the order it was added: "search",
 * "menu: dodo-pizza", "deals". Each add notes where the person was, so an
 * order can say how it was found without anybody being asked. Nothing is
 * priced by it and nothing breaks without it.
 */
const TRAIL = "sudu_trail";
const SEARCHED = "sudu_searched";
/** Somebody who typed in the search a moment ago found that dish by searching. */
const SEARCH_WINDOW = 10 * 60 * 1000;

/** A person used the search box. */
export function noteSearch(): void {
  try {
    window.localStorage.setItem(SEARCHED, String(Date.now()));
  } catch {
    /* ignore */
  }
}

/** What the page they are on says about how they got here. */
export function whereFrom(path: string): string {
  const parts = path.split("?")[0].split("/").filter(Boolean);
  if (parts.length === 0) return "home";
  const [first, second] = parts;
  if (first === "r") return second ? `menu: ${second}` : "menu";
  if (first === "deals") return "deals";
  if (first === "collections") return "collection";
  if (first === "c" || first === "s" || first === "join" || first === "g") return "shared link";
  if (first === "orders" || first === "o") return "order again";
  return first.slice(0, 24);
}

/** Called each time something goes in the cart. */
export function noteAdded(path: string): void {
  try {
    let tag = whereFrom(path);
    const searched = Number(window.localStorage.getItem(SEARCHED) ?? 0);
    if (searched && Date.now() - searched < SEARCH_WINDOW) tag = "search";
    const raw = JSON.parse(window.localStorage.getItem(TRAIL) ?? "null") as
      | { tags?: string[]; at?: number }
      | null;
    const fresh = raw?.at && Date.now() - raw.at < FRESH ? raw.tags ?? [] : [];
    const tags = fresh.includes(tag) ? fresh : [...fresh, tag].slice(-4);
    window.localStorage.setItem(TRAIL, JSON.stringify({ tags, at: Date.now() }));
  } catch {
    /* No storage, no trail. The order is unaffected. */
  }
}

function readTrail(): string[] {
  try {
    const raw = JSON.parse(window.localStorage.getItem(TRAIL) ?? "null") as
      | { tags?: string[]; at?: number }
      | null;
    if (!raw?.at || Date.now() - raw.at > FRESH) return [];
    return (raw.tags ?? []).map((one) => String(one));
  } catch {
    return [];
  }
}

export function clearVia(): void {
  try {
    window.localStorage.removeItem(KEY);
    window.localStorage.removeItem(TRAIL);
    window.localStorage.removeItem(SEARCHED);
  } catch {
    /* ignore */
  }
}

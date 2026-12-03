import AsyncStorage from "@react-native-async-storage/async-storage";

/**
 * How somebody found the food in their cart, said as the same short tags the
 * website writes: "search", "menu: dodo-pizza", "deals". Each time something
 * goes in the cart the screen they were on is noted, and the order is sent
 * with them, so the shop can see which ways of ordering get used.
 *
 * A label for the shop to read. Nothing is priced by it and nothing breaks
 * without it: no storage, no tag, and the order is placed as usual.
 */
const TRAIL = "sudu.trail";
const SEARCHED = "sudu.searched";
/** Half a day: a tag from this morning is not why they ordered tonight. */
const FRESH = 12 * 60 * 60 * 1000;
/** Somebody who typed in a search a moment ago found that dish by searching. */
const SEARCH_WINDOW = 10 * 60 * 1000;

let screen = "";
let searchedAt = 0;

/** Called by the screen tracker whenever the screen changes. */
export function setScreen(path: string): void {
  screen = path;
}

/** A person used a search box. */
export function noteSearch(): void {
  searchedAt = Date.now();
  void AsyncStorage.setItem(SEARCHED, String(searchedAt)).catch(() => {});
}

/** What the screen they are on says about how they got to the food. */
export function whereFrom(path: string): string {
  const parts = path.split("?")[0].split("/").filter((one) => one && !one.startsWith("("));
  if (parts.length === 0) return "home";
  const [first, second] = parts;
  if (first === "r") return second ? `menu: ${second}` : "menu";
  if (first === "pick") return "picker";
  if (first === "deals") return "deals";
  if (first === "occasions") return "collection";
  if (first === "c" || first === "g") return "shared link";
  if (first === "orders" || first === "order" || first === "o") return "order again";
  return first.slice(0, 24);
}

/** Called each time something goes in the cart. */
export async function noteAdded(): Promise<void> {
  try {
    let tag = whereFrom(screen);
    if (searchedAt && Date.now() - searchedAt < SEARCH_WINDOW) tag = "search";
    const raw = JSON.parse((await AsyncStorage.getItem(TRAIL)) ?? "null") as
      | { tags?: string[]; at?: number }
      | null;
    const fresh = raw?.at && Date.now() - raw.at < FRESH ? raw.tags ?? [] : [];
    const tags = fresh.includes(tag) ? fresh : [...fresh, tag].slice(-4);
    await AsyncStorage.setItem(TRAIL, JSON.stringify({ tags, at: Date.now() }));
  } catch {
    /* No storage, no trail. The order is unaffected. */
  }
}

/** The tags for the order being placed, joined as the website joins them. */
export async function readVia(): Promise<string> {
  try {
    const raw = JSON.parse((await AsyncStorage.getItem(TRAIL)) ?? "null") as
      | { tags?: string[]; at?: number }
      | null;
    if (!raw?.at || Date.now() - raw.at > FRESH) return "";
    return (raw.tags ?? []).join(" \u00b7 ").slice(0, 60);
  } catch {
    return "";
  }
}

export async function clearVia(): Promise<void> {
  searchedAt = 0;
  try {
    await AsyncStorage.multiRemove([TRAIL, SEARCHED]);
  } catch {
    /* ignore */
  }
}

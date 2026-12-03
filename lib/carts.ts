import { db } from "./supabase";
import { naira } from "./money";
import { dayLabel } from "./time";
import { isGone } from "./orders";

/**
 * How a cart says it came from the chat.
 *
 * The chat writes a lead the moment somebody gives a number and a block,
 * long before there is an order, so Left behind holds two kinds of thing
 * now: a basket somebody filled and walked away from, and a conversation
 * somebody started and did not finish. Both are a person to ring, and the
 * difference changes what you say to them, so it is written down rather
 * than guessed at from the wording.
 */
export const FROM_CHAT = "Chat · ";

export function fromTheChat(summary: string): boolean {
  return String(summary ?? "").startsWith(FROM_CHAT);
}

/**
 * A basket as it stood, tagged by which shelf it came off.
 *
 * The two place orders by different routes: food carries its options and
 * goes through placeOrder, a counter basket is ids and quantities and goes
 * through its own. Keeping the tag means the thing reading this never has
 * to guess which, and a shelf added later cannot be quietly mistaken for
 * one of these two.
 */
export type CartBasket =
  | {
      kind: "food";
      lines: {
        itemId: string;
        optionIds: string[];
        qty: number;
        forName: string;
      }[];
    }
  | { kind: "counter"; counter: string; lines: { id: string; qty: number }[] };

export type SavedCart = {
  id: string;
  phone: string;
  name: string;
  hostel: string;
  batch_id: string | null;
  items: number;
  value: number;
  summary: string;
  converted_at: string | null;
  alerted_at: string | null;
  /** The order it became, where it became one. */
  converted_order_id: string | null;
  /** What was in it, exactly, so it can be rebuilt rather than guessed at.
   *  Null on every cart saved before this was kept. */
  lines: CartBasket | null;
  handled_at: string | null;
  handled_reason: string;
  /** Nothing is nudged to this number until this moment has passed. */
  quiet_until: string | null;
  /** The number does not work, so nothing is ever nudged to it again. */
  bad_number: boolean;
  created_at: string;
  updated_at: string;
};

/**
 * Keeps a cart as it stood at checkout. It is written only once a phone number
 * has been typed, because a cart with nobody attached to it cannot be followed
 * up and is not worth storing.
 */
/** How long after an order a cart save still counts as that order's tail. */
const JUST_ORDERED = 30 * 60_000;

export async function rememberCart(cart: {
  phone: string;
  name: string;
  hostel: string;
  batchId: string | null;
  items: number;
  value: number;
  summary: string;
  /** What is actually in it, where the caller knows. */
  lines?: CartBasket | null;
}): Promise<void> {
  if (!cart.phone || cart.items === 0) return;

  // An order clears the cart in the browser, but a save can still be in
  // flight when it does, and this used to blank the conversion on its way
  // past. So somebody who had just ordered appeared on the chase list two
  // seconds later, with the exact food they had paid for.
  //
  // A save straight after an order is the tail of that order. A save an hour
  // later is a new cart, and that one should be chased like any other, so
  // the conversion is kept only while it is recent.
  const { data: before } = await db()
    .from("carts")
    .select("converted_at")
    .eq("phone", cart.phone)
    .eq("batch_id", cart.batchId)
    .maybeSingle();

  let converted = (before?.converted_at as string | null) ?? null;
  // The cart row is read here and written below, and the order's own mark
  // can land in between and be written over with nothing: the order was
  // placed and paid, and the cart still showed as left behind with the very
  // food they had bought. So the order itself is asked about as well. An
  // order of theirs a moment ago is the same fact whichever write wins.
  if (converted === null || Date.now() - new Date(converted).getTime() >= JUST_ORDERED) {
    const { data: recent } = await db()
      .from("orders")
      .select("created_at")
      .eq("customer_phone", cart.phone)
      .neq("status", "cancelled")
      .gt("created_at", new Date(Date.now() - JUST_ORDERED).toISOString())
      .order("created_at", { ascending: false })
      .limit(1);
    const placed = ((recent ?? [])[0] as { created_at?: string } | undefined)?.created_at;
    if (placed) converted = placed;
  }
  const fresh =
    converted !== null &&
    Date.now() - new Date(converted).getTime() < JUST_ORDERED;

  await db().from("carts").upsert(
    {
      phone: cart.phone,
      name: cart.name,
      hostel: cart.hostel,
      batch_id: cart.batchId,
      items: cart.items,
      value: cart.value,
      summary: cart.summary,
      lines: cart.lines ?? null,
      converted_at: fresh ? converted : null,
      // Touching a cart again clears any previous alert, so a person who comes
      // back and leaves again is chased once more rather than never.
      alerted_at: fresh ? undefined : null,
      handled_at: fresh ? undefined : null,
      handled_reason: fresh ? undefined : "",
      updated_at: new Date().toISOString(),
    },
    { onConflict: "phone,batch_id" }
  );
}

/**
 * They took everything out of it, so there is nothing to chase.
 *
 * Emptying a cart used to say nothing at all: the browser stopped saving
 * the moment the last item went, so the last full snapshot sat there with
 * its old timestamp and aged into a "left behind" alert. Somebody who had
 * deliberately cleared their cart got chased about the food they had just
 * decided against.
 *
 * Marked rather than deleted. That somebody built a cart and emptied it is
 * worth knowing, and it reads differently from one they drifted away from.
 * A save after this clears the mark, so filling it again makes it
 * chaseable exactly as before.
 */
export async function forgetCart(
  phone: string,
  batchId: string | null
): Promise<void> {
  if (!phone) return;
  await db()
    .from("carts")
    .update({
      items: 0,
      value: 0,
      summary: "",
      lines: null,
      handled_at: new Date().toISOString(),
      handled_reason: "Emptied it themselves",
      updated_at: new Date().toISOString(),
    })
    .eq("phone", phone)
    .eq("batch_id", batchId)
    .is("converted_at", null);
}

/**
 * Marks a cart as bought, so nobody is chased for an order they placed.
 *
 * Every open cart of theirs, not only the one on this run. A cart is saved
 * against whatever run was current while they browsed, and the checkout can
 * move them to another one: a car of its own makes a run of its own, and a
 * cart holding something from Lekki is moved to the run that goes there. The
 * old cart was then left behind for an order that had just been placed.
 */
export async function cartConverted(phone: string, batchId: string): Promise<void> {
  const now = new Date().toISOString();
  await db().from("carts").update({ converted_at: now }).eq("phone", phone).eq("batch_id", batchId);
  // Anything else of theirs still open. They have ordered; nothing of theirs
  // is abandoned.
  await db()
    .from("carts")
    .update({ converted_at: now })
    .eq("phone", phone)
    .is("converted_at", null)
    .is("handled_at", null);
}

/** How long "not interested" lasts, in days. A fortnight, as the board says. */
export const QUIET_DAYS = 14;

/** The moment a fortnight of quiet ends, counted from now. */
export function quietUntil(now: Date = new Date()): string {
  return new Date(now.getTime() + QUIET_DAYS * 86_400_000).toISOString();
}

/**
 * Numbers nobody is to be nudged on, worked out from the marks on their
 * carts.
 *
 * By phone rather than by cart, because that is what the two promises are
 * about: somebody who said they were not interested on Tuesday has not
 * changed their mind because they filled another cart on Thursday, and a
 * number that does not ring does not start ringing because a different run
 * came round. One cart of theirs carrying either mark is enough to leave
 * every cart of theirs alone.
 *
 * A fortnight that has run out is not quiet any more, which is the whole
 * point of its being a date and not a flag: nothing has to run at night to
 * put anybody back on the list.
 */
export function hushedPhones(
  rows: { phone: string; quiet_until: string | null; bad_number: boolean }[],
  now: Date = new Date()
): Set<string> {
  const hushed = new Set<string>();
  for (const row of rows) {
    if (row.bad_number) {
      hushed.add(row.phone);
      continue;
    }
    const until = row.quiet_until ? new Date(row.quiet_until).getTime() : NaN;
    if (Number.isFinite(until) && until > now.getTime()) hushed.add(row.phone);
  }
  return hushed;
}

/**
 * Every cart carrying either mark, which is a handful of rows out of all of
 * them.
 *
 * Two plain queries rather than one with an either/or in it. The marks are
 * read on every pass over the abandoned carts, and the cost of a filter
 * this layer gets subtly wrong is a promise that quietly stops being kept:
 * two conditions nobody can misread are worth the second round trip.
 */
async function markedCarts(): Promise<SavedCart[]> {
  const [bad, quiet] = await Promise.all([
    db().from("carts").select("*").eq("bad_number", true).limit(500),
    db().from("carts").select("*").not("quiet_until", "is", null).limit(500),
  ]);

  const rows = new Map<string, SavedCart>();
  for (const row of [
    ...((bad.data ?? []) as SavedCart[]),
    ...((quiet.data ?? []) as SavedCart[]),
  ]) {
    rows.set(row.id, row);
  }
  // Newest decision first, so the list of numbers being left alone reads
  // down from the one that was just made.
  return [...rows.values()].sort((a, b) =>
    (b.handled_at ?? b.updated_at).localeCompare(a.handled_at ?? a.updated_at)
  );
}

/**
 * Carts left untouched for long enough to count as abandoned. A cart is only
 * abandoned once: it is left alone if it converted, if it was already handled,
 * or if the run it belonged to has closed.
 *
 * And it is left alone if its number is not to be nudged. Two of the reasons
 * a cart gets closed promise exactly that, so the promise is kept here rather
 * than on any one page: the dashboard's left behind figure, the card that
 * offers to nudge everybody, the nightly recap and the chase list on the
 * carts page all read this one function, and all four follow from it.
 */
export async function abandonedCarts(
  minutes: number,
  onlyUnalerted = false
): Promise<SavedCart[]> {
  const cutoff = new Date(Date.now() - minutes * 60000).toISOString();

  let query = db()
    .from("carts")
    .select("*")
    .is("converted_at", null)
    .is("handled_at", null)
    // Nothing in it is nothing to chase, however it got that way. The mark
    // above is what empties one, and this is the belt to its braces: a row
    // reading "0 items" on the chase list is a phone call with no subject.
    .gt("items", 0)
    .lt("updated_at", cutoff)
    .order("updated_at", { ascending: false })
    .limit(200);
  if (onlyUnalerted) query = query.is("alerted_at", null);

  const [{ data, error }, marked] = await Promise.all([query, markedCarts()]);
  if (error) throw new Error(error.message);
  const hushed = hushedPhones(marked);
  return ((data ?? []) as SavedCart[]).filter(
    (cart) => !hushed.has(cart.phone)
  );
}

/**
 * The numbers being left alone, one row each, newest decision first.
 *
 * Drawn on the carts page, because that is where somebody wonders why a
 * person they remember never appears on the list any more. A promise that
 * quietly removes people is only honest if it can be seen and undone.
 */
export async function hushedCarts(): Promise<SavedCart[]> {
  const marked = await markedCarts();
  const hushed = hushedPhones(marked);
  const seen = new Set<string>();
  return marked.filter((cart) => {
    if (!hushed.has(cart.phone) || seen.has(cart.phone)) return false;
    seen.add(cart.phone);
    return true;
  });
}

/** Carts already dealt with, newest first, so a decision can be undone. */
export async function closedCarts(limit = 100): Promise<SavedCart[]> {
  const { data, error } = await db()
    .from("carts")
    .select("*")
    .not("handled_at", "is", null)
    .order("handled_at", { ascending: false })
    .limit(limit);
  if (error) throw new Error(error.message);
  return (data ?? []) as SavedCart[];
}

/**
 * Carts that were chased and then became orders.
 *
 * Which is not the same as carts that became orders. Every visitor's
 * basket is saved as they browse, and ordering marks it converted, so
 * "became an order" was every website order the shop has ever taken:
 * forty-one of them, including people who simply checked out, people who
 * ordered and then cancelled, and an order somebody here typed in. A
 * number that counts everything answers nothing.
 *
 * This list exists to say what the chasing is worth, so it is the carts
 * the chasing actually touched: the ones somebody was told about, in the
 * recap or by the nightly alert, which then came good. A basket that went
 * from browse to checkout in four minutes was never chased and never
 * abandoned; it is an order, and orders have their own screen.
 *
 * And not the ones that were cancelled afterwards. A cart that became an
 * order that became nothing is not money the chasing made.
 *
 * Newest first, and only as far back as the page can use: this is a record
 * of what the chasing is worth, not an archive.
 */
export async function boughtCarts(limit = 100): Promise<SavedCart[]> {
  const { data, error } = await db()
    .from("carts")
    .select("*")
    .not("converted_at", "is", null)
    .not("alerted_at", "is", null)
    .order("converted_at", { ascending: false })
    .limit(limit);
  if (error) throw new Error(error.message);

  const carts = (data ?? []) as SavedCart[];
  const ids = carts
    .map((cart) => cart.converted_order_id)
    .filter((id): id is string => Boolean(id));
  if (ids.length === 0) return carts;

  // The orders they became, so the ones that were cancelled or given back
  // come off. Quietly: a list that will not draw because one lookup failed
  // is worse than a list with a cancelled order left on it.
  try {
    const { data: rows } = await db()
      .from("orders")
      .select("id, status")
      .in("id", ids);
    const gone = new Set(
      ((rows ?? []) as { id: string; status: string }[])
        .filter((row) => isGone(row.status))
        .map((row) => row.id)
    );
    return carts.filter(
      (cart) => !cart.converted_order_id || !gone.has(cart.converted_order_id)
    );
  } catch {
    return carts;
  }
}

export async function markAlerted(ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  await db()
    .from("carts")
    .update({ alerted_at: new Date().toISOString() })
    .in("id", ids);
}

/** One line per cart, for an email or a list. */
export function cartLine(cart: SavedCart): string {
  return (
    `${cart.name || "Someone"} ${cart.phone} · ${naira(cart.value)} · ` +
    `${cart.items} item${cart.items === 1 ? "" : "s"}: ${cart.summary}`
  );
}

/**
 * The same line with the phone call attached to it.
 *
 * The number was already printed, in the middle of a sentence, where no
 * phone offers to dial it: reading it in the mail and then typing it into
 * the keypad is enough friction that the cart goes uncalled. A cart is only
 * worth money for as long as the run is open, so the call has to be one
 * tap from the thing that told you about it.
 */
export function cartLineToCall(
  cart: SavedCart
): { text: string; href: string; action: string } {
  return {
    text: cartLine(cart),
    href: `tel:${cart.phone.replace(/[^\d+]/g, "")}`,
    action: `Call ${cart.phone}`,
  };
}

/**
 * Puts a number back in the nudging, however it came out of it.
 *
 * There has to be a way back. The commonest reason a number is marked wrong
 * is that it was typed wrong, and the person who typed it is the person who
 * finds out: a digit short, a nudge that never arrives, and a cart that will
 * never appear on the list again because of it.
 *
 * Both marks go at once, and across every cart that number has, because
 * that is how they are read. Clearing one cart's would leave the rule in
 * place wherever the other copy of it sat.
 */
export async function freeNumber(cartId: string): Promise<string> {
  const { data } = await db()
    .from("carts")
    .select("phone")
    .eq("id", cartId)
    .maybeSingle();
  const phone = ((data?.phone as string | undefined) ?? "").trim();
  if (phone === "") return "";

  await db()
    .from("carts")
    .update({ quiet_until: null, bad_number: false })
    .eq("phone", phone);
  return phone;
}

/**
 * Why a number is being left alone, in the words the page prints, and empty
 * when it is not being left alone at all.
 *
 * A date rather than "for two weeks", because the fortnight started whenever
 * somebody closed that cart and nobody remembers when that was.
 */
export function hushNote(
  cart: { quiet_until: string | null; bad_number: boolean },
  now: Date = new Date()
): string {
  if (cart.bad_number) return "Number marked wrong";
  const until = cart.quiet_until ? new Date(cart.quiet_until).getTime() : NaN;
  if (Number.isFinite(until) && until > now.getTime()) {
    return `Quiet until ${dayLabel(cart.quiet_until as string)}`;
  }
  return "";
}

import PageHeader from "@/components/admin/PageHeader";
import AdminLive from "@/components/admin/AdminLive";
import Link from "next/link";
import {
  abandonedCarts,
  boughtCarts,
  closedCarts,
  fromTheChat,
  hushedCarts,
  hushNote,
  QUIET_DAYS,
  type SavedCart,
} from "@/lib/carts";
import { getSettings } from "@/lib/settings";
import { carsStillGoing, isOrderable, openBatches } from "@/lib/batches";
import { deliverySlots } from "@/lib/same-day";
import { allAreas } from "@/lib/areas-server";
import { hoursByDay } from "@/lib/settings";
import { carLabel, toBatchView } from "@/lib/view";
import { db } from "@/lib/supabase";
import type { Batch } from "@/lib/types";
import { whatsappTo } from "@/lib/messages";
import { naira } from "@/lib/money";
import { agoLabel, countdown } from "@/lib/time";
import {
  cartToOrder,
  closeCart,
  deleteCart,
  deleteClosedCarts,
  nudgeNumberAgain,
  reopenCart,
} from "../actions";
import ConfirmButton from "@/components/admin/ConfirmButton";
import BulkCarts from "@/components/admin/BulkCarts";
import MakeOrder from "@/components/admin/MakeOrder";
import { Picking, Tick } from "@/components/admin/Picking";
import ActionButton from "@/components/ActionButton";

export const dynamic = "force-dynamic";

/** How far back the chart at the foot of the page counts. */
const CHART_DAYS = 28;

/**
 * What happened, and what saying so actually does.
 *
 * Two of these promise a consequence, and both are now carried out in the
 * query that finds abandoned carts rather than here: not interested holds
 * the number quiet for a fortnight, and a wrong number is left alone for
 * good. They are worded as the promises they are again, because they are
 * kept. The price one is worded to the thing that is true of it: the reason
 * is kept, and the chart at the foot of the page counts it.
 */
const REASONS = [
  {
    label: "Did not reply",
    hint: "The usual one. Counts as a miss, nothing is sent.",
  },
  {
    label: "Not interested",
    hint: `They said no. Nothing is nudged to them for ${QUIET_DAYS / 7} weeks.`,
  },
  {
    label: "Ordered another way",
    hint: "Cash, WhatsApp, or they came with a friend's order.",
  },
  {
    label: "Changed their mind on price",
    hint: "Kept as a price miss and counted in the chart below.",
  },
  {
    label: "Wrong number",
    hint: "The number does not work. It is never nudged again.",
  },
];

/** The cuts along the top, in the board's order. */
type Cut = "open" | "run-closed" | "done" | "bought";

/**
 * Carts somebody filled and never paid for.
 *
 * The board draws the money as one inverted card rather than three white
 * ones, because there is only one question on this page: how much is walking
 * away and can any of it still be caught. Then the carts themselves, each
 * with the one thing to do about it, and the reasons they get left behind
 * counted at the foot so the page is worth opening even on a day when
 * nothing is sitting there.
 */
export default async function CartsPage({
  searchParams,
}: {
  searchParams: Promise<{ show?: string; close?: string }>;
}) {
  const params = await searchParams;
  const cut: Cut =
    params.show === "done"
      ? "done"
      : params.show === "bought"
        ? "bought"
        : params.show === "run-closed"
          ? "run-closed"
          : "open";
  const settings = await getSettings();
  const minutes = settings.abandon_minutes || 45;

  /*
   * The four lists of carts, the two pickers, the areas and four weeks of
   * reasons, all in one go.
   *
   * These were four separate waves down the page, each waiting on the one
   * before it although none of them wants the other's answer. The pickers
   * and the tally were being asked halfway down and at the bottom, which is
   * exactly as slow as asking them at the top and no clearer to read.
   */
  const since = new Date(Date.now() - CHART_DAYS * 86400000).toISOString();
  const [unhandled, done, bought, hushed, openRuns, carSlots, cars, areas, reasons] =
    await Promise.all([
      abandonedCarts(minutes),
      closedCarts(),
      boughtCarts(),
      hushedCarts(),
      /*
       * The same two choices the order page offers when moving an order: a
       * run still taking orders, or a window of its own, which makes its car
       * when it is picked. Read once for the page rather than per card,
       * because every card offers the same list.
       */
      openBatches().catch(() => []),
      settings.same_day_on === "on"
        ? hoursByDay()
            .then((hours) => deliverySlots(new Date(), hours))
            .catch(() => [])
        : Promise.resolve([]),
      carsStillGoing().catch(() => []),
      // Which areas a car of its own cannot reach, so a line from one can
      // say so before somebody picks a car it rules out.
      allAreas().catch(() => []),
      db()
        .from("carts")
        .select("handled_reason")
        .not("handled_at", "is", null)
        .gte("handled_at", since),
    ]);

  /*
   * Whether the run a cart was filled on is still taking orders.
   *
   * The middle cut is a cart whose run has gone but which nobody has said
   * anything about yet, and that is a comparison against the run's own
   * cut-off rather than anything on the cart. `isOrderable` is the same test
   * the shop uses, so a cart reads as catchable here exactly when its owner
   * could still pay for it.
   */
  const runIds = [
    ...new Set(
      unhandled
        .map((cart) => cart.batch_id)
        .filter((id): id is string => Boolean(id))
    ),
  ];
  const { data: runRows } = runIds.length
    ? await db().from("batches").select("*").in("id", runIds)
    : { data: [] };
  const runs = new Map(
    ((runRows ?? []) as Batch[]).map((run) => [run.id, run])
  );
  // A cart saved before any run was current has no run to have closed, so it
  // is catchable: whoever filled it can still be put on the next one.
  const runOf = (cart: SavedCart) =>
    cart.batch_id ? (runs.get(cart.batch_id) ?? null) : null;
  const stillGoing = (cart: SavedCart) => {
    const run = runOf(cart);
    return run ? isOrderable(run) : true;
  };

  const open = unhandled.filter(stillGoing);
  const shut = unhandled.filter((cart) => !stillGoing(cart));
  // Where a cart could go, if it became an order now. Asked at the top of
  // the page with everything else.
  const goingTo = [
    ...openRuns
      .map(toBatchView)
      .filter((one) => !one.closed && !one.full)
      .map((one) => ({
        value: `run:${one.id}`,
        label: `${one.deliveryWindow}, ${one.label.split(" \u00b7 ")[0]}`,
        car: false,
      })),
    /* The cars already going. A car of its own is one person's trip and
       so never appears in a customer's list, which is right for a
       customer and wrong here: if a car is going at half two, the
       sensible place for this basket is in it. */
    ...cars.map((one) => ({
      value: `run:${one.id}`,
      label: carLabel(one),
      car: false,
    })),
    ...carSlots.map((one) => ({
      value: one.at,
      label: `A car of its own \u00b7 ${one.label}`,
      car: true,
    })),
  ];

  /*
   * What is actually in each basket, by name.
   *
   * A cart keeps item ids, which is what makes rebuilding it exact and
   * also what makes it unreadable: nobody can decide whether to drop the
   * Jay's Diner line from a list of uuids. One lookup for the page rather
   * than one per card, and a line whose item has since been deleted still
   * shows, named as gone, because leaving it out silently would change
   * somebody's order without telling them.
   */
  const wantedIds = [
    ...new Set(
      unhandled.flatMap((cart) =>
        cart.lines
          ? cart.lines.kind === "food"
            ? cart.lines.lines.map((line) => line.itemId)
            : cart.lines.lines.map((line) => line.id)
          : []
      )
    ),
  ];
  const { data: itemRows } = wantedIds.length
    ? await db()
        .from("menu_items")
        .select("id, name, restaurants(name, area)")
        .in("id", wantedIds)
    : { data: [] };
  const noCarTo = new Set(
    areas.filter((one) => !one.sameDay).map((one) => one.id)
  );
  const named = new Map(
    (
      (itemRows ?? []) as {
        id: string;
        name: string;
        restaurants?: { name?: string; area?: string };
      }[]
    ).map((row) => [
      row.id,
      {
        name: row.name,
        shop: row.restaurants?.name ?? "",
        runOnly: noCarTo.has(row.restaurants?.area ?? ""),
      },
    ])
  );
  /*
   * Carts filled before baskets were kept have no lines, only a sentence like
   * "1x Dodo Flatbread Chicken". The kitchen is found by matching those names
   * to the menu, so it is still on the card.
   */
  const sentenceNames = (summary: string): string[] =>
    String(summary ?? "")
      .split(/,\s*(?=\d+x )/)
      .map((part) => part.replace(/^\d+x\s+/, "").trim())
      .filter((part) => part !== "");
  const oldNames = [
    ...new Set(unhandled.filter((cart) => !cart.lines).flatMap((cart) => sentenceNames(cart.summary))),
  ];
  const { data: oldRows } = oldNames.length
    ? await db().from("menu_items").select("name, restaurants(name)").in("name", oldNames)
    : { data: [] };
  const shopOfName = new Map<string, string[]>();
  for (const row of (oldRows ?? []) as unknown as {
    name: string;
    restaurants: { name?: string } | { name?: string }[] | null;
  }[]) {
    const shop = Array.isArray(row.restaurants) ? row.restaurants[0]?.name : row.restaurants?.name;
    if (!shop) continue;
    shopOfName.set(row.name, [...new Set([...(shopOfName.get(row.name) ?? []), shop])]);
  }
  const shopsOf = (cart: SavedCart): string[] =>
    cart.lines
      ? [...new Set(basketOf(cart).map((line) => line.shop).filter((name) => name !== ""))]
      : [...new Set(sentenceNames(cart.summary).flatMap((name) => shopOfName.get(name) ?? []))];

  const basketOf = (cart: SavedCart) =>
    !cart.lines
      ? []
      : cart.lines.kind === "food"
        ? cart.lines.lines.map((line, at) => ({
            at,
            qty: line.qty,
            ...(named.get(line.itemId) ?? {
              name: "No longer on the menu",
              shop: "",
              runOnly: false,
            }),
          }))
        : cart.lines.lines.map((line, at) => ({
            at,
            qty: line.qty,
            ...(named.get(line.id) ?? {
              name: "No longer on the menu",
              shop: "",
              runOnly: false,
            }),
          }));

  const carts =
    cut === "done"
      ? done
      : cut === "bought"
        ? bought
        : cut === "run-closed"
          ? shut
          : open;
  const value = unhandled.reduce((total, cart) => total + cart.value, 0);

  // When the first of the open runs stops taking orders, which is the whole
  // reason a nudge is worth sending now rather than later.
  const closingAt = open
    .map((cart) => runOf(cart))
    .filter((run): run is Batch => run !== null)
    .map((run) => new Date(run.cut_off_at).getTime())
    .sort((a, b) => a - b)[0];

  /** The message for one cart, which depends on whether its run has gone. */
  const messageFor = (cart: SavedCart) =>
    whatsappTo(
      cart.phone,
      stillGoing(cart)
        ? `Hi ${cart.name || "there"}, you had ${cart.summary} in your Sudu cart ` +
            `(${naira(cart.value)}). Still want it? The delivery is going out soon.`
        : `Hi ${cart.name || "there"}, you had ${cart.summary} in your Sudu cart ` +
            `(${naira(cart.value)}). That delivery has gone, but I can put you on the ` +
            `next one. Want me to?`
    );

  /*
   * Why carts get left, counted over the reason that was actually stored.
   *
   * Only the closed ones carry a reason, so this is a tally of the column
   * the card above writes. Nothing is drawn until there is something to
   * read: four weeks of one reason is not a chart, it is a sentence.
   */
  const reasonRows = reasons.data;
  const tally = new Map<string, number>();
  for (const row of (reasonRows ?? []) as { handled_reason: string }[]) {
    const reason = (row.handled_reason || "").trim();
    if (reason === "") continue;
    tally.set(reason, (tally.get(reason) ?? 0) + 1);
  }
  const why = [...tally.entries()]
    .map(([reason, count]) => ({ reason, count }))
    .sort((a, b) => b.count - a.count);
  const whyTotal = why.reduce((sum, one) => sum + one.count, 0);
  const top = why[0] ?? null;

  // The cart the close card is open for, and only one that is on the cut
  // being looked at, so a link somebody kept cannot open a card about a cart
  // that is no longer there.
  const closing = params.close
    ? (carts.find((cart) => cart.id === params.close) ?? null)
    : null;
  const here = cut === "open" ? "/admin/carts" : `/admin/carts?show=${cut}`;

  return (
    <div>
      <AdminLive />
      <PageHeader
        title="Left behind"
        detail={`Carts filled in, never paid for, untouched for ${minutes} minutes or more.`}
        backHref="/admin/more"
        backLabel="More"
      />

      {/* One inverted card, not three white ones. The money is the page: the
          count and what is still catchable are the line under it, because
          neither is worth a card of its own. */}
      <div className="card mb-3.5 border-ink bg-ink text-shell">
        <p className="ticket text-rail-faint">Sitting there right now</p>
        <p className="font-display text-[42px] font-black leading-none">
          {naira(value)}
        </p>
        <p className="mt-0.5 text-[13px] opacity-80">
          {unhandled.length} cart{unhandled.length === 1 ? "" : "s"} ·{" "}
          {open.length === 0
            ? "every delivery they were on has closed"
            : `${open.length} can still make today's delivery`}
        </p>
      </div>

      {/* Three cuts sharing the row evenly, which is how the board draws any
          row of filters on a phone: equal width means no thumb has to find
          the small one. */}
      <div className="mb-3 flex gap-2">
        <Link
          href="/admin/carts"
          className={`pill-admin flex-1 justify-center px-2 ${
            cut === "open" ? "pill-admin-on" : ""
          }`}
        >
          Open <span className="font-mono opacity-60">{open.length}</span>
        </Link>
        <Link
          href="/admin/carts?show=run-closed"
          className={`pill-admin flex-1 justify-center px-2 ${
            cut === "run-closed" ? "pill-admin-on" : ""
          }`}
        >
          Closed <span className="font-mono opacity-60">{shut.length}</span>
        </Link>
        <Link
          href="/admin/carts?show=done"
          className={`pill-admin flex-1 justify-center px-2 ${
            cut === "done" ? "pill-admin-on" : ""
          }`}
        >
          Done <span className="font-mono opacity-60">{done.length}</span>
        </Link>
        {/* What the chasing is actually worth. Without it a cart that
            becomes an order simply disappears, which is also what a bug
            looks like. */}
        <Link
          href="/admin/carts?show=bought"
          className={`pill-admin flex-1 justify-center px-2 ${
            cut === "bought" ? "pill-admin-on" : ""
          }`}
        >
          Chased, bought{" "}
          <span className="font-mono opacity-60">{bought.length}</span>
        </Link>
      </div>

      {cut === "done" && done.length > 0 && (
        <form action={deleteClosedCarts} className="mb-3">
          <ConfirmButton
            tone="bad"
            className="min-h-[44px]"
            confirm={`Yes, delete all ${done.length}`}
          >
            Delete every closed one
          </ConfirmButton>
        </form>
      )}

      {/*
        Nudging the open ones.

        There is no bulk send and there must not be one: WhatsApp opens one
        chat at a time, so what this does is hand over the messages, one per
        person, each already written. Folded away behind the button because
        a list of links standing over the page is the page gone, and open
        with no JavaScript of its own, which is why it is a `details` rather
        than a second copy of the orders page's chase bar.
      */}
      {cut === "open" && open.length > 1 && (
        <details className="soft mb-3 border-volt-line bg-brand-tint p-3.5 [&_summary::-webkit-details-marker]:hidden">
          <summary className="cursor-pointer list-none">
            <span className="block text-sm font-bold">
              Nudge the {open.length} open ones
            </span>
            <span className="hint mt-1 block">
              One WhatsApp each, same message, their own cart link.
              {closingAt !== undefined &&
                ` Ordering closes in ${countdown(closingAt - Date.now())}.`}
            </span>
            <span className="btn-admin btn-admin-sm mt-2.5 inline-flex">
              Nudge all {open.length}
            </span>
          </summary>
          <div className="mt-2.5 flex flex-wrap gap-1.5 border-t-[1.5px] border-volt-line pt-2.5">
            {open.map((cart) => (
              <a
                key={cart.id}
                href={messageFor(cart)}
                target="_blank"
                rel="noopener noreferrer"
                className="btn-admin btn-admin-sm visited:border-mint visited:text-mint"
              >
                {cart.name || "No name"} ↗
              </a>
            ))}
          </div>
          <p className="hint mt-2.5">
            Opened ones go green. Nothing is written down as nudged: the
            message is the nudge.
          </p>
        </details>
      )}

      {carts.length === 0 ? (
        <p className="card p-3.5 text-sm text-muted sm:p-4">
          {cut === "done"
            ? "Nothing closed yet."
            : cut === "bought"
              ? "No cart that was chased has come good yet. Only the ones somebody was told about count here: a basket that went from browse to checkout was never abandoned, and that is an order rather than a rescue."
            : cut === "run-closed"
              ? "Nothing waiting on a delivery that has gone."
              : "Nothing left behind. Every cart with a number on it became an order."}
        </p>
      ) : (
        <Picking>
          <BulkCarts reasons={REASONS.map((one) => one.label)} />
          <ul className="space-y-2.5">
          {carts.map((cart) => {
            const going =
              cut === "done" || cut === "bought" ? false : stillGoing(cart);
            return (
              <li
                key={cart.id}
                data-item
                data-id={cart.id}
                className={`card p-3.5 sm:p-4 ${
                  cut === "open" ? "" : "opacity-[0.72]"
                }`}
              >
                {/* The name and the money on one line, which is the board's
                    whole card in one glance: who, and how much of it is
                    walking away. */}
                <div className="flex items-baseline justify-between gap-2.5">
                  <Tick id={cart.id} name={cart.name || "this cart"} />
                  <h3 className="min-w-0 flex-1 truncate text-[16px] font-bold">
                    {cart.name || "No name given"}
                  </h3>
                  <span className="shrink-0 font-display text-[27px] font-black leading-none">
                    {naira(cart.value)}
                  </span>
                </div>

                {/* One line: how long ago, where they are, and what is in it.
                    The number is on the Call button and the exact minute was
                    a second answer to a question nobody asked. */}
                <p className="hint mt-1 line-clamp-2">
                  {/* Said out loud, because it changes what you open with:
                      a basket is "you left this behind", a conversation is
                      "you started telling the bot and stopped". */}
                  {fromTheChat(cart.summary) && (
                    <span className="font-semibold text-brand-dark">From the chat · </span>
                  )}
                  {agoLabel(cart.updated_at)}
                  {cart.hostel && ` · ${cart.hostel}`}
                  {" "}
                  · {cart.items} item
                  {cart.items === 1 ? "" : "s"} · {cart.summary}
                </p>

                <div className="mt-2.5 flex flex-wrap items-center gap-2">
                  {/* Which kitchen it is from, as a pill, so there is no opening
                      the cart to find out whose food somebody left. */}
                  {shopsOf(cart).map((shop) => (
                    <span key={shop} className="tag bg-ink text-white">
                      {shop}
                    </span>
                  ))}
                  {cut === "bought" ? (
                    <span className="tag bg-mint-tint text-mint">
                      chased, then bought
                    </span>
                  ) : cut === "done" ? (
                    <span className="tag bg-wash text-ink">
                      {cart.handled_reason || "closed"}
                    </span>
                  ) : going ? (
                    <span className="tag bg-brand-tint text-amber-deep">
                      still open
                    </span>
                  ) : (
                    <span className="tag bg-wash text-ink">delivery closed</span>
                  )}
                  {/* Why this number will not be on the open list again,
                      said on the card that took it off. Somebody looking for
                      a person who has stopped appearing starts here. */}
                  {hushNote(cart) !== "" && (
                    <span className="tag bg-wash text-ink">{hushNote(cart)}</span>
                  )}
                  {cart.alerted_at && (
                    <span className="hint ml-auto">In the recap</span>
                  )}
                </div>

                {cut === "bought" ? (
                  /* Nothing to chase and nothing to close. The one useful
                     thing is the order it turned into, where we know it:
                     carts converted before this was recorded have nothing
                     to point at, and a guessed link is worse than none. */
                  <div className="mt-2.5">
                    {cart.converted_order_id ? (
                      <Link
                        href={`/admin/orders/${cart.converted_order_id}`}
                        className="btn-admin min-h-[46px] w-full"
                      >
                        Open the order
                      </Link>
                    ) : (
                      <p className="hint">
                        Paid for before the order was recorded against it.
                      </p>
                    )}
                  </div>
                ) : cut === "done" ? (
                  <div className="mt-2.5 flex flex-wrap items-center gap-2">
                    <form action={reopenCart}>
                      <input type="hidden" name="cart_id" value={cart.id} />
                      <ActionButton className="btn-admin" done="Back on the list ✓">
                        Put it back on the list
                      </ActionButton>
                    </form>
                    <form action={deleteCart}>
                      <input type="hidden" name="cart_id" value={cart.id} />
                      <ConfirmButton
                        tone="bad"
                        className="min-h-[44px]"
                        confirm="Yes, delete it"
                      >
                        Delete
                      </ConfirmButton>
                    </form>
                  </div>
                ) : (
                  <>
                    {/* The message is the one thing to do about a cart, so it
                        is the red one and it is wider than the phone call
                        beside it. A run that has gone cannot be paid for, so
                        there the message is about the next one rather than
                        this one. */}
                    <div className="mt-2.5 flex gap-2">
                      <a
                        href={messageFor(cart)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="btn-admin-go min-h-[46px] flex-[1.5] px-3"
                      >
                        {going ? "Nudge on WhatsApp" : "Offer the next delivery"}
                      </a>
                      <a
                        href={`tel:${cart.phone}`}
                        className="btn-admin min-h-[46px] flex-1"
                      >
                        Call
                      </a>
                    </div>

                    {/*
                      Agreed on WhatsApp, now put it through.
                      
                      This was the gap: the page could message a cart or
                      close it, and everything in between was typed in by
                      hand off a sentence that does not say which counter
                      sold the shawarma. Offered only where the basket kept
                      what was in it, because rebuilding one that did not
                      would mean guessing at a price.
                    */}
                    <div className="mt-2.5">
                      {cart.lines && goingTo.length > 0 ? (
                        <MakeOrder
                          cartId={cart.id}
                          lines={basketOf(cart)}
                          going={goingTo}
                          action={cartToOrder}
                        />
                      ) : cart.lines ? (
                        <p className="hint">
                          Nothing is taking orders just now, so there is
                          nowhere to put this yet.
                        </p>
                      ) : (
                        <p className="hint">
                          Filled before baskets were kept, so this one has to
                          be typed in by hand.
                        </p>
                      )}
                    </div>

                    {/* Saying what came of it opens its own card below the
                        list rather than unfolding here, because the reasons
                        carry a sentence each and five of those under every
                        card is a page nobody can read. */}
                    <Link
                      href={`${here}${cut === "open" ? "?" : "&"}close=${cart.id}#close`}
                      className="btn-admin btn-admin-sm mt-2 w-full border-line text-muted"
                    >
                      Close it ▾
                    </Link>
                  </>
                )}
              </li>
            );
          })}
          </ul>
        </Picking>
      )}

      {/*
        Closing a cart.

        Its own card, outlined in Tomato, because it is a decision about one
        person and it is the only thing on this page that takes a cart off
        the list. One reason at a time, each saying what it actually does,
        and a way out: the commonest thing somebody does after opening this
        is decide they would rather send another message.
      */}
      {closing && (
        <div
          id="close"
          className="card mt-3.5 scroll-mt-4 border-brand p-3.5 sm:p-4"
        >
          <h2 className="font-display text-[22px] font-black uppercase leading-none">
            Close {closing.name || "this"}
            {closing.name ? "'s" : ""} cart
          </h2>
          <p className="hint mt-1">
            What happened? It takes the cart off the list and tells you, later,
            which reason comes up most.
          </p>

          <form action={closeCart}>
            <input type="hidden" name="cart_id" value={closing.id} />
            {REASONS.map((reason) => (
              <label
                key={reason.label}
                className="flex min-h-[56px] cursor-pointer items-start gap-2.5 border-t-[1.5px] border-rule py-3"
              >
                <input
                  type="radio"
                  name="reason"
                  value={reason.label}
                  required
                  className="mt-0.5 size-5 shrink-0 accent-brand"
                />
                <span className="min-w-0 flex-1">
                  <span className="block text-[14.5px] font-semibold">
                    {reason.label}
                  </span>
                  <span className="hint block">{reason.hint}</span>
                </span>
              </label>
            ))}

            <div className="mt-3 flex gap-2">
              <Link href={here} className="btn-admin min-h-[46px] flex-1">
                Cancel
              </Link>
              <ActionButton
                className="btn-admin-go min-h-[46px] flex-[1.4]"
                done="Closed ✓"
              >
                Close the cart
              </ActionButton>
            </div>
          </form>

          {/* None of the five fits. Its own form, because a box and the radios
              above it both named `reason` would send two answers and the
              first one would win. */}
          <form
            action={closeCart}
            className="mt-3 flex gap-2 border-t-[1.5px] border-rule pt-3"
          >
            <input type="hidden" name="cart_id" value={closing.id} />
            <input
              name="reason"
              placeholder="Something else"
              className="field field-admin grow border-[1.5px] border-line"
            />
            <ActionButton className="btn-admin shrink-0" done="Closed ✓">
              Close
            </ActionButton>
          </form>

          {/* A test of your own is not somebody who did not pay, so there is
              no outcome to record. It just goes, and deleting is forever: the
              cart and what was in it are not kept anywhere else. */}
          <form
            action={deleteCart}
            className="mt-3 flex items-center gap-2.5 border-t-[1.5px] border-rule pt-3"
          >
            <input type="hidden" name="cart_id" value={closing.id} />
            <p className="hint flex-1">
              One of your own tests? Deleting is forever. Closing it keeps the
              number and the reason.
            </p>
            <ConfirmButton
              tone="bad"
              className="min-h-[44px] shrink-0"
              confirm="Yes, delete it"
            >
              Delete
            </ConfirmButton>
          </form>
        </div>
      )}

      {/*
        Who is not being nudged, and the way back.

        Two of the five reasons take a number off the chase list: for a
        fortnight, or for good. Neither is visible anywhere else, and a rule
        that quietly removes people is only honest if it can be seen and
        undone. The obvious case is the number that was typed wrong: the
        nudge never arrives, the number gets marked, and that cart would
        never come back without this.

        Folded, with the count in the summary, because on most days the
        answer is a number and not a list.
      */}
      {hushed.length > 0 && (
        <details className="soft mt-3.5 p-3.5 [&_summary::-webkit-details-marker]:hidden">
          <summary className="cursor-pointer list-none">
            <span className="block text-sm font-bold">
              {hushed.length} number{hushed.length === 1 ? "" : "s"} not being
              nudged
            </span>
            <span className="hint mt-1 block">
              Closed as not interested, or as a wrong number. They are left
              off every list on this page and out of the recap. ▾
            </span>
          </summary>
          <ul className="mt-2.5 space-y-2.5 border-t-[1.5px] border-rule pt-2.5">
            {hushed.map((cart) => (
              <li key={cart.id} className="flex flex-wrap items-center gap-2">
                <span className="min-w-0 flex-1">
                  <span className="block text-[14.5px] font-semibold">
                    {cart.name || "No name given"}
                  </span>
                  <span className="hint block">
                    {cart.phone} · {hushNote(cart)}
                  </span>
                </span>
                <form action={nudgeNumberAgain}>
                  <input type="hidden" name="cart_id" value={cart.id} />
                  <ActionButton
                    className="btn-admin btn-admin-sm min-h-[44px] px-3"
                    done="Back on ✓"
                  >
                    Nudge again
                  </ActionButton>
                </form>
              </li>
            ))}
          </ul>
          <p className="hint mt-2.5 leading-[1.5]">
            Nudging again clears the mark on that number and leaves the cart
            closed. A number typed wrong is the usual reason to.
          </p>
        </details>
      )}

      {/* Why they get left, read off the reasons that were actually stored.
          It is the only part of this page that is worth opening on a day
          when nothing is sitting there. */}
      {top && (
        <div className="soft mt-3.5 p-3.5">
          <p className="ticket text-muted">
            Why carts get left · last {CHART_DAYS} days
          </p>
          {why.slice(0, 6).map((one) => (
            <div key={one.reason} className="py-1.5">
              <p className="flex justify-between gap-2 text-[13.5px]">
                <span className="min-w-0 truncate">{one.reason}</span>
                <span className="font-mono">{one.count}</span>
              </p>
              <span className="mt-1 block h-1.5 rounded-full bg-rule">
                <span
                  className="block h-full rounded-full bg-brand"
                  style={{ width: `${Math.round((one.count / top.count) * 100)}%` }}
                />
              </span>
            </div>
          ))}
          <p className="hint mt-2 leading-[1.5]">
            {top.reason} is the commonest, {top.count} of {whyTotal}.
            {top.reason === "Changed their mind on price" &&
              " Price showing up this often is worth a cheaper delivery band, not more nudging."}
            {top.reason === "Did not reply" &&
              " Nudging sooner, while the cart is still warm, is the only thing that moves this one."}
          </p>
        </div>
      )}

      <p className="hint mt-4 leading-[1.5]">
        Nothing here is sent to the customer automatically. The email goes to
        you and the other admins; the message goes when you tap it.
      </p>
    </div>
  );
}

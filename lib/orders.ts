import { db } from "./supabase";
import type { Chosen } from "./picks";
import { carLabel } from "./view";
import {
  claimLeader,
  getSharedGroup,
  joinableGroup,
  openGroupFor,
  startSharedGroup,
} from "./groups";
import { feeFor, isCar, sameDayFee, splitFee, tripFee, type Band } from "./fees";
import { feeOnTrip } from "./trip-fee";
import { carGoesOn } from "./areas";
import {
  applyWanted,
  emptiesIt,
  somethingChanged,
  whyNotChangeable,
  type WantedQty,
} from "./order-change";
import { DAY_NAMES, opensOn, weekdayOf } from "./open-days";
import { activeBands, cardOn, hoursByDay, safeSettings, sameDayPricing } from "./settings";
import {
  activePromotion,
  checkCoupon,
  couponLabel,
  offerWording,
  useCoupon,
  type CouponCheck,
} from "./coupons";
import { offerShare, type LiveOffer } from "./offers";
import { lookupColumn } from "./links";
import { cartConverted } from "./carts";
import { allowedOn, onlyDaysOr } from "./only-days";
import { blockedByOff, offNamesFor } from "./off-items";
import { emailAdmins } from "./email";
import { tellAdmin } from "./admin-alerts";
import { renderEmail, renderText, type Block } from "./email-html";
import { siteUrl } from "./admin-templates";
import { naira, orderRef } from "./money";
import { SLOT_LABEL } from "./config";
import { lagosToday, runDateLabel, weekdayLabel } from "./time";
import {
  countersStillAhead,
  createSameDayBatch,
  carsOnOffer,
  getBatch,
  isOrderable,
  nobodyToDrive,
  orderCounts,
  runGoingOn,
} from "./batches";
import { OUT_SAID, RUN_INSTEAD_SAID } from "./one-driver";
import { bandsFor, isSkincareBatch } from "./skincare";
import { counterHolding } from "./counter";
import { takingLastMinute } from "./last-minute";
import { withIce, withoutIce } from "./ice";
import {
  asACar,
  areaOfCart,
  itemsNeedingIce,
  stepFeeOfEach,
} from "./areas-server";
import { feeAcross } from "./value-bands";
import { feeRidingAlong, type StepFee } from "./step-fee";
import { realPromoter } from "./promoters";
import { creditFor, creditToUse, spendCredit } from "./referrals";
import { containersIn, pctOf } from "./containers";
import { key as priceKey, linePrice, type AsItem, type ChosenOption } from "./pricing";
import { freeFromPairs, pairQualifies, sellingNow, type DealRow } from "./deals";
import { isExampleNumber, ordersLately, TOO_MANY } from "./guard";
import { areasOfRun, runCovers } from "./areas";
import { runCarries } from "./run-places";
import { shutOn } from "./open-days";
import { stageIndex } from "./stages";
import { deliverySlots, sameInstant, type Slot } from "./same-day";
import { normalisePhone } from "./phone";
import { newPin } from "./customer-auth";
import type {
  Batch,
  CartLine,
  GroupMode,
  MenuItem,
  Order,
  OrderItem,
  OrderGroup,
} from "./types";

export type PlaceOrderInput = {
  batchId: string;
  name: string;
  phone: string;
  hostel: string;
  lines: CartLine[];
  /** Which front door this came through: the website, the app, or the
   *  chat. Left out by anything older, which reads as unknown rather than
   *  as a guess. */
  source?: "app" | "web" | "bot" | "desk";
  /** Somebody abroad is paying by card, in their money. Left out for the
   *  naira that nearly every order is paid in. */
  payCurrency?: "GBP" | "USD";
  /** Present when one person is carting for several (addendum §2). */
  groupMode?: GroupMode | null;
  /** The bag of ice block has already been dealt with by whoever is
   *  placing this. A shared delivery is one boot, so it carries one bag
   *  however many of the people in it ordered ice cream, and the close
   *  puts that bag on one of the orders itself. */
  iceDone?: boolean;
  /** Transfer, or a card link sent by hand over WhatsApp. */
  paymentMethod?: "transfer" | "card";
  /** Whether one person collects every bag, or everyone collects their own. */
  collectMode?: "leader" | "each";
  /** The others in a group order, with their own number and block if given. */
  people?: {
    name: string;
    phone: string;
    hostel: string;
    /** How that person pays their own share, in a split group. */
    pays?: "transfer" | "card";
  }[];
  /** Anything the customer asked for, in their own words. */
  customerNote?: string;
  /** Who they say they heard about the shop from, as a promoter's code.
   *  Empty is a real answer: most people are nobody's referral. */
  heardFrom?: string;
  /** And in their own words, from the box under "Somewhere else". */
  heardSaid?: string;
  /** The channel that brought them: "google", "instagram", "whatsapp". A
   *  place, not a person, and nobody is paid for it. Worked out from the
   *  link they arrived on or the site that sent them. */
  cameFrom?: string;
  /** How they found their way to this food on the site: "picker: Pizza",
   *  "starter cart". A label for the shop to read, never a rule. */
  via?: string;
  /**
   * A code nobody typed: the one a promoter's own link carries.
   *
   * Held apart from `coupon` because a typed code that does not work has to
   * say so, and one that arrived on a link must never fail an order. A
   * returning customer opening a first-order link, or a cart that already
   * has a promotion on it, simply pays the ordinary fee.
   */
  autoCoupon?: string;
  /** A discount code typed at checkout. */
  coupon?: string;
  /** They ticked the box to spend their referral wallet on this order.
   *  How much is spent is never taken from the browser: the balance is
   *  read here, and no more than is in it is ever taken. */
  useCredit?: boolean;
  /** The order whose join link they opened, so their food rides along with it. */
  joinOrderId?: string;
  /** Start a shared delivery that friends can add to for the next fifteen
   *  minutes. Nobody in one has a delivery fee until it closes. */
  shareDelivery?: boolean;
  /** The group this order is joining, from the link. The group already
   *  exists, and already knows which car it is on. */
  partyId?: string;
  /** Set only by the browser that made the link, so the group learns whose
   *  it is the moment its leader orders. */
  partyLeader?: boolean;
  /** Same day instead of a run: the instant they asked for it to land. A car
   *  goes out for this order alone, priced on the same day ladder. */
  deliverAt?: string;
  /** A share worked out by a shared delivery when it closed. The order cannot
   *  work this out for itself: it depends on who else ended up in the car. */
  fixedFee?: number;
  /** Buying it for somebody else. Whoever pays stays the customer, because
   *  it is their money being chased and their PIN; this is only where the
   *  food goes and who is called when it lands. The block on the order is
   *  the recipient's, since that is where it is going either way. */
  giftTo?: { name: string; phone: string };
  /** The box this came out of, so analytics can say which one anybody
   *  wanted. Nothing about money depends on it. */
  boxId?: string;
  /** Set only by the close of a group, making the orders it exists to make.
   *  By then the group is closed, so the ordinary "can I still join this?"
   *  lookup says no and the order fell back to being a lone one on a run
   *  whose cut off had passed, which then refused it. The close is the shop
   *  finishing what the group started, so it rides that run either way. */
  closingGroup?: boolean;
};

/**
 * Orders that are not really orders any more.
 *
 * Refunded money went back, and cancelled never left: neither is food
 * anybody is buying, so neither belongs in a count, on a run sheet or in a
 * day's takings. Kept in one place so that adding a third kind of gone is
 * one edit rather than a hunt through twenty queries.
 */
export const NOT_ORDERS = ["refunded", "cancelled"] as const;
export const NOT_ORDERS_SQL = `(${NOT_ORDERS.join(",")})`;

/** Refunded or cancelled: not food anybody is buying. */
export const isGone = (status: string): boolean =>
  (NOT_ORDERS as readonly string[]).includes(status);

/**
 * Money that has actually arrived.
 *
 * Not simply "anything that is not pending", which is how a cancelled order
 * came to be counted as paid: the dashboard said ten paid where three people
 * had paid, and a run sheet said seven. Gone is gone before it is anything
 * else.
 */
export const isPaid = (status: string): boolean => !isGone(status) && status !== "pending";

export type PlaceOrderResult =
  | { ok: true; orderId: string; groupId?: string; sharedGroupId?: string }
  | { ok: false; error: string };

type PricedOption = { id: string; name: string; price_delta: number };
export type PricedLine = CartLine & {
  item: MenuItem;
  options: PricedOption[];
  /** Base price plus every chosen option, per unit. */
  unitPrice: number;
};

/**
 * Is that time still on offer?
 *
 * A page left open since the morning will still be showing this morning's
 * times, and the prices beside them. Both are checked here against the real
 * clock, because the one on the customer's phone is whatever it was when the
 * page loaded.
 */
async function checkSameDay(
  wanted: string
): Promise<{ slot: Slot; pricing: Awaited<ReturnType<typeof sameDayPricing>> } | { error: string }> {
  if (((await safeSettings()).same_day_on || "") !== "on") {
    return { error: "Same day delivery is not running today. Pick a delivery instead." };
  }


  // By the moment rather than by the text: a time kept in the database comes
  // back written differently from the one the code wrote, and comparing the
  // strings refused an order for a slot that was hours away.
  const slot = deliverySlots(
    new Date(),
    await hoursByDay(),
    (await safeSettings()).order_horizon_days || 7
  ).find((one) =>
    sameInstant(one.at, wanted)
  );
  if (!slot) {
    return {
      // No hour named: the day can be extended in admin and this would then
      // be arguing with the dropdown beside it.
      error: "That time has gone. Pick another time, or put it on a delivery.",
    };
  }

  // One driver. While she is out with tonight's run there is nobody left
  // to drive today's car, however long this page has been open. This is
  // the gate that matters: the pages stop offering today's times, and this
  // stops one being bought by somebody who was already on the checkout.
  // Only today's: tomorrow was never the thing that clashed. See
  // lib/one-driver.ts.
  // Two reasons a day might not take a car, and they are different
  // sentences: a run is going that day anyway and this would be a dearer
  // version of the same drive, or she is out with the boot full right
  // now and cannot come back for one bag.
  if (await nobodyToDrive(slot.date, slot.at)) {
    return {
      error: (await runGoingOn(slot.date)) ? RUN_INSTEAD_SAID : OUT_SAID,
    };
  }

  return { slot, pricing: await sameDayPricing() };
}

/**
 * The only place an order is priced. The cart posts item ids and quantities;
 * prices, the fee band and the discount are all read from the database here,
 * so a tampered cart cannot buy anything cheaply.
 */
export async function placeOrder(input: PlaceOrderInput): Promise<PlaceOrderResult> {
  const phone = normalisePhone(input.phone);
  if (!phone) return { ok: false, error: "That phone number doesn't look right." };

  const name = input.name.trim();
  if (name.length < 2) return { ok: false, error: "Please enter your name." };

  // The number printed as an example on every phone field on the site. A
  // script filling a form takes the example as the answer, and a person who
  // really owns it can say so to us rather than being told their order
  // failed for no reason.
  if (isExampleNumber(phone)) {
    return {
      ok: false,
      error: "That is the example number. Put your own in so we can reach you.",
    };
  }

  // A person orders lunch once, or twice if they forgot the drinks. Past
  // that in ten minutes it is a loop, and a run sheet full of orders nobody
  // placed is worse than a refusal somebody can read.
  if ((await ordersLately(phone)) >= TOO_MANY) {
    return {
      ok: false,
      error:
        "That is a lot of orders from one number in a few minutes. " +
        "Give it ten minutes, or message us and we will put it through.",
    };
  }

  const hostel = input.hostel.trim();
  if (hostel.length < 1) return { ok: false, error: "Please enter your hostel or block." };

  /*
   * Buying it for somebody else.
   *
   * The payer stays the customer, because it is their money being chased,
   * their PIN and their order history. This is only who is fed and who is
   * called when the food is at the block, and the block on the order is
   * already the recipient's because that is where it is going.
   *
   * Refused rather than half-accepted if the number is wrong: a gift with a
   * bad number is a bag at a block with nobody to call, which is the one
   * outcome worse than not taking the order.
   */
  const gift = (() => {
    const to = input.giftTo;
    if (!to) return null;
    const toName = to.name.trim();
    const toPhone = normalisePhone(to.phone);
    return toName.length >= 2 && toPhone ? { name: toName, phone: toPhone } : null;
  })();

  if (input.giftTo && !gift) {
    return {
      ok: false,
      error:
        "Check the name and number of whoever it is going to. They are the " +
        "ones we call when it is at their block.",
    };
  }

  // A gift to your own number is not a gift, it is your order with extra
  // typing, and it would have the driver ringing the payer twice.
  if (gift && gift.phone === phone) {
    return {
      ok: false,
      error: "That is your own number. Leave the gift part off if it is for you.",
    };
  }

  // Same day makes its own trip rather than joining one, so the batch is
  // created here instead of chosen. Checked against the real clock, because a
  // page left open since this morning will still be offering this morning's
  // times.
  const sameDay = input.deliverAt ? await checkSameDay(input.deliverAt) : null;
  if (sameDay && "error" in sameDay) return { ok: false, error: sameDay.error };

  // Priced here, before anything commits to a car, because an order that
  // cannot go at all should be refused before a car is made for it.
  /*
   * The bag of ice block, where anything here has to travel on ice.
   *
   * Put on here rather than trusted from the browser: a cart is written
   * on a phone and a phone can leave it off. One bag for the order
   * however many tubs are in it, and it is not asked for, because an
   * order that needs it and does not have it arrives melted. See
   * lib/ice.ts.
   */
  const iceItem = (await safeSettings()).ice_item_id ?? "";
  if (!input.iceDone) {
    input = {
      ...input,
      lines: withIce(input.lines, await itemsNeedingIce(), iceItem, (itemId) => ({
        menu_item_id: itemId,
        qty: 1,
      })),
    };
  }

  const priced = await priceLines(input.lines);
  if ("error" in priced) return { ok: false, error: priced.error };

  // How far the car has to go, which decides both what delivery costs and
  // what this order is allowed to go on. Looked up here rather than trusted
  // from the browser: a cart is written on a phone and a phone can say
  // anything, and this is the sentence the bill comes from.
  /*
   * The bag of ice is not a counter the car goes to.
   *
   * It is bought beside the ice cream it travels with, so it must not
   * decide anything about the trip: not how far the car goes, and above
   * all not which ladder the cart is priced on. Sitting on a shelf that
   * prices by what the shopping comes to, a twelve hundred and fifty
   * naira bag would have dragged a Domino's order onto the market
   * ladder and added four thousand to it. See lib/ice.ts.
   */
  let where = await areaOfCart(placesIn(withoutIce(priced.lines, iceItem)));
  /*
   * What is priced by the cool box rather than by the container.
   *
   * Fantasy ice cream is small and the people who buy it buy a lot: the
   * container ladder would call fifteen of them fifteen takeaway boxes. On
   * the item rather than the shop, because it sits in Sudu Shop beside
   * kettles and bedsheets and none of those is sold by the cool box.
   */
  const byBox = await stepFeeOfEach();

  // Three hours is the whole promise of a car of its own: fetch it, drive it
  // over. An hour each way to somewhere further out eats that before the
  // kitchen has started, so a far order rides a run or it waits, rather than
  // being a promise broken on the day.
  if (sameDay && !where.sameDay) {
    const far = where.all.find((one) => !one.sameDay);
    return {
      ok: false,
      error:
        `${far?.name ?? "That restaurant"} is too far for a car of its own. ` +
        "It goes on a delivery, so pick one and everything travels together.",
    };
  }

  /*
   * And not on a day the car cannot go there.
   *
   * An area can take a car of its own and still only on certain days: Ajah
   * does, on the day the shop is already going that way. The checkout stops
   * offering those windows, and this stops one being bought by anything
   * that did not ask the checkout. Before the car is made, so a refusal
   * does not leave an empty trip behind it.
   */
  if (sameDay && !carGoesOn(where.all, sameDay.slot.date, opensOn)) {
    const shut = where.all.find(
      (one) => one.id !== "" && !opensOn(one.sameDayDays ?? "", sameDay.slot.date)
    );
    return {
      ok: false,
      error:
        `We do not drive to ${shut?.name ?? "there"} on a ` +
        `${DAY_NAMES[weekdayOf(sameDay.slot.date)]}. ` +
        "Pick a delivery, or another day.",
    };
  }

  // A party that is already going has a car. Whoever ordered first chose it,
  // for a time or for a run, and everybody after rides in that one: letting a
  // joiner pick their own would be two cars, which is not sharing a delivery.
  const party = input.partyId
    ? ((await joinableGroup(input.partyId)) ??
      (input.closingGroup ? await getSharedGroup(input.partyId) : null))
    : null;
  if (input.partyId && !party) {
    // Closed, gone, or never there. The order still goes through, alone and
    // at the full fee, which is right: refusing it would be worse. But it is
    // the exact moment somebody's food quietly leaves their friends behind,
    // so it is never silent again.
    console.error("group not joinable, ordering alone:", input.partyId);
  }

  // A counter goes in one car a week and food goes this afternoon, so a
  // basket holding both cannot be one order. The shelf and the menu are kept
  // apart everywhere somebody can reach them, and this is the last door:
  // priced on the food ladder, a cleanser would go out on a run at a fee
  // nobody set, on a day nobody said.
  //
  // Which counter, rather than whether: with two of them the answer has to
  // name the one whose car this basket belongs on, or a pharmacy basket
  // would be waved onto the skincare drop.
  const mixed = await counterHolding(input.lines.map((line) => line.menu_item_id));
  if (mixed && input.deliverAt === undefined && !input.partyId) {
    const car = await getBatch(input.batchId);
    if (!car || (car.kind ?? "run") !== mixed.kind) {
      const what = mixed.fallbackName.toLowerCase();
      return {
        ok: false,
        error:
          `${mixed.fallbackName} comes on its own car, once a week, so it ` +
          `cannot go on a food run. Order it from the ${what} shelf and your ` +
          "food here.",
      };
    }
  }

  const batch = party
    ? await getBatch(party.batch_id)
    : sameDay
      ? await createSameDayBatch({
          deliverAt: sameDay.slot.at,
          label: sameDay.slot.day === "today" ? `Today, ${sameDay.slot.label}` : sameDay.slot.label,
        })
      : await getBatch(input.batchId);

  if (!batch) return { ok: false, error: "That batch no longer exists." };

  /*
   * A run that has closed but has not been shopped yet is charged as a
   * car. The food is not bought, the trip is about to be made, and this
   * order is buying driving at the moment the shop happens to be doing
   * it rather than sharing a trip planned around everybody. The ladders
   * are swapped rather than the sum, so everything downstream, the ice
   * cream riding along and the mixed carts included, prices itself.
   */
  if (takingLastMinute(batch) && !sameDay && !party) where = asACar(where);

  // A run is a car with a route. It always passes Sangotedo and it goes
  // anywhere else only because somebody said so when it was made, so a
  // Thursday run that was never going to Lekki cannot pick up a Lekki order
  // because somebody put one in the basket.
  if (!sameDay && !isSkincareBatch(batch) && !runCovers(batch.areas ?? "", where.all)) {
    const missed = where.all.find(
      (one) => !areasOfRun(batch.areas ?? "").includes(one.id)
    );
    return {
      ok: false,
      error:
        `That delivery is not going to ${missed?.name ?? "that area"}. ` +
        "Pick one that does, or take those things out.",
    };
  }
  // Some runs are one counter's run: a car queuing at Domino's all evening
  // is not also fetching from Chicken Republic. Runs only, because a car of
  // its own goes wherever the person who paid for it asked.
  /*
   * A counter that will be shut when the car gets there.
   *
   * D.O Bowls opens Monday to Friday, and nothing anywhere knew it, so a
   * Saturday run would take the order and the first anybody heard of the
   * problem was a driver standing outside a locked door. Checked against
   * the day the car actually goes, which is the delivery date on a same
   * day trip and the run's date on a shared one.
   */
  const goingOn =
    batch.kind === "same_day" && batch.deliver_at
      ? String(batch.deliver_at).slice(0, 10)
      : batch.run_date;

  // A deal that is only for certain days is judged by the day the food lands.
  const wrongDay = priced.lines.find(
    (line) => !allowedOn((line.item as { only_days?: string }).only_days, goingOn)
  );
  if (wrongDay) {
    const day = onlyDaysOr((wrongDay.item as { only_days?: string }).only_days);
    return {
      ok: false,
      error: `${wrongDay.item.name} is only for ${day} deliveries. Pick a ${day} delivery or take it out of the cart.`,
    };
  }

  const closed = await shutOn(placesIn(priced.lines), goingOn, async (ids) => {
    const { data } = await db().from("restaurants").select("name, open_days").in("id", ids);
    return (data ?? []) as { name: string; open_days?: string | null }[];
  });
  if (closed) {
    return {
      ok: false,
      error:
        `${closed.name} is closed on ${closed.day}s, so nothing from there can ` +
        `come on this one. Pick another day, or take those things out.`,
    };
  }

  if (
    !sameDay &&
    !isSkincareBatch(batch) &&
    !runCarries(batch.only_places ?? "", placesIn(priced.lines))
  ) {
    return {
      ok: false,
      error:
        "That delivery is not stopping at every restaurant in this cart. " +
        "Pick one that is, or take those things out.",
    };
  }
  /*
   * A counter she has already been to.
   *
   * On a last minute order this is the whole rule: the run closed hours
   * ago and is still worth ordering onto because the food has not been
   * bought, and the moment a stop is ticked off it is behind her. Checked
   * against the shop's own record rather than the list the browser was
   * handed, which may be a minute old and is in any case a browser.
   */
  if (takingLastMinute(batch) && !sameDay && !party) {
    const ahead = await countersStillAhead(batch);
    if (ahead === null || !runCarries(ahead, placesIn(priced.lines))) {
      return {
        ok: false,
        error:
          "That delivery has already been to one of these counters, so it cannot " +
          "pick this up. Put it on the next delivery, or ask for a car of its own.",
      };
    }
  }

  if (!sameDay && !party && !isOrderable(batch)) {
    return { ok: false, error: "That batch has closed. Pick the next one." };
  }
  // The close can run past a cut off, and has to: a group's clock is allowed
  // to end on the cut off itself, and the run is marked closed the moment it
  // passes. Closed is not gone. What matters is whether the food can still be
  // bought, so this rides until the bags are in the car.
  if (
    input.closingGroup &&
    (batch.status === "delivered" ||
      batch.status === "cancelled" ||
      stageIndex(batch.stage) >= stageIndex("on_the_road"))
  ) {
    return {
      ok: false,
      error:
        "That delivery has already left, so this food could not be ordered onto it. " +
        "Put it on the next one.",
    };
  }

  const capacityError = await checkCapacity(batch);
  if (capacityError) return { ok: false, error: capacityError };

  // Delivery is priced from whatever bands the admin has set, read here so a
  // price change takes effect on the next order and not on a redeploy. Which
  // ladder is a fact about two things: how far the car has to go, and whether
  // it is the weekly skincare drop, which has one of its own.
  const bands = isSkincareBatch(batch) ? await bandsFor(batch) : where.bands;
  const customerNote = (input.customerNote ?? "").trim();
  const returning = await isReturningCustomer(phone);

  // A promotion prices the delivery itself rather than taking money off it,
  // so it is settled before anything else: "Domino's delivery is 2,000" is a
  // price, not a discount, and five items or one it is the same price.
  const promotion = await activePromotion({
    restaurantIds: placesIn(priced.lines),
    itemIds: priced.lines.map((line) => line.menu_item_id),
    lineChoices: priced.lines.map((line) => line.options.map((one) => one.name)),
    items: countItems(priced.lines),
    batchId: batch.id,
    deliverAt: batch.kind === "same_day" ? batch.deliver_at : null,
    // The day the food lands on, so a day-pinned offer is judged by when
    // it arrives rather than by what day it is while somebody orders.
    onDay: batch.run_date,
    returning,
  });

  // One offer to a checkout. An automatic one has already claimed the slot,
  // so a typed code is refused rather than stacked, and told why: "that code
  // is not in use" would read as the code being broken.
  if (promotion && input.coupon?.trim()) {
    return {
      ok: false,
      error:
        `${promotion.coupon.note.trim() || "An offer"} is already on this order, ` +
        "and only one offer applies at a time.",
    };
  }

  // The code a promoter's link carries, taken up only when there is room for
  // it. A promotion has already claimed the one offer this order gets, so
  // under one the link is worth nothing and says nothing.
  const linkCode = promotion ? "" : (input.autoCoupon ?? "").trim();

  // A discount code is checked against this order's own delivery, so "free
  // delivery" is worth what delivery actually costs here and no more. The
  // check happens against the fee the order is about to be charged.
  //
  /*
   * Through the one question, and off the ladders this cart is actually
   * charged.
   *
   * It asked the run's ladder even on a car, so a free-delivery code on a
   * car of its own was worth the wrong amount. Fixing that by fetching
   * the shop's plain ladders would have been a worse bug in the same
   * place: the real ones have the distance and the second stop already
   * added to every rung, which is why a six item car across Ajah and
   * Sangotedo is ten thousand and not the eight and a half the bare
   * ladder says. `where` is those ladders, so `where` is what is asked.
   */
  const couponFee = tripFee(batch, countItems(priced.lines), {
    run: bands,
    car: where.sameDayBands,
    urgentExtra: where.urgentExtra,
    urgent: sameDay !== null && !("error" in sameDay) && sameDay.slot.urgent,
  });
  const coupon = input.coupon?.trim()
    ? await checkCoupon({
        code: input.coupon,
        fee: couponFee,
        food: countFood(priced.lines),
        returning,
        batchId: batch.id,
        restaurantIds: placesIn(priced.lines),
      })
    : null;
  if (coupon && !coupon.ok) return { ok: false, error: coupon.error };

  // And the link's own code, under the same rules but silently. A typed code
  // that fails is worth an error, because somebody typed it and is waiting to
  // hear. One that arrived on a link is not: they were told "₦500 off your
  // first delivery", they are on their fourth, and the order goes through at
  // the ordinary price rather than refusing to be placed at all.
  const fromLink =
    !coupon && linkCode !== ""
      ? await checkCoupon({
          code: linkCode,
          fee: couponFee,
          food: countFood(priced.lines),
          returning,
          batchId: batch.id,
          restaurantIds: placesIn(priced.lines),
        }).catch(() => null)
      : null;
  const earned = coupon?.ok ? coupon : fromLink?.ok ? fromLink : null;

  // Card is only offered while the shop has it switched on, whatever an old
  // page or an old app sends.
  const cardAllowed = cardOn(await safeSettings());
  const paymentMethod = cardAllowed ? input.paymentMethod ?? "transfer" : "transfer";
  const collectMode = input.collectMode ?? "leader";

  // A join is honoured only when that order is really on this run and the run
  // is still taking orders. A stale link from last Friday simply prices as an
  // ordinary order rather than failing the checkout.
  const joined = input.joinOrderId ? await rootOrder(input.joinOrderId) : null;
  const joinRootId =
    joined && joined.batch_id === batch.id && !isGone(joined.status)
      ? joined.id
      : null;

  // A shared delivery, either joined or started here. Everybody in one waits
  // for it to close before they have a delivery fee at all, because the fee
  // depends on who else turns up and what they order between them.
  // A group can pick a time like anybody else. The fee waits for the close
  // either way, and is split evenly off whichever ladder its car belongs to.
  const sharedGroupId = party
    ? party.id
    : input.partyId
      ? null // The link has closed or gone. This is an ordinary order.
      : sameDay
      ? null
      : joinRootId
        ? (await openGroupFor(joinRootId))?.id ?? null
        : input.shareDelivery && input.groupMode !== "split"
          ? await startSharedGroup({ batch, phone, name, hostel })
          : null;

  /*
   * What their referral wallet pays towards this order.
   *
   * Read here rather than taken from the browser: the box at the checkout
   * is a request, and this is the answer. Never more than is in the
   * wallet, and never more than the food comes to, because the fee is
   * what holds the car up and the shop does not discount it. Whatever
   * will not fit stays in the wallet for the next order.
   *
   * Not on a split group, where one order is several bills and a balance
   * belongs to one of them: that needs its own answer and does not have
   * one yet.
   */
  const spending =
    input.useCredit && input.groupMode !== "split"
      ? creditToUse(
          await creditFor(phone).catch(() => 0),
          Math.max(0, countFood(priced.lines) - (earned?.discount ?? 0))
        )
      : 0;

  const result =
    input.groupMode === "split"
      ? await placeSplitGroup({
          batch,
          phone,
          name,
          hostel,
          lines: priced.lines,
          coupon: earned,
          paymentMethod,
          collectMode,
          people: input.people ?? [],
          bands,
          customerNote,
          cameFrom: input.cameFrom,
          promotion: promotion ? { code: promotion.coupon.code, offer: promotion.offer } : null,
        })
      : await placeSingleOrder({
          batch,
          phone,
          name,
          hostel,
          lines: priced.lines,
          coupon: earned,
          source: input.source,
          cameFrom: input.cameFrom,
          via: input.via,
          payCurrency: input.payCurrency,
          joinRootId: sameDay ? null : joinRootId,
          sharedGroupId,
          gift,
          boxId: input.boxId,
          creditOff: spending,
          // A promotion is the price, so it wins over the ladder and over the
          // same day pricing alike. A share worked out by a group that has
          // closed still wins over it: by then the money is decided.
          // A promotion prices delivery outright and wins. Under it, a
          // kitchen that charges by what the shopping comes to rather than
          // by how many things it is: a market trip is one trip and two
          // bags, and the container ladder would call it eleven containers.
          fixedFee:
            input.fixedFee ??
            (promotion && !sharedGroupId
              ? promotion.fee
              : where.valueBands.length > 0 && !sameDay && !party
                ? // Two errands, two fees. The market half pays by what the
                  // shopping comes to and the restaurant half by how much of
                  // the car it fills, and the bill is the two added. Neither
                  // half can underpay for the other.
                  feeAcross({
                    // What is priced by the cool box is priced by the cool
                    // box and by nothing else. Counting it here as well
                    // charged the same tubs twice: once by what they came
                    // to and again by the box they travel in.
                    marketFood: countFood(
                      onlyFrom(
                        drivingLines(priced.lines, byBox),
                        where.byValueKitchens,
                        true
                      )
                    ),
                    restaurantFee: feeOfHalf(
                      onlyFrom(
                        drivingLines(priced.lines, byBox),
                        where.byValueKitchens,
                        false
                      ),
                      batch.flash_fee,
                      // The plain ladder. The trip is added once below,
                      // for the whole order; taking the one with it
                      // already in charged a cart holding both a market
                      // and a kitchen for the same car twice.
                      where.baseBands
                    ),
                    bands: where.valueBands,
                  }) + where.dearest.runExtra + where.mixedExtra
                : /*
                   * What rides along, priced by the cool box.
                   *
                   * Fantasy ice cream is small and the people who buy it
                   * buy a lot, and the container ladder would call fifteen
                   * of them fifteen takeaway boxes. It is not a stop the
                   * car makes for its own sake either: it is grabbed on
                   * the way past, so the trip is the dearer of the two
                   * rather than the sum. Three pizzas and an ice cream
                   * pays for the pizzas; sixty ice creams and one pizza
                   * pays for four cool boxes.
                   */
                  stepsIn(priced.lines, byBox) !== null && !sameDay && !party
                  ? feeRidingAlong({
                      stepCount: countOf(priced.lines, byBox),
                      steps: stepsIn(priced.lines, byBox),
                      otherFee: feeOfHalf(
                        drivingLines(priced.lines, byBox),
                        batch.flash_fee,
                        // The plain ladder. The trip is added once below,
                        // for the whole order.
                        where.baseBands
                      ),
                    }) + where.dearest.runExtra + where.mixedExtra
                  : undefined),
          promotionCode: promotion?.coupon.code ?? null,
          sameDayFee: sameDay && !party
            ? // The ice cream rides along on a car of its own exactly as it
              // does on a run: out of the container count, and the trip is
              // the dearer of what the car went for and what the cool boxes
              // come to.
              feeRidingAlong({
                stepCount: countOf(priced.lines, byBox),
                steps: stepsIn(priced.lines, byBox),
                otherFee: sameDayFee(
                  countItems(
                    countOf(priced.lines, byBox) === 0
                      ? priced.lines
                      : drivingLines(priced.lines, byBox)
                  ),
                  sameDay.slot.urgent,
                  // The ladder as this cart is charged it, distance and all.
                  // A car of its own only goes to areas that allow one, so
                  // this is the home ladder unless an area says otherwise.
                  where.sameDayBands,
                  where.urgentExtra
                ),
              })
            : null,
          groupMode: input.groupMode ?? null,
          paymentMethod,
          collectMode,
          people: input.people ?? [],
          bands,
          customerNote,
        });

  if (!result.ok) return result;

  /*
   * And out of the wallet, written against the order that spent it.
   *
   * After the order rather than before: a balance taken off an order
   * that then failed to save is money gone with nothing to show for it,
   * and the wallet is the one part of this nobody else can see to check.
   * Awaited, because the order page reads the balance back.
   */
  if (spending > 0) {
    await spendCredit({ phone, amount: spending, orderId: result.orderId });
  }

  if (earned) await useCoupon(earned.coupon.code);
  // A promotion counts its uses too, because the cap on how many orders it is
  // good for is the cap on how much you can carry. In a split group it is one
  // use per person, since each of them paid the offer price.
  if (promotion && !sharedGroupId) {
    const heads =
      input.groupMode === "split" ? Math.max(1, (input.people ?? []).length + 1) : 1;
    for (let taken = 0; taken < heads; taken += 1) {
      await useCoupon(promotion.coupon.code);
    }
  }
  // The person who made the link is the one who can close it. Until they
  // order, the group only knows their first name; now it knows their number,
  // so every other page can tell who the leader is without being told.
  if (party && input.partyLeader) await claimLeader(party.id, phone);
  await bindCustomer({
    phone,
    name,
    hostel,
    returning,
    paymentMethod,
    heardFrom: input.heardFrom ?? "",
    heardSaid: input.heardSaid ?? "",
    cameFrom: input.cameFrom ?? "",
  });
  // The cart behind this order is no longer abandoned, and the admins are told
  // rather than having to keep refreshing. Neither can fail the order.
  await cartConverted(phone, batch.id).catch(() => {});
  // Not in a shared delivery. An order in one is half an order: it has no
  // delivery fee yet, nobody can pay it, and there may be three more coming
  // in the next ten minutes. Telling the admins now means a mail each, every
  // one of them showing a total that is about to change, for a car nobody can
  // start buying for yet. The group sends one mail when it closes, which is
  // the moment there is something to act on.
  if (!party) {
    // Awaited, not left running. A serverless function is frozen the moment
    // it answers, so a floating promise is a promise the host is entitled to
    // throw away: the website usually got away with it and the app, which
    // returns its JSON and stops, did not. It never throws and it never
    // fails an order, so waiting for it costs a moment and nothing else.
    await announceOrder({
      orderId: result.orderId,
      name,
      phone,
      hostel,
      batch,
      items: countItems(priced.lines),
      note: customerNote,
    });
  }
  return result;
}

/**
 * Looks every line up in the database, including the chosen size and flavour.
 * Nothing about price comes from the browser: a large pepperoni costs what the
 * menu says a large pepperoni costs.
 */
/**
 * What a cart would come to, without placing anything.
 *
 * The chat needs a bill before anybody commits, and a bill it worked out
 * itself is a bill that can disagree with the till. So this is the till,
 * asked a question instead of told to do something: the same priced lines,
 * the same container count, the same ladder, the same floors, the same
 * extra for a far kitchen and the same same-day pricing for a car of its
 * own.
 *
 * Nothing here writes anything down. It is the one honest way to say what
 * something costs before it exists.
 */
export type Quote = {
  lines: {
    name: string;
    said: string;
    qty: number;
    each: number;
    total: number;
    /** The counter it comes from, by name: a bill that does not say where
     *  each thing is coming from is a bill nobody can check. */
    shop: string;
  }[];
  food: number;
  fee: number;
  total: number;
  /** How much of the car it fills, which is what the ladder reads. */
  containers: number;
};

export async function quote(args: {
  lines: CartLine[];
  /** The run it would go on, where it is going on one. */
  batchId?: string;
  /** A car of its own instead, at this moment, and whether that is urgent. */
  sameDay?: { urgent: boolean } | null;
}): Promise<{ quote: Quote } | { error: string }> {
  /*
   * The bag of ice block, on the quote as it will be on the bill.
   *
   * This is what the chat prices from, and a quote that leaves it off is
   * a quote the order will not match. See lib/ice.ts.
   */
  args = {
    ...args,
    lines: withIce(
      args.lines,
      await itemsNeedingIce(),
      (await safeSettings()).ice_item_id ?? "",
      (itemId) => ({ menu_item_id: itemId, qty: 1 })
    ),
  };

  const priced = await priceLines(args.lines);
  if ("error" in priced) return { error: priced.error };

  const batch = args.batchId ? await getBatch(args.batchId) : null;
  // A run that has closed but has not been shopped yet is a car: the food
  // is not bought and the trip is about to be made. See lib/last-minute.ts.
  const where = ((plain) =>
    batch && takingLastMinute(batch) ? asACar(plain) : plain)(
    // The bag of ice decides nothing about the trip: see the order path.
    await areaOfCart(
      placesIn(withoutIce(priced.lines, (await safeSettings()).ice_item_id ?? ""))
    )
  );

  /*
   * What rides along, kept out of the count.
   *
   * Fantasy ice cream is small and the people who buy it buy a lot, and
   * the container ladder would call fifteen of them fifteen takeaway
   * boxes. It is not a stop the car makes for its own sake either: it is
   * grabbed on the way past, so it pays by the cool box and the trip is
   * the dearer of the two rather than the sum.
   */
  const byBox = await stepFeeOfEach();
  const ridingCount = countOf(priced.lines, byBox);
  const carrying = countItems(
    ridingCount === 0 ? priced.lines : drivingLines(priced.lines, byBox)
  );

  /*
   * A car of its own, however the order got onto one.
   *
   * This asked only whether a time had been handed in, which is how the
   * website's checkout says "a car". An order put straight onto a car
   * that already exists hands in a batch id and no time, and so was
   * priced on the run ladder: a car of its own charged as though it were
   * sharing a trip that is not happening. Turning a left behind cart into
   * an order does exactly that, and it came out at four thousand against
   * the six and a half the same cart had been quoted at the checkout an
   * hour earlier.
   *
   * The batch knows what it is. lib/fees has said so since the same bug
   * was fixed for moves and for discount codes; this was the last place
   * still working it out from the input instead of from the trip.
   *
   * Urgency only ever comes from the customer picking an urgent slot. A
   * car they were put on is the shop arranging itself, and billing
   * somebody extra for that is billing them for our convenience.
   */
  const onACar = args.sameDay ? true : isCar(batch);

  let fee: number;
  if (onACar) {
    if (!where.sameDay) {
      const far = where.all.find((one) => !one.sameDay);
      return {
        error:
          `${far?.name ?? "That kitchen"} is too far for a car of its own. ` +
          "It goes on a delivery, so pick one and everything travels together.",
      };
    }
    fee = sameDayFee(
      carrying,
      args.sameDay?.urgent === true,
      where.sameDayBands,
      where.urgentExtra
    );
  } else if (where.valueBands.length > 0) {
    // A market trip is one trip and two bags, and the container ladder
    // would call it eleven containers. Two errands, two fees, added.
    fee =
      feeAcross({
        // Priced by the cool box, and so not by what it came to as well.
        marketFood: countFood(
          onlyFrom(drivingLines(priced.lines, byBox), where.byValueKitchens, true)
        ),
        restaurantFee: feeOfHalf(
          onlyFrom(drivingLines(priced.lines, byBox), where.byValueKitchens, false),
          batch?.flash_fee ?? null,
          // The plain ladder: the trip is added once, below.
          where.baseBands
        ),
        bands: where.valueBands,
      }) + where.dearest.runExtra + where.mixedExtra;
  } else {
    /*
     * The ordinary ladder, as this cart is charged it.
     *
     * This read the shop's plain ladder and nothing else, so a quote for a
     * cart holding anything past Sangotedo came back at the Sangotedo
     * price while the order itself charged the distance. The chat prices
     * from here, so it was quoting four thousand for a car that was going
     * to bill seven and a half.
     *
     * The same line the order is placed by: a counter with a ladder of its
     * own is asked for it, and everything else takes the one the areas
     * have already been added to.
     */
    const bands = isSkincareBatch(batch) ? await bandsFor(batch) : where.bands;
    fee = feeFor(carrying, batch?.flash_fee ?? null, bands);
  }

  // The car is going for the rest of it. Whichever is the bigger number is
  // what the trip costs: three pizzas and an ice cream pays for the
  // pizzas, sixty ice creams and one pizza pays for four cool boxes.
  fee = feeRidingAlong({
    stepCount: ridingCount,
    steps: stepsIn(priced.lines, byBox),
    otherFee: fee,
  });

  const food = countFood(priced.lines);

  // The counters by name, for the bill. An id on a receipt is a number
  // nobody can check their own order against.
  const named = new Map<string, string>();
  try {
    const { data } = await db()
      .from("restaurants")
      .select("id, name")
      .in("id", placesIn(priced.lines));
    for (const row of (data ?? []) as { id: string; name: string }[]) {
      named.set(row.id, row.name);
    }
  } catch {
    /* A bill without the counter names is still the right money. */
  }

  return {
    quote: {
      lines: priced.lines.map((line) => ({
        name: line.item.name,
        said: line.options.map((one) => one.name).join(", "),
        qty: line.qty,
        each: line.unitPrice,
        total: line.unitPrice * line.qty,
        shop: named.get(line.item.restaurant_id) ?? "",
      })),
      food,
      fee,
      total: food + fee,
      containers: carrying,
    },
  };
}

export async function priceLines(
  lines: CartLine[]
): Promise<{ lines: PricedLine[] } | { error: string }> {
  const wanted = lines.filter((l) => l.qty > 0);
  if (wanted.length === 0) return { error: "Your cart is empty." };

  const { data, error } = await db()
    .from("menu_items")
    .select("*")
    .in("id", wanted.map((l) => l.menu_item_id));
  if (error) return { error: error.message };

  const items = new Map((data ?? []).map((i) => [i.id, i as MenuItem]));

  const optionIds = [...new Set(wanted.flatMap((l) => l.option_ids ?? []))];
  const options = new Map<
    string,
    PricedOption & { available: boolean; group_id: string; as_item_id: string | null }
  >();

  if (optionIds.length > 0) {
    const { data: rows, error: optionError } = await db()
      .from("item_options")
      .select("id, name, price_delta, available, group_id, as_item_id")
      .in("id", optionIds);
    if (optionError) return { error: optionError.message };
    for (const row of rows ?? []) options.set(row.id as string, row as any);
  }

  // How each chosen option's group is priced, and what it is called, because
  // a halves group is the one thing that is not added on. Read here rather
  // than trusted from the browser, like everything else about money.
  const groups = new Map<string, { name: string; dearest: boolean }>();
  const groupIds = [...new Set([...options.values()].map((one) => one.group_id).filter(Boolean))];
  if (groupIds.length > 0) {
    const { data: rows } = await db()
      .from("item_option_groups")
      .select("id, name, pricing")
      .in("id", groupIds);
    for (const row of (rows ?? []) as { id: string; name: string; pricing: string }[]) {
      groups.set(row.id, { name: row.name ?? "", dearest: row.pricing === "dearest" });
    }
  }

  // The real items behind a halves choice, with their own prices, so half a
  // pizza is worth what that pizza is worth today rather than what somebody
  // typed into a box last term.
  const stands = new Map<string, AsItem>();
  const linked = [
    ...new Set(
      [...options.values()]
        .map((one) => one.as_item_id)
        .filter((id): id is string => Boolean(id))
    ),
  ];
  if (linked.length > 0) {
    const [{ data: realItems }, { data: realGroups }] = await Promise.all([
      db()
        .from("menu_items")
        .select("id, price_food, deal_price, deal_until")
        .in("id", linked),
      db().from("item_option_groups").select("id, name, menu_item_id").in("menu_item_id", linked),
    ]);
    const groupRows = (realGroups ?? []) as { id: string; name: string; menu_item_id: string }[];
    let optionRows: { group_id: string; name: string; price_delta: number }[] = [];
    if (groupRows.length > 0) {
      const { data } = await db()
        .from("item_options")
        .select("group_id, name, price_delta")
        .in("group_id", groupRows.map((one) => one.id));
      optionRows = (data ?? []) as typeof optionRows;
    }
    for (const item of (realItems ?? []) as DealRow[] & { id: string }[]) {
      const delta: Record<string, number> = {};
      for (const group of groupRows.filter((one) => one.menu_item_id === item.id)) {
        for (const option of optionRows.filter((one) => one.group_id === group.id)) {
          delta[priceKey(group.name, option.name)] = Number(option.price_delta ?? 0);
        }
      }
      stands.set(item.id, { base: sellingNow(item), delta });
    }
  }

  // Choices named for an item that is switched off are off as well.
  const offIn = await offNamesFor([...items.values()].map((one) => (one as { restaurant_id: string }).restaurant_id));

  const priced: PricedLine[] = [];

  for (const line of wanted) {
    const item = items.get(line.menu_item_id);
    if (!item) return { error: "An item in your cart is no longer on the menu." };
    if (!item.available) return { error: `${item.name} is unavailable today.` };

    const chosen: PricedOption[] = [];
    const asked: ChosenOption[] = [];
    for (const id of line.option_ids ?? []) {
      const option = options.get(id);
      if (!option) return { error: `A choice on ${item.name} is no longer offered.` };
      if (
        !option.available ||
        blockedByOff(option.name, offIn.get((item as { restaurant_id: string }).restaurant_id) ?? [])
      ) {
        return { error: `${option.name} is unavailable on ${item.name} today.` };
      }
      chosen.push({ id: option.id, name: option.name, price_delta: option.price_delta });
      const group = groups.get(option.group_id);
      // A half that says it is a pizza and cannot find that pizza has no
      // price worth charging: its own flat figure is nothing, and nothing
      // is how a shop sells a large Extravaganza for the cost of the box.
      // Refuse the order rather than take the money and find out later.
      if (group?.dearest && option.as_item_id && !stands.has(option.as_item_id)) {
        return { error: `${option.name} cannot be priced on ${item.name} right now.` };
      }
      asked.push({
        id: option.id,
        name: option.name,
        groupName: group?.name ?? "",
        priceDelta: option.price_delta,
        dearest: group?.dearest ?? false,
        asItem: option.as_item_id ? stands.get(option.as_item_id) ?? null : null,
      });
    }

    priced.push({
      ...line,
      item,
      options: chosen,
      // Added up for everything that adds up, and the dearer of the two for
      // a pizza that is half one thing and half another.
      // The sale price while a sale is running, and the ordinary one the
      // minute it stops. The server decides this, not the cart: a price
      // that has gone back up between filling a basket and paying for it
      // must go back up here too. See lib/deals.
      unitPrice: linePrice(sellingNow(item), asked),
    });
  }
  return { lines: priced };
}

/** Every kitchen a cart draws on, for a code that belongs to one of them. */
const placesIn = (lines: PricedLine[]) => [
  ...new Set(lines.map((l) => l.item.restaurant_id)),
];

// Room in the car, not lines on a receipt. A drink is a quarter of a
// container and a restaurant's own multi-box deal is worth what it really
// is. Read off the item, so the customer's cart cannot claim otherwise.
const countItems = (lines: PricedLine[]) =>
  containersIn(lines.map((l) => ({ qty: l.qty, container_pct: l.item.container_pct })));
/**
 * What the food comes to, with any buy-one-get-one already taken off.
 *
 * Here rather than at the end, because everything downstream asks this one
 * question: the order's own subtotal, what a discount code is measured
 * against, and what each person in a group owes. A free pizza that was only
 * free on the last line would be charged for in all three.
 */
const countFood = (lines: PricedLine[]) => {
  const full = lines.reduce((sum, l) => sum + l.unitPrice * l.qty, 0);
  return Math.max(0, full - pairsOff(lines));
};

/** Every qualifying thing in a basket, one entry each, for the pairing. */
const pairsOff = (lines: PricedLine[]) =>
  freeFromPairs(
    lines.flatMap((line) =>
      pairQualifies(
        line.item,
        line.options.map((one) => one.name)
      )
        ? Array.from({ length: Math.max(0, line.qty) }, () => ({
            group: (line.item.deal_pair ?? "").trim(),
            price: line.unitPrice,
          }))
        : []
    )
  );

/** One half of a mixed cart: the market lines, or everything else. */
const onlyFrom = (lines: PricedLine[], byValue: string[], want: boolean) =>
  lines.filter((l) => byValue.includes(l.item.restaurant_id) === want);

/**
 * How many of a cart came from these kitchens.
 *
 * Things, not containers: a cool box holds fifteen small ice creams
 * whatever fraction of a takeaway box each of them counts as, and the
 * whole point of pricing them this way is that the container count is the
 * wrong measure for them.
 */
const ridingLines = (lines: PricedLine[], byItem: Record<string, StepFee>) =>
  lines.filter((l) => byItem[l.item.id] !== undefined);

const drivingLines = (lines: PricedLine[], byItem: Record<string, StepFee>) =>
  lines.filter((l) => byItem[l.item.id] === undefined);

/**
 * How many of a cart are priced by the cool box.
 *
 * Things, not containers: a cool box holds fifteen small ice creams
 * whatever fraction of a takeaway box each of them counts as, and the
 * whole point of pricing them this way is that the container count is the
 * wrong measure for them.
 */
const countOf = (lines: PricedLine[], byItem: Record<string, StepFee>) =>
  ridingLines(lines, byItem).reduce((all, line) => all + line.qty, 0);

/**
 * The dearest cool box ladder this cart touches, or none.
 *
 * Dearest wins where two do, for the same reason the area does: one car
 * fetches all of it, and the harder half of the trip is what it costs.
 */
const stepsIn = (lines: PricedLine[], byItem: Record<string, StepFee>) => {
  let worst: StepFee | null = null;
  for (const line of lines) {
    const one = byItem[line.item.id];
    if (!one) continue;
    if (worst === null || one.firstFee > worst.firstFee) worst = one;
  }
  return worst;
};

/**
 * The container fee for a half of a cart, or nothing where that half is
 * empty.
 *
 * Asked separately because the container count floors at one: a car still
 * has to go even if all anybody wanted was a Coke. That floor is right for a
 * cart and wrong for half of one, where no lines must mean no fee rather
 * than the price of a single container nobody ordered.
 */
const feeOfHalf = (lines: PricedLine[], flash: number | null, bands: Band[]) =>
  lines.length === 0 ? 0 : feeFor(countItems(lines), flash, bands);

async function placeSingleOrder(args: {
  batch: Batch;
  phone: string;
  name: string;
  hostel: string;
  lines: PricedLine[];
  coupon: Extract<CouponCheck, { ok: true }> | null;
  groupMode: GroupMode | null;
  paymentMethod: "transfer" | "card";
  collectMode: "leader" | "each";
  people: { name: string; phone: string; hostel: string }[];
  bands: Band[];
  customerNote: string;
  /** Which front door it came through. */
  source?: "app" | "web" | "bot" | "desk";
  /** The channel that brought them. A place, never a person. */
  cameFrom?: string;
  /** How they found the food on the site. A label only. */
  via?: string;
  /** The money a card link will be made out in. */
  payCurrency?: "GBP" | "USD";
  /** The delivery being joined, already resolved back to the order that
   *  started it. */
  joinRootId: string | null;
  /** The shared delivery this order belongs to, when there is one. */
  sharedGroupId: string | null;
  /** Already worked out for a same day trip, which is priced on its own
   *  ladder rather than by the banding the runs use. */
  sameDayFee: number | null;
  /** The promotion that priced this delivery, for counting its use. */
  promotionCode?: string | null;
  /** How much of their referral wallet this order spends, worked out on
   *  the server from the server's own copy of the balance. */
  creditOff?: number;
  /** A share handed down by a shared delivery that has just closed. */
  fixedFee?: number;
  /** Who is being fed, when that is not the person paying. */
  gift?: { name: string; phone: string } | null;
  /** The box it came out of, for analytics. */
  boxId?: string;
}): Promise<PlaceOrderResult> {
  // Every order pays for the room its own containers take, and nothing is
  // credited across orders on the same number.
  //
  // It used to charge only the difference: adding to an order already in a
  // run is a second order to the same batch rather than an edit, the admin
  // view merges by phone into one bag (addendum §3), and it is one load in
  // the car either way. Two things killed it. It was trivially gamed, because
  // anybody with an order in a run could put a friend's food on their number
  // and the friend's delivery came to nothing. And an order abandoned unpaid
  // handed its fee to the next one as credit that had never arrived: #1029
  // came to its food price alone with the whole ₦4,000 sitting on an unpaid
  // #1027, so either both got paid or the car went to Lekki for free.
  //
  // Joining a friend's delivery through their link is the honest version of
  // the same idea and is priced separately, off that delivery, with the
  // group's share worked out when it closes.
  const carrying = countItems(args.lines);

  // In a shared delivery nobody has a fee until the group closes: it is split
  // evenly then, once it is known how many are in the car. Writing a figure
  // now would be quoting a number that is about to change.
  const fee =
    // A share the group worked out when it closed. It is the only figure that
    // can be right: what delivery costs each of them depends on who else
    // ended up in the car, which this order cannot know about itself.
    args.fixedFee !== undefined
      ? args.fixedFee
      : args.sameDayFee !== null
      ? args.sameDayFee
      : args.sharedGroupId
        ? 0
        : feeFor(carrying, args.batch.flash_fee, args.bands);

  // Two different meanings of "group", and only one of them can apply.
  //
  // A shared delivery is friends each buying their own food out of one car.
  // Ordering for friends is one person carting and paying for several. Both
  // write to order_groups, and this used to make the second one even when the
  // order was already in the first: a fresh group with no closes_at, which
  // the order then joined instead, leaving the link's group empty for ever.
  // Nobody could see why, because both halves had worked.
  //
  // In a shared delivery the group already exists. It is the one from the
  // link, and nothing here makes another.
  let group: OrderGroup | null = null;
  if (args.groupMode === "one_payer" && !args.sharedGroupId) {
    group = await createGroup(args, "one_payer", args.collectMode);
    if (!group) return { ok: false, error: "Could not start that group order." };
    await saveMembers(group.id, args.people);
  }

  // An untagged line belongs to whoever is ordering, so it is labelled with
  // their name rather than left blank. This applies whenever any line carries
  // a name at all, not only inside a group: tagging two items in the cart and
  // leaving a third alone used to produce a bag where one item had no owner.
  const tagged = group !== null || args.lines.some((line) => line.for_name?.trim());
  const lines = tagged
    ? args.lines.map((line) => ({
        ...line,
        for_name: line.for_name?.trim() || args.name,
      }))
    : args.lines;

  const order = await insertOrder({
    batch_id: args.batch.id,
    customer_phone: args.phone,
    customer_name: args.name,
    hostel: args.hostel,
    gift: args.gift ?? null,
    box_id: args.boxId ?? null,
    subtotal_food: countFood(lines),
    fee,
    /*
     * A code and a wallet are both money off, and an order carries one
     * number for that. Which part came from where is in credit_moves,
     * written against this order the moment it is made, so the balance
     * and the order can always be told apart afterwards.
     */
    discount: (args.coupon?.discount ?? 0) + (args.creditOff ?? 0),
    coupon_code: args.coupon?.coupon.code ?? args.promotionCode ?? null,
    // The shared delivery first. It is the one somebody was sent a link to and
    // is waiting to see this order appear in.
    group_id: args.sharedGroupId ?? group?.id ?? null,
    for_name: args.sharedGroupId ? args.name : null,
    payment_method: args.paymentMethod,
    customer_note: args.customerNote,
    source: args.source,
    cameFrom: args.cameFrom,
    via: args.via,
    pay_currency: args.payCurrency,
    shared_with: args.joinRootId,
    lines,
  });

  return order
    ? { ok: true, orderId: order, groupId: group?.id, sharedGroupId: args.sharedGroupId ?? undefined }
    : { ok: false, error: "Could not save that order." };
}

/**
 * Split links: one order per named person, all in one group. Keeping them as
 * separate orders is what lets an unpaid share simply not travel, keeping every
 * order wholly paid or wholly unpaid, with no half-paid line items.
 */
async function placeSplitGroup(args: {
  batch: Batch;
  phone: string;
  name: string;
  hostel: string;
  lines: PricedLine[];
  coupon: Extract<CouponCheck, { ok: true }> | null;
  paymentMethod: "transfer" | "card";
  collectMode: "leader" | "each";
  people: {
    name: string;
    phone: string;
    hostel: string;
    pays?: "transfer" | "card";
  }[];
  bands: Band[];
  customerNote: string;
  /** The channel that brought them. A place, never a person. */
  cameFrom?: string;
  /** A promotion pricing the delivery, split between them with a floor. */
  promotion: { code: string; offer: LiveOffer } | null;
}): Promise<PlaceOrderResult> {
  const cardAllowed = cardOn(await safeSettings());
  // The leader's own items are keyed by an empty name, not by what they typed
  // in "Your name". Keying by the name collapsed the whole group into one payer
  // whenever a friend happened to share the leader's name.
  const byPerson = new Map<string, PricedLine[]>();
  for (const line of args.lines) {
    const who = (line.for_name ?? "").trim();
    byPerson.set(who, [...(byPerson.get(who) ?? []), line]);
  }
  // What a split needs is somebody other than the leader to pay, not two of
  // them. Ordering for one friend who pays for it herself is a real thing
  // people do, and refusing it made the leader front the money and chase it.
  // A "split" where the leader is the only one with food is still nothing to
  // split, and is still refused.
  if (![...byPerson.keys()].some((who) => who !== "")) {
    return {
      ok: false,
      error:
        "Splitting payment needs somebody other than you to have food in the cart. " +
        "Go back to the cart and tap a name under each item.",
    };
  }

  const group = await createGroup(args, "split", args.collectMode);
  if (!group) return { ok: false, error: "Could not start that group order." };
  await saveMembers(group.id, args.people);
  // Each of them is about to own an order, so each of them needs a PIN.
  await ensureCustomers(args.people);

  // The band is set by the whole load, then shared out by what each person got.
  const people = [...byPerson.entries()];
  // A promotion is a price per person, not a load to share out: it is what
  // the offer says on the front of the shop, and it does not fall because
  // somebody brought a friend.
  const promoShare = args.promotion
    ? offerShare(args.promotion.offer, countItems(args.lines), people.length)
    : 0;
  const groupFee = args.promotion
    ? promoShare * people.length
    : feeFor(countItems(args.lines), args.batch.flash_fee, args.bands);
  const shares = args.promotion
    ? people.map(() => promoShare)
    : splitFee(groupFee, people.map(([, lines]) => countItems(lines)));

  let leaderOrderId: string | null = null;

  for (const [index, [who, lines]] of people.entries()) {
    const isLeader = who === "";
    // Their own number, when they gave one: it is what their payment link and
    // their transfer narration hang off, and it gives them their own history.
    const theirs = args.people.find((p) => p.name === who);
    const phone = (theirs?.phone && normalisePhone(theirs.phone)) || args.phone;

    const id = await insertOrder({
      batch_id: args.batch.id,
      customer_phone: phone,
      customer_name: args.name,
      hostel: theirs?.hostel?.trim() || args.hostel,
      subtotal_food: countFood(lines),
      fee: shares[index],
      // A discount lands once, on the share the person who typed the code is
      // paying for.
      discount: isLeader ? args.coupon?.discount ?? 0 : 0,
      coupon_code: isLeader
        ? args.coupon?.coupon.code ?? args.promotion?.code ?? null
        : args.promotion?.code ?? null,
      group_id: group.id,
      // The leader's share carries their own name on the bag label.
      for_name: isLeader ? args.name : who,
      // Everyone pays their own share their own way: one friend can send a
      // transfer while another waits for a card link.
      payment_method: isLeader
        ? args.paymentMethod
        : cardAllowed
          ? theirs?.pays ?? args.paymentMethod
          : "transfer",
      // The note belongs to whoever wrote it, not to everyone in the group.
      customer_note: isLeader ? args.customerNote : "",
      // The whole group came in through whatever the leader clicked: they
      // are in it because she put them in it.
      cameFrom: args.cameFrom,
      lines,
    });
    if (!id) return { ok: false, error: "Could not save that group order." };
    if (isLeader || leaderOrderId === null) leaderOrderId = id;
  }

  return { ok: true, orderId: leaderOrderId!, groupId: group.id };
}

async function createGroup(
  args: { batch: Batch; phone: string; name: string; hostel: string },
  mode: GroupMode,
  collectMode: "leader" | "each"
): Promise<OrderGroup | null> {
  const { data } = await db()
    .from("order_groups")
    .insert({
      batch_id: args.batch.id,
      leader_phone: args.phone,
      leader_name: args.name,
      hostel: args.hostel,
      mode,
      collect_mode: collectMode,
    })
    .select("*")
    .single();
  return (data as OrderGroup) ?? null;
}

/**
 * Keeps the name, number and block of everyone in a group. The bag labels come
 * from the order lines; this is how anyone can be phoned when the food lands.
 */
/**
 * A PIN for everybody who ends up holding an order of their own.
 *
 * In a split group each friend gets their own order under their own number,
 * and without a customer row they have no PIN, so they cannot open the order
 * they are being asked to pay for. Their name and block are written only when
 * there is nothing there already: somebody who has ordered before keeps their
 * own details, and their promoter stays theirs for life.
 */
async function ensureCustomers(
  people: { name: string; phone: string; hostel: string }[]
): Promise<void> {
  const rows = people
    .map((person) => ({
      phone: normalisePhone(person.phone),
      name: person.name.trim(),
      hostel: person.hostel.trim(),
    }))
    .filter((person): person is { phone: string; name: string; hostel: string } =>
      Boolean(person.phone)
    );
  if (rows.length === 0) return;

  const seen = new Map<string, { phone: string; name: string; hostel: string }>();
  for (const row of rows) if (!seen.has(row.phone)) seen.set(row.phone, row);

  try {
    const { data: known } = await db()
      .from("customers")
      .select("phone")
      .in("phone", [...seen.keys()]);
    for (const row of (known ?? []) as { phone: string }[]) seen.delete(row.phone);
    if (seen.size === 0) return;

    await db()
      .from("customers")
      .insert(
        [...seen.values()].map((person) => ({
          phone: person.phone,
          name: person.name || "Friend",
          hostel: person.hostel,
          pin: newPin(),
        }))
      );
  } catch {
    // Their order exists either way. A missing PIN is a smaller problem than
    // an order that would not save.
  }
}

async function saveMembers(
  groupId: string,
  people: { name: string; phone: string; hostel: string }[]
): Promise<void> {
  const rows = people
    .filter((person) => person.name.trim().length > 0)
    .map((person) => ({
      group_id: groupId,
      name: person.name.trim(),
      phone: normalisePhone(person.phone) ?? person.phone.trim(),
      hostel: person.hostel.trim(),
    }));
  if (rows.length === 0) return;
  await db().from("group_members").insert(rows);
}

export async function membersOf(groupId: string | null): Promise<GroupMember[]> {
  if (!groupId) return [];
  const { data } = await db()
    .from("group_members")
    .select("id, name, phone, hostel")
    .eq("group_id", groupId)
    .order("name");
  return (data ?? []) as GroupMember[];
}

async function insertOrder(args: {
  batch_id: string;
  customer_phone: string;
  customer_name: string;
  hostel: string;
  /** Who is actually being fed, when that is not the person paying. */
  gift?: { name: string; phone: string } | null;
  /** The box it came out of, for the analytics page and nothing else. */
  box_id?: string | null;
  subtotal_food: number;
  fee: number;
  discount: number;
  coupon_code: string | null;
  group_id: string | null;
  for_name: string | null;
  payment_method: "transfer" | "card";
  customer_note: string;
  /** Which front door it came through. */
  source?: "app" | "web" | "bot" | "desk";
  /** The channel that brought them. A place, never a person. */
  cameFrom?: string;
  via?: string;
  /** The money a card link will be made out in. */
  pay_currency?: "GBP" | "USD";
  /** The order whose delivery this one is joining, if any. */
  shared_with?: string | null;
  lines: PricedLine[];
}): Promise<string | null> {
  const total = Math.max(0, args.subtotal_food + args.fee - args.discount);
  // Whatever a page or an old app sends, card is only taken while the shop
  // has it switched on.
  const method = cardOn(await safeSettings()) ? args.payment_method : "transfer";

  const { data: order, error } = await db()
    .from("orders")
    .insert({
      batch_id: args.batch_id,
      customer_phone: args.customer_phone,
      customer_name: args.customer_name,
      hostel: args.hostel,
      subtotal_food: args.subtotal_food,
      fee: args.fee,
      discount: args.discount,
      total,
      coupon_code: args.coupon_code,
      group_id: args.group_id,
      for_name: args.for_name,
      payment_method: method,
      customer_note: args.customer_note,
      shared_with: args.shared_with ?? null,
      status: "pending",
      ...(args.gift
        ? { deliver_to_name: args.gift.name, deliver_to_phone: args.gift.phone }
        : {}),
      ...(args.box_id ? { box_id: args.box_id } : {}),
      ...(args.source ? { source: args.source } : {}),
      ...(args.cameFrom ? { came_from: args.cameFrom } : {}),
      ...(args.via ? { via: args.via } : {}),
      ...(args.pay_currency && method === "card" ? { pay_currency: args.pay_currency } : {}),
    })
    .select("id")
    .single();

  // Naming a column the database has not got refuses the whole statement, so
  // a shop that has not run the migration yet takes the order anyway and
  // simply does not know it was a gift. Losing an order over it would be far
  // worse than losing the label.
  if (
    error &&
    (args.gift || args.box_id || args.source || args.cameFrom || args.via || args.pay_currency)
  ) {
    return insertOrder({
      ...args,
      gift: null,
      box_id: null,
      source: undefined,
      cameFrom: undefined,
      via: undefined,
      pay_currency: undefined,
    });
  }
  if (error || !order) return null;

  const { data: savedLines, error: linesError } = await db()
    .from("order_items")
    .insert(
      args.lines.map((l) => ({
        order_id: order.id,
        menu_item_id: l.menu_item_id,
        qty: l.qty,
        unit_price_at_order: l.unitPrice,
        for_name: l.for_name ?? args.for_name ?? null,
      }))
    )
    .select("id");
  if (linesError || !savedLines) {
    await db().from("orders").delete().eq("id", order.id);
    return null;
  }

  // The chosen size and flavour are copied at order time like the price, so
  // editing the menu later never rewrites what was actually bought.
  const chosen = savedLines.flatMap((row, index) =>
    args.lines[index].options.map((option) => ({
      order_item_id: row.id,
      option_id: option.id,
      name_at_order: option.name,
      price_delta_at_order: option.price_delta,
    }))
  );
  if (chosen.length > 0) {
    const { error: optionError } = await db().from("order_item_options").insert(chosen);
    if (optionError) {
      await db().from("orders").delete().eq("id", order.id);
      return null;
    }
  }
  return order.id as string;
}

/**
 * What this phone already has in this batch: containers, and fee charged.
 *
 * Nothing prices off this any more. It used to: a second order on the same
 * number paid only the difference in delivery, since it is one load in the
 * car either way. Two things ended that. Anybody with an order in a run could
 * put a friend's food on their own number and the friend's delivery came to
 * nothing, which needed no cleverness to work out. And an order abandoned
 * unpaid handed its fee to the next one as credit that had never arrived:
 * #1029 came to its food price alone with the whole ₦4,000 sitting on an
 * unpaid #1027, so either both got paid or the car went to Lekki for free.
 *
 * What is left is for the admin and the checkout to see whose bag this joins,
 * and to fill in a name and a block. A discount on a second order is now
 * given by hand on the order, where there is somebody to decide it.
 */
export async function existingLoad(
  batchId: string,
  phone: string
): Promise<{ items: number; feeCharged: number; orders: Order[] }> {
  const { data } = await db()
    .from("orders")
    .select("*")
    .eq("batch_id", batchId)
    .eq("customer_phone", phone)
    .not("status", "in", NOT_ORDERS_SQL);

  const orders = (data ?? []) as Order[];
  if (orders.length === 0) return { items: 0, feeCharged: 0, orders };

  const { data: items } = await db()
    .from("order_items")
    .select("order_id, qty")
    .in("order_id", orders.map((o) => o.id));

  return {
    items: (items ?? []).reduce((sum, row) => sum + (row.qty as number), 0),
    feeCharged: orders.reduce((sum, o) => sum + o.fee, 0),
    orders,
  };
}

/**
 * The order a shared delivery hangs off.
 *
 * Somebody joining a friend who had themselves joined somebody else belongs to
 * the same delivery as both of them, so a join always resolves back to the one
 * order that started it.
 */
export async function rootOrder(orderId: string): Promise<FullOrder | null> {
  const first = await getOrder(orderId);
  if (!first) return null;
  if (!first.shared_with) return first;
  const root = await getOrder(first.shared_with);
  return root ?? first;
}

/**
 * Everything travelling in one shared delivery: the order that started it and
 * everyone who joined, with what they have been charged for carrying it, and
 * separately what has actually been paid.
 *
 * The same shape as `existingLoad`, and used the same way: a new arrival pays
 * the difference between what the whole load costs to carry and what has
 * already been paid towards it. Paid, not charged: joining somebody whose own
 * order is still unpaid used to cost nothing in delivery, so a link from a
 * friend who never paid carried both of them for free.
 *
 * Nobody who already ordered is touched, which is what makes this safe to do
 * to an order somebody has already been given a narration for.
 */
export async function deliveryLoad(
  batchId: string,
  rootId: string
): Promise<{
  items: number;
  feeCharged: number;
  paidItems: number;
  paidFee: number;
  orders: Order[];
}> {
  const { data } = await db()
    .from("orders")
    .select("*")
    .eq("batch_id", batchId)
    .or(`id.eq.${rootId},shared_with.eq.${rootId}`)
    .not("status", "in", NOT_ORDERS_SQL);

  const orders = (data ?? []) as Order[];
  if (orders.length === 0)
    return { items: 0, feeCharged: 0, paidItems: 0, paidFee: 0, orders };

  const { data: items } = await db()
    .from("order_items")
    .select("order_id, qty")
    .in("order_id", orders.map((o) => o.id));

  const rows = ((items ?? []) as { order_id: string; qty: number }[]).map((row) => ({
    order_id: String(row.order_id),
    qty: Number(row.qty),
  }));
  const settled = new Set(orders.filter((o) => isPaid(o.status)).map((o) => o.id));
  const countIn = (list: typeof rows) => list.reduce((sum, row) => sum + row.qty, 0);

  return {
    items: countIn(rows),
    feeCharged: orders.reduce((sum, o) => sum + o.fee, 0),
    paidItems: countIn(rows.filter((row) => settled.has(row.order_id))),
    paidFee: orders.reduce((sum, o) => sum + (isPaid(o.status) ? o.fee : 0), 0),
    orders,
  };
}

/**
 * Tells whoever runs the shop that an order has landed. Deliberately not
 * awaited by the caller: an email provider having a bad minute must not slow
 * down or fail a checkout.
 */
async function announceOrder(args: {
  orderId: string;
  name: string;
  phone: string;
  hostel: string;
  batch: Batch;
  items: number;
  note: string;
}): Promise<void> {
  // The phone first, and on its own, because it is the thing somebody acts
  // on. An email provider that is down must not also cost the buzz, and a
  // push service that is down must not cost the email, so neither waits on
  // the other's try block.
  try {
    const placed = await getOrder(args.orderId);
    await tellAdmin({
      title: `New order ${placed ? orderRef(placed) : ""} · ${naira(placed?.total ?? 0)}`,
      body: `${args.name}, ${args.hostel}. ${
        placed?.payment_method === "card" ? "Card link to send." : "Unpaid."
      }`,
      // The new-orders view, which is the list this one is now at the top of.
      url: "/admin/orders?view=new",
    });
  } catch {
    /* Never at the cost of an order that is already saved. */
  }

  try {
    const order = await getOrder(args.orderId);
    const label = carLabel(args.batch);

    // Straight to the order, because the point of the email is to go and do
    // something about it: send the message, paste the card link, mark it paid.
    const url = await siteUrl().catch(() => "");
    const link = url ? `${url}/admin/orders/${args.orderId}` : "";

    // Card is the one that needs something doing by hand: the link goes out
    // on WhatsApp. It belongs in the subject, where it is read first.
    const byCard = order?.payment_method === "card";

    const title =
      `New order ${order ? orderRef(order) : ""} · ${args.name} · ` +
      `${naira(order?.total ?? 0)}${byCard ? " · card link" : ""}`;

    // Grouped by restaurant, because the next thing that happens is somebody
    // ordering it from each one, counter by counter.
    const byPlace = new Map<string, string[]>();
    for (const line of order?.lines ?? []) {
      const place = line.restaurant || "Unknown";
      const choices = line.choices.length > 0 ? ` (${line.choices.join(", ")})` : "";
      byPlace.set(place, [...(byPlace.get(place) ?? []), `${line.qty} × ${line.name}${choices}`]);
    }

    const blocks: Block[] = [
      {
        kind: "text",
        // The label already says what kind of car it is, so the word "run"
        // on the end of it invented one that was never on the schedule.
        text: `${args.name} just ordered · ${label}.`,
      },
      ...(link ? [{ kind: "button" as const, label: "Open the order", href: link }] : []),
      {
        kind: "rows",
        rows: [
          { label: "Total", value: `${naira(order?.total ?? 0)} · unpaid` },
          // The total is what lands in the bank, so a discount has to be said
          // out loud or the number looks short.
          ...(order && order.discount > 0
            ? [
                {
                  label: "Discount",
                  value:
                    `−${naira(order.discount)}` +
                    (order.coupon_code ? ` · ${order.coupon_code}` : ""),
                },
              ]
            : []),
          {
            label: "Paying by",
            value: byCard ? "Card, link not sent yet" : "Bank transfer",
          },
          { label: "Number", value: args.phone },
          { label: "Block", value: args.hostel },
          { label: "Items", value: String(args.items) },
        ],
      },
      ...[...byPlace.entries()].map(([place, items]) => ({
        kind: "list" as const,
        title: place,
        items,
      })),
      ...(byCard
        ? [
            {
              kind: "note" as const,
              text:
                "They chose to pay by card, so send them the payment link on " +
                "WhatsApp. The order stays unpaid until you mark it paid.",
            },
          ]
        : []),
      ...(args.note ? [{ kind: "note" as const, text: `They asked: ${args.note}` }] : []),
    ];

    const tagline = (await safeSettings()).tagline || undefined;
    await emailAdmins(title, renderText(title, blocks), renderEmail(title, blocks, tagline), "order");
  } catch {
    /* Never let a notification break an order that is already saved. */
  }
}

/**
 * Checks a code against a cart before the order is placed, so somebody can
 * see what it is worth rather than typing it and hoping. It prices the cart
 * the same way placing it does, because a code's worth depends on the
 * delivery being charged.
 */
export async function previewCoupon(args: {
  code: string;
  batchId: string;
  lines: CartLine[];
  phone: string;
  /** A car of its own instead of a run: the instant it lands. There is no
   *  batch for one until the order is placed, and insisting on a batch
   *  answered every code on a car with "pick a run first". */
  deliverAt?: string;
}): Promise<{ ok: true; discount: number; label: string } | { ok: false; error: string }> {
  const car = args.deliverAt ? await checkSameDay(args.deliverAt) : null;
  if (car && "error" in car) return { ok: false, error: car.error };

  const batch = car ? null : await getBatch(args.batchId);
  if (!car && !batch) return { ok: false, error: "Pick a delivery first." };

  const priced = await priceLines(args.lines);
  if ("error" in priced) return { ok: false, error: priced.error };

  const phone = normalisePhone(args.phone);

  // One offer to a checkout, and an automatic one has already taken it.
  const holding = await activePromotion({
    restaurantIds: placesIn(priced.lines),
    itemIds: priced.lines.map((line) => line.menu_item_id),
    lineChoices: priced.lines.map((line) => line.options.map((one) => one.name)),
    items: countItems(priced.lines),
    batchId: batch?.id ?? "",
    deliverAt: car ? car.slot.at : batch?.kind === "same_day" ? batch.deliver_at : null,
    // The day it lands on, for a day-pinned offer. A car has its own.
    onDay: car ? car.slot.date : (batch?.run_date ?? null),
    returning: phone ? await isReturningCustomer(phone) : false,
  });
  if (holding) {
    return {
      ok: false,
      error:
        `${holding.coupon.note.trim() || "An offer"} is already on this order, ` +
        "and only one offer applies at a time.",
    };
  }

  /*
   * The delivery the code is read against.
   *
   * A code off a fee has to know what the fee is, and a car of its own is
   * priced on the same day ladder rather than the run's. The car's figure
   * is asked of the same quote the bill comes from, so a code cannot be
   * worth one thing in the chat and another at the door.
   */
  let fee: number;
  if (car) {
    const priceOfCar = await quote({
      lines: args.lines,
      sameDay: { urgent: car.slot.urgent },
    });
    if ("error" in priceOfCar) return { ok: false, error: priceOfCar.error };
    fee = priceOfCar.quote.fee;
  } else {
    fee = feeFor(countItems(priced.lines), batch!.flash_fee, await bandsFor(batch));
  }

  const result = await checkCoupon({
    code: args.code,
    fee,
    food: countFood(priced.lines),
    returning: phone ? await isReturningCustomer(phone) : false,
    batchId: batch?.id ?? "",
    restaurantIds: placesIn(priced.lines),
  });

  return result.ok
    ? { ok: true, discount: result.discount, label: couponLabel(result.coupon) }
    : { ok: false, error: result.error };
}

/**
 * What a promoter's link is worth on this cart, right now.
 *
 * Three honest answers and no fourth. The shop's one-offer rule is not bent
 * for this: if Domino's delivery is already ₦2,000 on this order, saying
 * "and ₦500 off" would be a second offer, so it says which one is on instead.
 */
export type LinkPerk =
  | { kind: "applied"; code: string; discount: number; label: string }
  /** A promotion has the slot. Worth saying, because they were promised
   *  something and are owed an explanation of what they got instead. */
  | { kind: "offer"; note: string }
  | { kind: "none" };

export async function perkFor(args: {
  batchId: string;
  lines: CartLine[];
  phone: string;
}): Promise<LinkPerk> {
  const code = (await safeSettings()).promoter_perk_code.trim();
  if (code === "") return { kind: "none" };

  const batch = await getBatch(args.batchId);
  if (!batch) return { kind: "none" };

  const priced = await priceLines(args.lines);
  if ("error" in priced) return { kind: "none" };

  const phone = normalisePhone(args.phone);
  const returning = phone ? await isReturningCustomer(phone) : false;

  const holding = await activePromotion({
    restaurantIds: placesIn(priced.lines),
    itemIds: priced.lines.map((line) => line.menu_item_id),
    lineChoices: priced.lines.map((line) => line.options.map((one) => one.name)),
    items: countItems(priced.lines),
    batchId: batch.id,
    deliverAt: batch.kind === "same_day" ? batch.deliver_at : null,
    // The day the food lands on, so a day-pinned offer is judged by when
    // it arrives rather than by what day it is while somebody orders.
    onDay: batch.run_date,
    returning,
  });
  if (holding) {
    return { kind: "offer", note: holding.coupon.note.trim() || "An offer" };
  }

  /* The same ladders the order will be charged off, distance and second
     stop included, rather than the shop's bare ones. */
  const charged = await areaOfCart(placesIn(priced.lines));

  const result = await checkCoupon({
    code,
    fee: tripFee(batch, countItems(priced.lines), {
      run: isSkincareBatch(batch) ? await bandsFor(batch) : charged.bands,
      car: charged.sameDayBands,
      urgentExtra: charged.urgentExtra,
    }),
    food: countFood(priced.lines),
    returning,
    batchId: batch.id,
    restaurantIds: placesIn(priced.lines),
  });
  // Why it did not apply is nobody's business at the checkout: the code is
  // not theirs, they never typed it, and "that code is for a first order
  // only" reads as an accusation. It simply is not there.
  if (!result.ok) return { kind: "none" };

  return {
    kind: "applied",
    code: result.coupon.code,
    discount: result.discount,
    label: offerWording(result.coupon),
  };
}

export type MoveResult = { ok: true; orderId: string } | { ok: false; error: string };

/**
 * Moves an order onto another run, keeping its number and its items.
 *
 * An unpaid order is repriced against today's menu and the new run's fee band,
 * because a week-old price is not a promise anybody made. A paid one is not:
 * the money is settled, so changing one's mind from Friday afternoon to Friday
 * night must not produce a bill or a refund. That only holds while the run it
 * is on is still open; once it has closed, that run has been shopped for.
 *
 * A split group moves together, since half a group on another night is
 * nobody's idea of a group order.
 */
export async function moveOrder(
  orderId: string,
  batchId: string,
  /** Admin moving it by hand. A customer may not move a paid order off a run
   *  that has gone shopping, because the food is already bought; admin is the
   *  person who bought it and is deciding to carry it on another car. Without
   *  this the one section built for exactly that case refused every time. */
  asAdmin = false
): Promise<MoveResult> {
  const order = await getOrder(orderId);
  if (!order) return { ok: false, error: "That order no longer exists." };
  if (isGone(order.status)) {
    return {
      ok: false,
      error:
        order.status === "cancelled"
          ? "That order was cancelled, so there is nothing to move."
          : "That order was refunded, so there is nothing to move.",
    };
  }

  const paid = isPaid(order.status);
  // Not the customer's to do once they have paid. Another day is another
  // delivery fee, and what they paid was priced for this one; the shop sorts
  // it out with them, and charges or refunds the difference by hand.
  if (!asAdmin && paid) {
    return {
      ok: false,
      error: "This order is paid for, so message us and we will change the day.",
    };
  }
  if (!asAdmin && paid && !isOrderable(order.batch)) {
    return {
      ok: false,
      error:
        "That delivery has closed and the food has been bought, so this one cannot move. " +
        "Message us and we will sort it out.",
    };
  }

  const batch = await getBatch(batchId);
  if (!batch) return { ok: false, error: "That delivery no longer exists." };
  // A closed run is closed to customers. Admin putting somebody on one is
  // the whole point of moving an order by hand: the car it was on has gone.
  if (!asAdmin && !isOrderable(batch)) {
    return { ok: false, error: "That delivery is not taking orders. Pick another." };
  }

  const capacity = await checkCapacity(batch);
  if (capacity) return { ok: false, error: capacity };

  // The whole group travels together, or none of it does.
  const moving =
    order.group_id && order.shares.length > 1
      ? order.shares
          .filter((share) => !isGone(share.status))
          .map((share) => share.id)
      : [orderId];

  const bands = await bandsFor(batch);
  // What is priced by the cool box, read once for the whole move.
  const byBoxOnMove = await stepFeeOfEach();

  /*
   * A car of its own is priced off its own ladder, not the run's.
   *
   * Moving an unpaid order reprices it, which is right: it is going on a
   * different trip and the trip is what the fee is for. What it did not
   * do was notice which kind of trip. A same day car has its own ladder
   * and an extra for an urgent one, and this reached for the run bands
   * every time, so moving an order onto or along a car quietly dropped
   * the delivery from ten thousand to six and the customer was looking
   * at the lower figure before anybody saw it.
   *
   * The urgent extra is not re-applied here. It is charged for ordering
   * at an hour's notice, and an order the shop is moving by hand is not
   * the customer asking for anything, so re-charging it on a move would
   * be the shop billing itself for its own rearrangement.
   */
  const car = batch.kind === "same_day";

  for (const id of moving) {
    const one = await getOrder(id);
    if (!one) continue;

    // A paid order carries its money across untouched: nothing is re-charged
    // and nothing is refunded for changing which night it comes on.
    if (isPaid(one.status)) {
      await db().from("orders").update({ batch_id: batch.id }).eq("id", id);
      continue;
    }

    // Today's prices, today's availability, choices included.
    const like = await pricedLike(one);
    if (!like.ok) {
      return { ok: false, error: `${like.error} Take it off the order first.` };
    }
    const repriced = { lines: like.lines };
    // Halves and pairings included, as at checkout.
    const food = like.food;
    /*
     * What rides along, kept out of the count here too.
     *
     * Moving an order to another run reprices it from scratch, and a cart
     * with fifteen Fantasy ice creams in it would have come back priced as
     * fifteen takeaway boxes: the one place a move could cost somebody
     * thousands for a night they did not choose.
     */
    const ridingHere = repriced.lines.filter((line) => byBoxOnMove[line.itemId]);
    const ridingThere = ridingHere.reduce((count, line) => count + line.qty, 0);
    const items = repriced.lines
      .filter((line) => ridingThere === 0 || !byBoxOnMove[line.itemId])
      .reduce((count, line) => count + line.qty, 0);
    let worstBox: StepFee | null = null;
    for (const line of ridingHere) {
      const one = byBoxOnMove[line.itemId];
      if (worstBox === null || one.firstFee > worstBox.firstFee) worstBox = one;
    }

    // Its own containers, like any other order. Nothing on the new run is
    // credited towards it, because nothing is credited across orders at all.
    //
    // A car keeps whatever the order was already charged where that is
    // dearer: an order that bought an urgent slot has paid for one, and a
    // move it did not ask for must not hand that money back.
    /*
     * Off the ladders this cart is charged, not the shop's bare ones.
     *
     * The first go at this noticed that a car has its own ladder and
     * stopped there, which fixed four thousand of a mistake and left
     * fifteen hundred of it: every rung of both ladders moves with how
     * far the food is coming from and whether a second area makes a
     * second stop. A six item car is 8,500 bare and 10,000 across Ajah
     * and Sangotedo.
     *
     * Not urgent, ever. The extra is for ordering at an hour's notice,
     * and a move is the shop rearranging its own car.
     */
    const onLadder = feeRidingAlong({
      stepCount: ridingThere,
      steps: worstBox,
      otherFee: await feeOnTrip(
        batch,
        items,
        repriced.lines.map((line) => line.restaurantId)
      ),
    });
    const fee = car ? Math.max(onLadder, Number(one.fee ?? 0)) : onLadder;

    // The lines carry the new prices too, so the order reads as it is charged.
    // Matched by position, because two lines of one dish with different
    // choices are different prices.
    for (const [index, line] of one.lines.entries()) {
      const match = repriced.lines[index];
      if (match && match.unitPrice !== line.unit_price_at_order) {
        await db()
          .from("order_items")
          .update({ unit_price_at_order: match.unitPrice })
          .eq("id", line.id);
      }
    }

    await db()
      .from("orders")
      .update({
        batch_id: batch.id,
        subtotal_food: food,
        fee,
        total: Math.max(0, food + fee - one.discount),
      })
      .eq("id", id);
  }

  return { ok: true, orderId };
}

/**
 * An existing order's lines priced by the same till as checkout.
 *
 * Halves, sizes and buy-one-get-one all included. Moving an order and
 * changing one used to reach for a simpler sum, which priced a half and half
 * at its bare menu figure and ignored a pairing, so the total moved by
 * thousands for no reason anybody could see.
 */
async function pricedLike(
  order: FullOrder
): Promise<
  | {
      ok: true;
      priced: PricedLine[];
      lines: { itemId: string; restaurantId: string; qty: number; unitPrice: number }[];
      food: number;
    }
  | { ok: false; error: string }
> {
  const { data: chosenRows } = await db()
    .from("order_item_options")
    .select("order_item_id, option_id")
    .in("order_item_id", order.lines.map((line) => line.id));
  const optionsOf = new Map<string, string[]>();
  for (const row of (chosenRows ?? []) as { order_item_id: string; option_id: string | null }[]) {
    if (!row.option_id) continue;
    optionsOf.set(row.order_item_id, [...(optionsOf.get(row.order_item_id) ?? []), row.option_id]);
  }
  const priced = await priceLines(
    order.lines.map((line) => ({
      menu_item_id: line.menu_item_id,
      qty: line.qty,
      option_ids: optionsOf.get(line.id) ?? [],
      for_name: line.for_name ?? null,
    }))
  );
  if ("error" in priced) return { ok: false, error: priced.error };
  return {
    ok: true,
    priced: priced.lines,
    lines: priced.lines.map((line) => ({
      itemId: line.menu_item_id,
      restaurantId: line.item.restaurant_id,
      qty: line.qty,
      unitPrice: line.unitPrice,
    })),
    food: countFood(priced.lines),
  };
}

/**
 * What this order's delivery would be on another trip, worked out the way
 * moving it would. Shown beside each option before anybody moves, so the
 * number they read is the one they are charged.
 *
 * A car keeps whatever the order was already charged where that is dearer,
 * the same as the move itself does.
 */
export async function feeForTrip(
  order: FullOrder,
  trip: { kind?: string | null; flash_fee?: number | null } & Partial<Batch>
): Promise<number> {
  const like = await pricedLike(order);
  if (!like.ok) throw new Error(like.error);
  const { fee } = await foodAndFee({ ...order.batch, ...trip } as Batch, like.lines);
  return String(trip.kind ?? "") === "same_day" ? Math.max(fee, Number(order.fee ?? 0)) : fee;
}

/**
 * Moving an unpaid order onto a car of its own, on a day no shared
 * delivery is going.
 *
 * The time is checked against what is on offer right now rather than
 * trusted: a page left open since this morning still lists this morning's
 * times, and a car for a time that has gone is a car nobody can make.
 */
export async function moveOrderToCar(
  orderId: string,
  at: string
): Promise<MoveResult> {
  const settings = await safeSettings();
  if (settings.same_day_on !== "on") {
    return { ok: false, error: "Cars of their own are not running at the moment." };
  }
  const slot = (
    await carsOnOffer(
      deliverySlots(new Date(), await hoursByDay(), settings.order_horizon_days || 7)
    )
  ).find((one) => sameInstant(one.at, at));
  if (!slot) {
    return { ok: false, error: "That time has gone. Pick another, or message us." };
  }

  const car = await createSameDayBatch({
    deliverAt: slot.at,
    label: slot.day === "today" ? `Today, ${slot.label}` : slot.label,
  });
  if (!car) return { ok: false, error: "Could not set that day up. Message us." };

  return moveOrder(orderId, car.id);
}

/**
 * What an order's food and delivery come to for these lines, the way the
 * till works them out. Used to save a change and to show what it will come
 * to before it is saved, so the two cannot disagree.
 */
async function foodAndFee(
  batch: Batch,
  lines: { itemId: string; restaurantId: string; qty: number; unitPrice: number }[],
  /** The food already worked out, pairings taken off, where the caller has it. */
  foodOverride?: number
): Promise<{ food: number; fee: number }> {
  const repriced = { lines };
  const food =
    foodOverride ??
    repriced.lines.reduce((total, line) => total + line.unitPrice * line.qty, 0);

  // What rides along in the cool box rather than taking a container of its
  // own, kept out of the count exactly as it is everywhere else.
  const byBox = await stepFeeOfEach();
  const ridingHere = repriced.lines.filter((line) => byBox[line.itemId]);
  const ridingThere = ridingHere.reduce((count, line) => count + line.qty, 0);
  const items = repriced.lines
    .filter((line) => ridingThere === 0 || !byBox[line.itemId])
    .reduce((count, line) => count + line.qty, 0);
  let worstBox: StepFee | null = null;
  for (const line of ridingHere) {
    const one = byBox[line.itemId];
    if (worstBox === null || one.firstFee > worstBox.firstFee) worstBox = one;
  }

  // Never urgent. The extra is for asking at an hour's notice, and this is
  // somebody tidying up an order they already placed.
  const fee = feeRidingAlong({
    stepCount: ridingThere,
    steps: worstBox,
    otherFee: await feeOnTrip(
      batch,
      items,
      repriced.lines.map((line) => line.restaurantId)
    ),
  });

  return { food, fee };
}

/**
 * The customer changing what is in their own unpaid order.
 *
 * Somebody orders one pack of rice and then wants two. Ordering again is
 * one tap and changing the first was not, so people ordered again and the
 * shop cancelled the first by hand, every time. The cheapest path wins, so
 * the cheapest path has to be the right one.
 *
 * Priced from scratch afterwards, exactly the way moving an unpaid order to
 * another night is. `retotal` deliberately leaves the fee alone, which is
 * right for a gift box where the car is already agreed and wrong here: the
 * delivery goes by how much of the car the order fills, so a third pack of
 * rice becoming a fourth crosses a rung and the shop would carry the
 * difference on every edit.
 *
 * Quantities and nothing else. Adding something that is not already on the
 * order is the menu's job, and this stays the one thing it can be trusted
 * to get right.
 */
export async function changeOrderLines(
  orderId: string,
  wanted: WantedQty[],
  /** New choices for a line, by line id: size, flavour, crust. Only the
   *  lines whose choices should be replaced. */
  picks: Record<string, string[]> = {},
  /** A line swapped for another item of the same kind, by line id. */
  swaps: Record<string, string> = {}
): Promise<{ ok: true } | { ok: false; error: string }> {
  const order = await getOrder(orderId);
  if (!order) return { ok: false, error: "That order no longer exists." };

  const no = whyNotChangeable({
    status: order.status,
    shares: order.shares.length,
    stillOpen: isOrderable(order.batch),
  });
  if (no !== "") return { ok: false, error: no };

  /*
   * The bag of ice is the shop's, not theirs.
   *
   * It is put on because something in the order travels on ice, and it is
   * one bag however many tubs there are. Letting a stepper near it would
   * let somebody take the ice off the ice cream.
   */
  const iceItem = (await safeSettings()).ice_item_id ?? "";
  const theirs = order.lines.filter((line) => line.menu_item_id !== iceItem);
  const asked = wanted.filter((one) =>
    theirs.some((line) => line.id === one.lineId)
  );

  const now = theirs.map((line) => ({ id: line.id, qty: line.qty }));

  // What each line has chosen right now, so a pick that is the same as
  // what is already there is not counted as a change.
  const { data: chosenRows } = await db()
    .from("order_item_options")
    .select("order_item_id, option_id")
    .in("order_item_id", order.lines.map((line) => line.id));
  const chosenNow = new Map<string, string[]>();
  for (const row of (chosenRows ?? []) as { order_item_id: string; option_id: string | null }[]) {
    if (!row.option_id) continue;
    chosenNow.set(row.order_item_id, [...(chosenNow.get(row.order_item_id) ?? []), row.option_id]);
  }
  const sameSet = (x: string[], y: string[]) =>
    x.length === y.length && x.every((id) => y.includes(id));
  const swappedLines = Object.keys(swaps).filter(
    (lineId) =>
      theirs.some((line) => line.id === lineId) &&
      swaps[lineId] !== theirs.find((line) => line.id === lineId)!.menu_item_id
  );
  const pickedLines = [
    ...new Set([
      ...swappedLines,
      ...Object.keys(picks).filter(
        (lineId) =>
          theirs.some((line) => line.id === lineId) &&
          !sameSet(picks[lineId] ?? [], chosenNow.get(lineId) ?? [])
      ),
    ]),
  ];

  if (!somethingChanged(now, asked) && pickedLines.length === 0) return { ok: true };
  if (emptiesIt(now, asked)) {
    return {
      ok: false,
      error:
        "There has to be at least one thing on the order. Change it to something else instead, or cancel the order below.",
    };
  }

  const { keep, drop } = applyWanted(now, asked);

  // New choices are checked against what the item really offers, here and
  // not in the browser: a size that does not exist on this pizza, two sizes
  // where one is allowed, or a required question left unanswered.
  for (const lineId of pickedLines) {
    if (drop.includes(lineId)) continue;
    const line = theirs.find((one) => one.id === lineId)!;
    const ids = [...new Set(picks[lineId] ?? [])];
    const itemNow = swappedLines.includes(lineId) ? swaps[lineId] : line.menu_item_id;

    // A swap is for something else from the same kitchen, on sale today.
    if (itemNow !== line.menu_item_id) {
      const { data: both } = await db()
        .from("menu_items")
        .select("id, name, restaurant_id, available")
        .in("id", [itemNow, line.menu_item_id]);
      const rows = (both ?? []) as { id: string; name: string; restaurant_id: string; available: boolean }[];
      const was = rows.find((row) => row.id === line.menu_item_id);
      const to = rows.find((row) => row.id === itemNow);
      if (!to || !was || to.restaurant_id !== was.restaurant_id || itemNow === iceItem) {
        return { ok: false, error: `That cannot replace ${line.name} on this order.` };
      }
      if (!to.available) return { ok: false, error: `${to.name} is unavailable today.` };
    }

    const { data: groupRows } = await db()
      .from("item_option_groups")
      .select("id, name, required, max_select")
      .eq("menu_item_id", itemNow);
    const groups = (groupRows ?? []) as {
      id: string;
      name: string;
      required: boolean;
      max_select: number;
    }[];
    const { data: optionRows } = groups.length
      ? await db()
          .from("item_options")
          .select("id, group_id, name, price_delta, available")
          .in("group_id", groups.map((g) => g.id))
      : { data: [] };
    const options = (optionRows ?? []) as {
      id: string;
      group_id: string;
      name: string;
      price_delta: number;
      available: boolean;
    }[];

    for (const id of ids) {
      const option = options.find((one) => one.id === id);
      if (!option) {
        return { ok: false, error: `A choice on ${line.name} is no longer offered.` };
      }
      if (!option.available) {
        return { ok: false, error: `${option.name} is unavailable on ${line.name} today.` };
      }
    }
    for (const group of groups) {
      const inGroup = ids.filter(
        (id) => options.find((one) => one.id === id)?.group_id === group.id
      ).length;
      if (group.required && inGroup === 0) {
        return { ok: false, error: `Choose ${group.name.toLowerCase()} on ${line.name}.` };
      }
      if (inGroup > Math.max(1, group.max_select)) {
        return {
          ok: false,
          error: `Only ${Math.max(1, group.max_select)} ${group.name.toLowerCase()} on ${line.name}.`,
        };
      }
    }

    if (itemNow !== line.menu_item_id) {
      await db().from("order_items").update({ menu_item_id: itemNow }).eq("id", lineId);
    }
    await db().from("order_item_options").delete().eq("order_item_id", lineId);
    if (ids.length > 0) {
      await db()
        .from("order_item_options")
        .insert(
          ids.map((id) => {
            const option = options.find((one) => one.id === id)!;
            return {
              order_item_id: lineId,
              option_id: id,
              name_at_order: option.name,
              price_delta_at_order: option.price_delta,
            };
          })
        );
    }
  }

  // The options go first: a line with choices hanging off it is a line the
  // database will not delete, and a half removed line is worse than none.
  if (drop.length > 0) {
    await db().from("order_item_options").delete().in("order_item_id", drop);
    await db().from("order_items").delete().in("id", drop);
  }
  for (const line of keep) {
    const was = now.find((one) => one.id === line.id);
    if (!was || was.qty === line.qty) continue;
    await db().from("order_items").update({ qty: line.qty }).eq("id", line.id);
  }

  /*
   * And the ice goes when the last thing needing it does.
   *
   * Only ever downwards here. Nothing can be added to an order on this
   * path, so an order that did not need ice before cannot start needing
   * it; one that stops needing it would otherwise be charged for a bag of
   * ice to keep nothing cold.
   */
  const iceLine = order.lines.find((line) => line.menu_item_id === iceItem);
  if (iceItem !== "" && iceLine) {
    const onIce = await itemsNeedingIce();
    const left = keep.some((line) => {
      const was = theirs.find((one) => one.id === line.id);
      return was ? onIce.has(was.menu_item_id) : false;
    });
    if (!left) {
      await db().from("order_item_options").delete().eq("order_item_id", iceLine.id);
      await db().from("order_items").delete().eq("id", iceLine.id);
    }
  }

  // Priced again from what is actually on it now, by the same till that
  // priced it at checkout, halves and all. Read back rather than worked out
  // from the patch, so what is charged follows the database and not this
  // function's opinion of it.
  const after = await getOrder(orderId);
  if (!after) return { ok: false, error: "That order no longer exists." };

  const { data: afterChosen } = await db()
    .from("order_item_options")
    .select("order_item_id, option_id")
    .in("order_item_id", after.lines.map((line) => line.id));
  const optionsOf = new Map<string, string[]>();
  for (const row of (afterChosen ?? []) as { order_item_id: string; option_id: string | null }[]) {
    if (!row.option_id) continue;
    optionsOf.set(row.order_item_id, [...(optionsOf.get(row.order_item_id) ?? []), row.option_id]);
  }

  const priced = await priceLines(
    after.lines.map((line) => ({
      menu_item_id: line.menu_item_id,
      qty: line.qty,
      option_ids: optionsOf.get(line.id) ?? [],
      for_name: line.for_name ?? null,
    }))
  );
  if ("error" in priced) {
    return { ok: false, error: `${priced.error} Take it off the order first.` };
  }
  const repriced = {
    lines: priced.lines.map((line) => ({
      itemId: line.menu_item_id,
      restaurantId: line.item.restaurant_id,
      qty: line.qty,
      unitPrice: line.unitPrice,
    })),
  };

  const { food, fee } = await foodAndFee(after.batch, repriced.lines, countFood(priced.lines));

  // The lines carry today's prices too, so the order reads as it is charged.
  // Matched by position: two lines of the same item with different choices
  // are different prices.
  for (const [index, line] of after.lines.entries()) {
    const match = priced.lines[index];
    if (match && match.unitPrice !== line.unit_price_at_order) {
      await db()
        .from("order_items")
        .update({ unit_price_at_order: match.unitPrice })
        .eq("id", line.id);
    }
  }

  await db()
    .from("orders")
    .update({
      subtotal_food: food,
      fee,
      total: Math.max(0, food + fee - after.discount),
    })
    .eq("id", orderId);

  return { ok: true };
}

/**
 * What a change would make the order come to, without making it.
 *
 * The customer is shown the old and the new total before they say yes, so
 * this has to be the same sum the save does. Nothing is written.
 */
export async function previewOrderChange(
  orderId: string,
  wanted: WantedQty[],
  picks: Record<string, string[]> = {},
  swaps: Record<string, string> = {}
): Promise<{ ok: true; from: number; to: number } | { ok: false; error: string }> {
  const order = await getOrder(orderId);
  if (!order) return { ok: false, error: "That order no longer exists." };

  const no = whyNotChangeable({
    status: order.status,
    shares: order.shares.length,
    stillOpen: isOrderable(order.batch),
  });
  if (no !== "") return { ok: false, error: no };

  const iceItem = (await safeSettings()).ice_item_id ?? "";
  const theirs = order.lines.filter((line) => line.menu_item_id !== iceItem);
  const asked = wanted.filter((one) => theirs.some((line) => line.id === one.lineId));
  const now = theirs.map((line) => ({ id: line.id, qty: line.qty }));
  if (emptiesIt(now, asked)) {
    return { ok: false, error: "There has to be at least one thing on the order." };
  }
  const { keep, drop } = applyWanted(now, asked);

  const { data: chosenRows } = await db()
    .from("order_item_options")
    .select("order_item_id, option_id")
    .in("order_item_id", order.lines.map((line) => line.id));
  const optionsOf = new Map<string, string[]>();
  for (const row of (chosenRows ?? []) as { order_item_id: string; option_id: string | null }[]) {
    if (!row.option_id) continue;
    optionsOf.set(row.order_item_id, [...(optionsOf.get(row.order_item_id) ?? []), row.option_id]);
  }

  // The ice stays while anything that needs it is left, as in the save.
  const onIce = await itemsNeedingIce();
  const iceNeeded =
    iceItem !== "" &&
    keep.some((line) => {
      const was = theirs.find((one) => one.id === line.id);
      return was ? onIce.has(was.menu_item_id) : false;
    });

  const hypothetical = order.lines
    .filter((line) => !drop.includes(line.id))
    .filter((line) => line.menu_item_id !== iceItem || iceNeeded)
    .map((line) => ({
      menu_item_id: swaps[line.id] ?? line.menu_item_id,
      qty: keep.find((one) => one.id === line.id)?.qty ?? line.qty,
      option_ids: picks[line.id] ?? optionsOf.get(line.id) ?? [],
      for_name: line.for_name ?? null,
    }));

  const priced = await priceLines(hypothetical);
  if ("error" in priced) return { ok: false, error: priced.error };

  const { food, fee } = await foodAndFee(
    order.batch,
    priced.lines.map((line) => ({
      itemId: line.menu_item_id,
      restaurantId: line.item.restaurant_id,
      qty: line.qty,
      unitPrice: line.unitPrice,
    })),
    countFood(priced.lines)
  );
  return { ok: true, from: order.total, to: Math.max(0, food + fee - order.discount) };
}

export type RepeatBlock = {
  name: string;
  /** Why it cannot go back in the cart, in the customer's words. */
  reason: "sold out today" | "no longer on the menu";
};

export type RepeatResult = {
  lines: RepeatLine[];
  blocked: RepeatBlock[];
};

export type RepeatLine = {
  itemId: string;
  optionIds: string[];
  name: string;
  restaurantId: string;
  restaurantName: string;
  imageUrl: string;
  unitPrice: number;
  choices: string[];
  qty: number;
  forName: string;
  /** Read off the item as it is today, not as it was when they ordered:
   *  room in the car is a fact about the thing, not about the old order. */
  containerPct: number;
};

/**
 * An old order rebuilt as cart lines at today's prices. Anything taken off the
 * menu, or sold out, is left out rather than quietly repeated: a cart that
 * cannot be bought is worse than a shorter one.
 */
export async function repeatLines(order: FullOrder): Promise<RepeatResult> {
  const itemIds = [...new Set(order.lines.map((line) => line.menu_item_id))];
  if (itemIds.length === 0) return { lines: [], blocked: [] };

  // Read without a join: an embedded select that PostgREST cannot resolve
  // returns nothing, which silently emptied the whole repeat.
  const { data: items, error } = await db()
    .from("menu_items")
    .select(
      "id, name, price_food, deal_price, deal_until, image_url, available, restaurant_id"
    )
    .in("id", itemIds);
  if (error) throw new Error(error.message);

  const rows = (items ?? []) as (MenuItem & { restaurant_id: string })[];
  const byItem = new Map(rows.map((row) => [row.id, row]));

  const { data: restaurants } = await db()
    .from("restaurants")
    .select("id, name")
    .in("id", [...new Set(rows.map((row) => row.restaurant_id))]);
  const byRestaurant = new Map(
    (restaurants ?? []).map((row) => [row.id as string, row.name as string])
  );

  // The options are read back by id so a size that has since changed price is
  // repeated at what it costs now.
  const { data: chosen } = await db()
    .from("order_item_options")
    .select("order_item_id, option_id")
    .in("order_item_id", order.lines.map((line) => line.id));

  const optionIds = [
    ...new Set(
      (chosen ?? [])
        .map((row) => row.option_id as string | null)
        .filter((id): id is string => Boolean(id))
    ),
  ];
  const { data: options } = optionIds.length
    ? await db()
        .from("item_options")
        .select("id, name, price_delta, available")
        .in("id", optionIds)
    : { data: [] };
  const byOption = new Map((options ?? []).map((row: any) => [row.id as string, row]));

  const repeats: RepeatLine[] = [];
  const blocked: RepeatBlock[] = [];

  for (const line of order.lines) {
    const item = byItem.get(line.menu_item_id);
    if (!item) {
      blocked.push({ name: line.name, reason: "no longer on the menu" });
      continue;
    }
    if (item.available === false) {
      blocked.push({ name: item.name, reason: "sold out today" });
      continue;
    }

    const chosenHere = (chosen ?? [])
      .filter((row) => row.order_item_id === line.id)
      .map((row) => byOption.get(row.option_id as string))
      .filter((option) => option && option.available !== false);

    repeats.push({
      itemId: item.id,
      optionIds: chosenHere.map((option: any) => option.id as string),
      name: item.name,
      restaurantId: item.restaurant_id,
      restaurantName: byRestaurant.get(item.restaurant_id) ?? "",
      imageUrl: item.image_url ?? "",
      unitPrice:
        sellingNow(item) +
        chosenHere.reduce(
          (sum: number, option: any) => sum + (option.price_delta as number),
          0
        ),
      choices: chosenHere.map((option: any) => option.name as string),
      qty: line.qty,
      forName: "",
      containerPct: pctOf(item),
    });
  }
  return { lines: repeats, blocked };
}

export type FeeStory = {
  /** Containers on this order. */
  items: number;
  /** Delivery charged on it. */
  fee: number;
  /** A flash drop was on when this was priced. */
  flashFee: number | null;
};

/**
 * Why this order's delivery is what it is: the containers on it and the band
 * they land in, and nothing else.
 *
 * It used to have to explain a top-up as well, because a second order on the
 * same number paid only the difference. That is gone. An order's delivery is
 * now the room its own containers take, which is the one thing the page can
 * explain without knowing about orders the reader cannot see.
 */
export async function feeStory(order: FullOrder): Promise<FeeStory> {
  return {
    items: order.lines.reduce((count, line) => count + line.qty, 0),
    fee: order.fee,
    flashFee: order.batch.flash_fee,
  };
}

async function checkCapacity(batch: Batch): Promise<string | null> {
  if (batch.capacity === null) return null;
  const count = (await orderCounts([batch.id])).get(batch.id) ?? 0;
  return count >= batch.capacity
    ? "That batch is full. The car only holds so many boxes, so pick the next one."
    : null;
}

/**
 * A customer row for somebody who has paid us, with no order behind it.
 *
 * Somebody who hands over ₦20,000 for an errand is a customer: they paid and
 * they got a thing. Before this they were a name on a request and nothing
 * else, because the only door into the customers table was placing an order.
 *
 * It writes no promoter, because an errand has nobody to credit and the ask
 * form never asks. Their first real order still can: the promoter column is
 * filled in then, and never over one already there.
 */
export async function ensureCustomer(args: {
  phone: string;
  name: string;
  hostel?: string;
}): Promise<void> {
  const phone = normalisePhone(args.phone);
  const name = args.name.trim();
  if (!phone || name === "") return;

  const { data } = await db()
    .from("customers")
    .select("phone")
    .eq("phone", phone)
    .maybeSingle();

  // Already known. Their name and block are theirs to change at a checkout,
  // and an errand is a worse source for both than an order they typed.
  if (data) return;

  const row = { phone, name, hostel: (args.hostel ?? "").trim(), pin: newPin() };
  const { error } = await db().from("customers").insert(row);
  // Nothing here is worth failing the thing that called it: the money is
  // already recorded and a missing customer row can be made at a checkout.
  if (error) await db().from("customers").insert({ phone, name, pin: row.pin });
}

/**
 * Whether this number has ordered before.
 *
 * Counted in orders rather than in customer rows, because the two stopped
 * meaning the same thing. A customer row is now written for somebody who
 * paid for an errand with no order behind it, and if having a row meant
 * "returning" she would lose the first-order discount she has never used and
 * her promoter would lose a lifetime commission nobody ever earned.
 *
 * A cancelled or refunded order is not an order anybody made, so it does not
 * spend a first order either.
 */
export async function isReturningCustomer(phone: string): Promise<boolean> {
  const { count } = await db()
    .from("orders")
    .select("id", { count: "exact", head: true })
    .eq("customer_phone", phone)
    .not("status", "in", NOT_ORDERS_SQL);
  return (count ?? 0) > 0;
}

/**
 * Writes the customer row on first order, binding the promoter code to the
 * phone number permanently. On later orders the name and hostel are refreshed
 * but `promoter_code` is deliberately never touched. That is what makes the
 * commission lifetime (brief §13, "Key rule").
 */
async function bindCustomer(args: {
  phone: string;
  name: string;
  hostel: string;
  returning: boolean;
  /** How they paid this time, kept the way the name and the block are, so
   *  somebody who always pays by card is not put back on a transfer by a new
   *  phone or a cleared browser. */
  paymentMethod?: "transfer" | "card";
  /** Who they said they heard about us from, on their first order. */
  heardFrom?: string;
  /** And in their own words, where none of the list fitted. Kept exactly
   *  as typed: it is the only free sentence this shop ever gets about how
   *  somebody found it. */
  heardSaid?: string;
  /** Where they were when they first saw us. Written once, like the
   *  promoter: whatever introduced somebody introduced them once, and the
   *  orders after that are not Google's doing. */
  cameFrom?: string;
}): Promise<void> {
  const way = args.paymentMethod ?? "transfer";

  // Checked against the promoters table rather than trusted: the code comes
  // off a form, and a made-up one would pay commission to nobody for ever.
  const heardFrom =
    args.heardFrom && (await realPromoter(args.heardFrom)) ? args.heardFrom.trim() : null;
  // Their own sentence, trimmed to something a column can hold and
  // otherwise left exactly as typed: the capitals and the block name are
  // the half of it worth having.
  const heardWords = String(args.heardSaid ?? "").trim().slice(0, 120);

  // Whether the row is there, which is no longer the same question as
  // whether they have ordered: somebody who paid for an errand has a row and
  // no orders, and inserting over it would fail on the primary key.
  const { data: already } = await db()
    .from("customers")
    .select("phone, promoter_code")
    .eq("phone", args.phone)
    .maybeSingle();

  if (already) {
    const there = (already as { promoter_code?: string | null }).promoter_code ?? "";
    // Never over a promoter already written: that single column is what
    // makes commission lifetime. But a row made by an errand has nobody in
    // it, and the first order they place is still somebody's doing.
    const owed = there.trim() === "" && heardFrom ? { promoter_code: heardFrom } : {};
    // The same rule as the promoter beside it: written once, on the first
    // order, and never over an answer already given.
    const said =
      (already as { heard_said?: string }).heard_said?.trim() === "" && heardWords
        ? { heard_said: heardWords }
        : {};

    const { error } = await db()
      .from("customers")
      .update({
        name: args.name,
        hostel: args.hostel,
        payment_method: way,
        ...owed,
        ...said,
      })
      .eq("phone", args.phone);
    // The column is not there yet, so the rest of the update is worth saving
    // on its own rather than losing the lot to a migration nobody has run.
    if (error) {
      await db()
        .from("customers")
        .update({ name: args.name, hostel: args.hostel, ...owed })
        .eq("phone", args.phone);
    }
    return;
  }

  const row = {
    phone: args.phone,
    name: args.name,
    hostel: args.hostel,
    pin: newPin(),
    // Written once, on the first order, and never touched again. That single
    // column is what makes a promoter's commission lifetime.
    promoter_code: heardFrom,
    heard_said: heardWords,
  };
  const { error } = await db()
    .from("customers")
    .insert({ ...row, payment_method: way, came_from: args.cameFrom ?? "" });
  if (error) {
    const { error: again } = await db()
      .from("customers")
      .insert({ ...row, payment_method: way });
    if (again) await db().from("customers").insert(row);
  }
}

export type OrderLine = OrderItem & {
  name: string;
  restaurant: string;
  /** Where whoever packs this goes to get it. Admin only, and empty for
   *  everything a restaurant makes, which is most of it. */
  source: string;
  /** "Large", "Pepperoni". What she reads out at the counter. */
  choices: string[];
  /** The same choices with the question each one answers, so "Regular"
   *  reads as the size rather than as one more word in a row. Empty on a
   *  database that cannot join the menu's groups on. */
  picks?: Chosen[];
};
export type GroupShare = {
  id: string;
  order_no: number | null;
  for_name: string | null;
  total: number;
  status: Order["status"];
  customer_name: string;
  customer_phone: string;
  hostel: string;
  /** That person's own food, so the page can itemise who has what. */
  lines: OrderLine[];
};
export type GroupMember = {
  id: string;
  name: string;
  phone: string;
  hostel: string;
};
export type FullOrder = Order & {
  batch: Batch;
  lines: OrderLine[];
  group: OrderGroup | null;
  shares: GroupShare[];
  /** Everyone named in the group, with a number to call. */
  members: GroupMember[];
};

/**
 * The bit of an order that belongs in a link.
 *
 * Orders carry a seven character code as well as their long identifier, and
 * every lookup already accepts either. This is what turns a freshly made
 * order into the short one, for the address somebody is about to be sent to
 * and quite possibly to paste to a friend.
 */
export async function orderLinkId(id: string): Promise<string> {
  const { data } = await db().from("orders").select("short").eq("id", id).maybeSingle();
  return (data?.short as string | null) || id;
}

export async function getOrder(id: string): Promise<FullOrder | null> {
  // Either the long identifier or the short code: every link ever sent has
  // to go on working, and the short one is what new links use.
  const { data: order } = await db()
    .from("orders")
    .select("*")
    .eq(lookupColumn(id), id)
    .maybeSingle();
  if (!order) return null;

  const batch = await getBatch(order.batch_id);
  if (!batch) return null;

  return {
    ...(order as Order),
    batch,
    lines: await linesFor([(order as Order).id]),
    group: await getGroup(order.group_id),
    shares: await sharesFor(order.group_id),
    members: await membersOf(order.group_id),
  };
}

async function getGroup(id: string | null): Promise<OrderGroup | null> {
  if (!id) return null;
  const { data } = await db().from("order_groups").select("*").eq("id", id).maybeSingle();
  return (data as OrderGroup) ?? null;
}

/** Every share of a group, so the leader can see who has not paid. */
export async function sharesFor(groupId: string | null): Promise<GroupShare[]> {
  if (!groupId) return [];
  const { data } = await db()
    .from("orders")
    .select(
      "id, order_no, for_name, total, status, customer_name, customer_phone, hostel"
    )
    .eq("group_id", groupId)
    .order("order_no");

  const rows = (data ?? []) as Omit<GroupShare, "lines">[];
  const lines = await linesFor(rows.map((row) => row.id));
  return rows.map((row) => ({
    ...row,
    lines: lines.filter((line) => line.order_id === row.id),
  }));
}

/** Order lines with the item and restaurant names joined on. */
export async function linesFor(orderIds: string[]): Promise<OrderLine[]> {
  if (orderIds.length === 0) return [];
  const ask = (columns: string) =>
    db().from("order_items").select(columns).in("order_id", orderIds);

  // Where to get it comes back with the line, because the moment anybody
  // needs it is the moment they are looking at the order. Asked for
  // defensively: a database without that column yet refuses the whole
  // statement, and an order list is not a thing that may go blank.
  // The group each choice came from travels with it, because a bare
  // "Regular" on an order made somebody ring to ask which size that was.
  // Asked for in the same defensive way as the source above: an older
  // database refuses the whole statement rather than the one join, and an
  // order list is not a thing that may go blank.
  const withGroups =
    "order_item_options(name_at_order, item_options(item_option_groups(name)))";
  let { data, error } = await ask(
    `*, menu_items(name, source, restaurants(name)), ${withGroups}`
  );
  if (error) {
    ({ data, error } = await ask(
      "*, menu_items(name, source, restaurants(name)), order_item_options(name_at_order)"
    ));
  }
  if (error) {
    ({ data, error } = await ask(
      "*, menu_items(name, restaurants(name)), order_item_options(name_at_order)"
    ));
  }
  if (error) throw new Error(error.message);

  return (data ?? []).map((row: any) => ({
    choices: (row.order_item_options ?? []).map((o: any) => o.name_at_order),
    picks: (row.order_item_options ?? []).map((o: any) => ({
      group: o.item_options?.item_option_groups?.name ?? "",
      name: o.name_at_order ?? "",
    })),
    id: row.id,
    order_id: row.order_id,
    menu_item_id: row.menu_item_id,
    qty: row.qty,
    unit_price_at_order: row.unit_price_at_order,
    for_name: row.for_name,
    name: row.menu_items?.name ?? "(removed item)",
    restaurant: row.menu_items?.restaurants?.name ?? "Unknown",
    source: row.menu_items?.source ?? "",
  }));
}

/** The most recent order for a phone number. Powers one-tap reorder. */
export async function lastOrderForPhone(phone: string): Promise<FullOrder | null> {
  const { data } = await db()
    .from("orders")
    .select("id")
    .eq("customer_phone", phone)
    .not("status", "in", NOT_ORDERS_SQL)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  return data ? getOrder(data.id as string) : null;
}

/** An open batch this phone already has an order in, for "add to my order". */
export async function openOrderForPhone(
  phone: string
): Promise<{ batch: Batch; items: number } | null> {
  const { data } = await db()
    .from("orders")
    .select("batch_id, batches!inner(status, cut_off_at)")
    .eq("customer_phone", phone)
    .not("status", "in", NOT_ORDERS_SQL)
    .eq("batches.status", "open")
    .gt("batches.cut_off_at", new Date().toISOString())
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (!data) return null;

  const batch = await getBatch(data.batch_id as string);
  if (!batch) return null;

  const load = await existingLoad(batch.id, phone);
  return { batch, items: load.items };
}

/** Every order this phone has placed, newest first, for the history page. */
export async function ordersForPhone(phone: string): Promise<FullOrder[]> {
  /*
   * Theirs, and the ones somebody sent them.
   *
   * A parent and their child are not two customers who happen to share a
   * block. The father orders and pays on his own line, the food is for the
   * son, and the son could see nothing at all: his own page said he had
   * never ordered, while the thing he ate last week sat under somebody
   * else's number.
   *
   * Signing in still takes that person's own number and their own PIN, so
   * this shows somebody what was sent to them and nothing else. Whose
   * order it was is on the order, and the page says so.
   */
  const [mine, sent] = await Promise.all([
    db()
      .from("orders")
      .select("id, created_at")
      .eq("customer_phone", phone)
      .order("created_at", { ascending: false })
      .limit(50),
    db()
      .from("orders")
      .select("id, created_at")
      .eq("deliver_to_phone", phone)
      .neq("customer_phone", phone)
      .order("created_at", { ascending: false })
      .limit(50),
  ]);

  const rows = [...(mine.data ?? []), ...(sent.data ?? [])]
    .sort((a, b) =>
      String(b.created_at ?? "").localeCompare(String(a.created_at ?? ""))
    )
    .slice(0, 50);

  const orders = await Promise.all(rows.map((row) => getOrder(row.id as string)));
  return orders.filter((order): order is FullOrder => order !== null);
}

/**
 * One order's rating, saved the same way whoever asked.
 *
 * The website asks through a form action and the app through its own endpoint,
 * so the rules about what counts as an answer live here rather than in both.
 * Knowing the order's id is the credential, exactly as it is for reading it:
 * the link is the thing people are given.
 */
export async function saveRating(
  id: string,
  rating: number,
  note: string
): Promise<{ error: string | null }> {
  if (!id) return { error: "Something went wrong." };
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
    return { error: "Pick between one and five stars." };
  }

  const order = await getOrder(id);
  if (!order) return { error: "That order could not be found." };
  if (order.batch.stage !== "handed_out" && order.status !== "delivered") {
    return { error: "You can rate this once it has arrived." };
  }
  if (order.status === "refunded") {
    return { error: "A refunded order cannot be rated." };
  }

  const { error } = await db()
    .from("orders")
    .update({
      rating,
      feedback: note.trim().slice(0, 500),
      rated_at: new Date().toISOString(),
    })
    .eq("id", id);

  return { error: error ? "Could not save that just now." : null };
}

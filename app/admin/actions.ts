"use server";

import { soldOutSaid } from "@/lib/refunds";
import { tidyHandle } from "@/lib/came-from";
import { messagingNumber, normalisePhone } from "@/lib/phone";
import { everyChannel, channelLabel, tidyChannel } from "@/lib/came-from";
import { openDaysText } from "@/lib/open-days";
import { redirect } from "next/navigation";
import { revalidatePath, updateTag } from "next/cache";
import { isSignedIn, passwordMatches, signIn, signOut } from "@/lib/admin-auth";
import {
  clearWrongPasswords,
  noteWrongPassword,
  waitBeforeTrying,
  waitSaid,
} from "@/lib/admin-gate";
import { batchSheet, mergeRoute, stillOpen } from "@/lib/admin";
import { db } from "@/lib/supabase";
import {
  STAGES,
  backFromCounter,
  stageIndex,
  stillShopping,
  type BatchStage,
} from "@/lib/stages";
import { type BatchSlot } from "@/lib/config";
import { hoursByDay, deliveryWindows, externalUrl, safeSettings, sayWindow } from "@/lib/settings";
import { runSchedule } from "@/lib/schedule";
import { guessAisle } from "@/lib/aisles";
import { nextLanding, orderByRef, planById, raiseCycle } from "@/lib/plans";
import { tidyName } from "@/lib/case";
import { deliverySlots, windowPhrase } from "@/lib/same-day";
import { lagosInstant, lagosToday } from "@/lib/time";
import {
  clearDeadGroups,
  createSameDayBatch,
  ensureUpcomingBatches,
  openCarsForPaid,
  openRunsBetween,
} from "@/lib/batches";
import { closeGroup } from "@/lib/groups";
import { isPaid, moveOrder, placeOrder, NOT_ORDERS_SQL } from "@/lib/orders";
import {
  approveReferral,
  enrolCustomer,
  noteReferrals,
  rejectReferral,
  withdrawReferralFor,
} from "@/lib/referrals";
import { splitDayCosts } from "@/lib/day-costs";
import { followRun, followRuns } from "@/lib/run-follow";
import { newRunnerToken } from "@/lib/runner";
import { runForAction } from "@/lib/runner-server";
import { canTravel, groupCarts } from "@/lib/group-carts";
import {
  deleteCheckoutLink,
  saveCheckoutLink,
  setCheckoutLinkActive,
} from "@/lib/checkout-links";
import { fileFrom, uploadImage } from "@/lib/uploads";
import { parseMenuText } from "@/lib/menu-import";
import {
  parseCatalogue,
  shelfText,
  type ImportedGroup,
  type ImportedProduct,
} from "@/lib/skincare-import";
import { skincareShelves } from "@/lib/skincare";
import { COUNTERS, counterShelves } from "@/lib/counter";
import { areaText } from "@/lib/areas";
import { codeFrom } from "@/lib/promoter-applications";
import { typicalRate } from "@/lib/promoters";
import {
  ATTACHMENT_LIMIT,
  emailList,
  sendOneEmail,
  fromAs,
  fromParts,
  wordsFrom,
  type Attachment,
} from "@/lib/email";
import { addressOf, READS_AT, replySubject } from "@/lib/mail";
import { placesText } from "@/lib/run-places";
import {
  actAs,
  newPin,
  signInCustomer,
  signOutCustomer,
  stopActing,
} from "@/lib/customer-auth";
import { recordDeletion } from "@/lib/deletions";
import {
  choicesOn,
  nudgeLinePrice,
  orderOfLine,
  orderOfOption,
  retotal,
} from "@/lib/order-edit";
import { tripForBox } from "@/lib/box-day";
import { naira, orderRef } from "@/lib/money";
import { OFFER_DAYS } from "@/lib/coupons";
import { namedPromoters, realPromoter } from "@/lib/promoters";
import {
  pushDeal,
  pushDealTo,
  pushToPhone,
  tellAtCounter,
  tellDelivered,
} from "@/lib/push";
import { recordDealSend } from "@/lib/deal-sends";
import { freeNumber, quietUntil, type SavedCart } from "@/lib/carts";
import { placeSkincareOrder } from "@/app/actions";

async function assertAdmin(): Promise<void> {
  if (!(await isSignedIn())) throw new Error("Not signed in.");
}

export async function login(
  _prev: { error: string | null },
  form: FormData
): Promise<{ error: string | null }> {
  /*
   * A pause between wrong passwords, checked before the password is.
   *
   * Checked first on purpose: the point is that a machine cannot keep
   * asking, and a throttle that still compares the password on every
   * request is a throttle that still answers every request.
   *
   * The right password during a pause is refused along with the wrong
   * ones, which is the uncomfortable half of this and is not avoidable.
   * Letting a correct password through a pause would mean the pause stops
   * nobody: guessing is exactly the act of eventually being correct. The
   * waits are kept short for that reason rather than this being an
   * oversight.
   */
  const wait = await waitBeforeTrying();
  if (wait > 0) return { error: `Too many tries. ${waitSaid(wait)}` };

  if (!passwordMatches(String(form.get("password") ?? ""))) {
    const paused = await noteWrongPassword();
    return {
      error:
        paused > 0
          ? `Wrong password. ${waitSaid(paused)}`
          : "Wrong password.",
    };
  }

  await clearWrongPasswords();
  await signIn();
  revalidatePath("/admin", "layout");
  return { error: null };
}

export async function logout(): Promise<void> {
  await signOut();
  revalidatePath("/admin", "layout");
}

/**
 * Manual "mark paid". The transfer is matched by the phone number in the
 * narration. This is replaced by a Paystack webhook once reconciliation stops
 * being trivial (brief §13), which is why payment_ref exists from day one.
 */
/** What an order comes to right now, for writing down what was taken. */
async function orderTotal(id: string): Promise<number> {
  const { data } = await db().from("orders").select("total").eq("id", id).maybeSingle();
  return Number((data as { total?: number } | null)?.total ?? 0);
}

export async function markPaid(form: FormData): Promise<void> {
  await assertAdmin();
  const id = String(form.get("order_id"));
  const ref = String(form.get("payment_ref") ?? "").trim();

  await db()
    .from("orders")
    .update({
      status: "paid",
      paid_at: new Date().toISOString(),
      payment_ref: ref || null,
    })
    .eq("id", id);

  // Paid, so if this is on a car it is really going: open it to everyone
  // on the way there.
  await openCarsForPaid([id]);

  // What was actually taken, so an order edited afterwards can still say who
  // owes whom. Separate from the update above: a database without the column
  // yet must still be able to mark an order paid.
  void db()
    .from("orders")
    .update({ charged: await orderTotal(id) })
    .eq("id", id)
    .then(() => undefined, () => undefined);

  // If they have the app, tell them. Not awaited by anything that matters,
  // and a failure here leaves the order paid all the same.
  void (async () => {
    try {
      const { data } = await db()
        .from("orders")
        .select("customer_phone, customer_name")
        .eq("id", id)
        .maybeSingle();
      const row = data as { customer_phone: string; customer_name: string } | null;
      if (!row) return;

      await pushToPhone(row.customer_phone, {
        title: "Payment confirmed",
        body: `Thanks ${row.customer_name.split(" ")[0]}. Your food is on this run.`,
        path: `/o/${id}`,
      });
    } catch {
      /* Nothing said is better than an order that would not save. */
    }
  })();

  /*
   * Their own link.
   *
   * Handed out when an order is paid for, which is the moment somebody
   * has bought our food and has something to recommend. What their link
   * earns is settled later and elsewhere: see noteReferrals, which waits
   * for the food to actually arrive.
   */
  void (async () => {
    try {
      const { data } = await db()
        .from("orders")
        .select("customer_phone, customer_name")
        .eq("id", id)
        .maybeSingle();
      const row = data as { customer_phone: string; customer_name: string } | null;
      if (row?.customer_phone) {
        await enrolCustomer(row.customer_phone, row.customer_name ?? "");
      }
    } catch {
      /* They get one the next time anybody asks. */
    }
  })();

  revalidatePath("/admin", "layout");
}

/**
 * The card link is generated by hand in a payment app and pasted here, so it
 * can be sent again without generating another one.
 */
export async function savePaymentLink(form: FormData): Promise<void> {
  await assertAdmin();
  // Stored with its scheme, so it is a link to somewhere else rather than a
  // path on this site.
  const link = externalUrl(String(form.get("payment_link") ?? ""));

  await db()
    .from("orders")
    .update({ payment_link: link })
    .eq("id", String(form.get("order_id")));

  revalidatePath("/admin", "layout");
  }

/**
 * Ticking a bag off marks everything in it delivered, and untricking it puts
 * it back to paid. The tick used to be a private checklist in the browser
 * that looked identical to the real thing, so a bag could be ticked all
 * evening while its customer's page still read "paid and on the run".
 */
export async function setBagDelivered(form: FormData): Promise<void> {
  await assertAdmin();
  const ids = String(form.get("order_ids") ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);
  if (ids.length === 0) return;

  const delivered = form.get("delivered") === "true";
  await db()
    .from("orders")
    // When it reached them, not only that it did. Unticking clears it,
    // because a correction that leaves yesterday's time behind is worse
    // than no time at all.
    .update({
      status: delivered ? "delivered" : "paid",
      done_at: delivered ? handedOverAt(form, String(form.get("run_date") ?? "")) : null,
    })
    .in("id", ids);

  // Ticking a bag off is the same event as handing a run out, so it says the
  // same thing. Unticking one is a correction and says nothing: a phone that
  // buzzes "delivered" and then buzzes again is worse than one that waited.
  if (delivered) void tellDelivered(ids);

  // The run keeps up with its bags: the last one ticked finishes the run.
  const { data: on } = await db().from("orders").select("batch_id").in("id", ids);
  await followRuns(((on ?? []) as { batch_id: string | null }[]).map((one) => one.batch_id));

  revalidatePath("/admin", "layout");
  revalidatePath("/orders");
  revalidatePath("/o", "layout");
}

/**
 * One order handed over.
 *
 * The run follows it afterwards, so the only order on a Tuesday car finishes
 * the car, and one of six moves the car to the hostels and leaves it there
 * until the other five have gone too. That is the whole reason this can be
 * done from the orders screen rather than only from the run.
 */
export async function markDelivered(form: FormData): Promise<void> {
  await assertAdmin();
  const id = String(form.get("order_id"));
  const { data } = await db()
    .from("orders")
    .update({
      status: "delivered",
      done_at: handedOverAt(form, String(form.get("run_date") ?? "")),
    })
    .eq("id", id)
    .select("batch_id")
    .maybeSingle();
  void tellDelivered([id]);
  // And whoever sent them, if this is their first delivered order.
  void noteReferrals([id]);
  await followRun((data as { batch_id: string | null } | null)?.batch_id);
  revalidatePath("/admin", "layout");
  revalidatePath("/orders");
  revalidatePath("/o", "layout");
}

/**
 * Putting the delivery time right.
 *
 * A run handed out at five and ticked off at seven told everybody on it
 * that their food arrived at seven, which is the shop telling a customer
 * something they know is untrue. Nobody marks twenty bags the moment each
 * one changes hands, so the time has to be correctable rather than only
 * recorded.
 *
 * Read as Lagos wall time, because that is what somebody is reading off
 * their own clock when they type it, and stored as the instant it was.
 * Empty clears it, which is how you undo a mistake rather than guessing
 * at a time to overwrite it with.
 */
/**
 * The moment a bag changed hands, read off the box beside the button.
 *
 * Empty means now, which is the one-tap case: somebody ticking a bag off
 * as they hand it over. A time typed in means the run went out earlier and
 * this is being tidied up afterwards, which is most Saturdays.
 *
 * Taken as Lagos wall time on the day given, because that is the clock
 * somebody is reading off their own phone. A time later than now belongs
 * to yesterday's run rather than to the future.
 */
function handedOverAt(form: FormData, runDate?: string | null): string {
  const said = String(form.get("at") ?? "").trim();
  if (!/^\d{1,2}:\d{2}$/.test(said)) return new Date().toISOString();

  const day = (runDate ?? "").match(/^\d{4}-\d{2}-\d{2}$/)
    ? (runDate as string)
    : lagosToday();
  const when = new Date(`${day}T${said.padStart(5, "0")}:00+01:00`);
  if (Number.isNaN(when.getTime())) return new Date().toISOString();
  // Later than now means they meant the day before: a run handed out at
  // eleven at night and tidied up after midnight is the commonest case.
  if (when.getTime() > Date.now() + 60_000) {
    return new Date(when.getTime() - 86_400_000).toISOString();
  }
  return when.toISOString();
}

export async function setDeliveredAt(form: FormData): Promise<void> {
  await assertAdmin();

  const id = String(form.get("order_id"));
  if (id === "") return;
  const said = String(form.get("delivered_at") ?? "").trim();

  // "2026-10-14T17:05" off a datetime-local box. Nigeria is a fixed UTC+1
  // with no daylight saving, so the offset is written straight on.
  const when = said === "" ? null : new Date(`${said}:00+01:00`);
  if (when !== null && Number.isNaN(when.getTime())) return;
  // A delivery in the future is a typo, and one that would show on
  // somebody's page as arriving tomorrow.
  if (when !== null && when.getTime() > Date.now() + 60_000) return;

  await db()
    .from("orders")
    .update({ done_at: when === null ? null : when.toISOString() })
    .eq("id", id);

  revalidatePath("/admin", "layout");
  revalidatePath("/o", "layout");
  revalidatePath("/orders");
}

/**
 * Why money is owed back on this order, and whether it has gone.
 *
 * The owing itself is recorded by the edit that caused it: take the sold
 * out pie off the order and the money for it is owed, without anybody
 * pressing anything here. What these two are for is the part a machine
 * cannot know. Why it happened, so the customer reads a sentence instead
 * of a figure, and whether the transfer has actually been made, which is
 * done by hand in a banking app and so has to be said by hand here.
 */
export async function sayWhyRefund(form: FormData): Promise<void> {
  await assertAdmin();
  const orderId = String(form.get("order_id") ?? "");
  if (orderId === "") return;

  await db()
    .from("orders")
    .update({ refund_said: String(form.get("said") ?? "").trim().slice(0, 300) })
    .eq("id", orderId);

  revalidatePath("/admin", "layout");
  // Their own page carries the reason, so it has to hear about it.
  revalidatePath("/o", "layout");
}

/**
 * The money went back, or it did not after all.
 *
 * Both directions, because the mark is somebody's memory of a transfer and
 * memories of transfers are wrong often enough to need an undo. Clearing
 * it puts the order back on the list of what the shop owes.
 */
export async function markRefundPaid(form: FormData): Promise<void> {
  await assertAdmin();
  const orderId = String(form.get("order_id") ?? "");
  if (orderId === "") return;

  const sent = String(form.get("sent") ?? "") !== "no";

  await db()
    .from("orders")
    .update({ refund_paid_at: sent ? new Date().toISOString() : null })
    .eq("id", orderId);

  revalidatePath("/admin", "layout");
  revalidatePath("/o", "layout");
}

/** Refunds are same-night and in full. There are no partial refunds here. */
export async function refundOrder(form: FormData): Promise<void> {
  await assertAdmin();
  const id = String(form.get("order_id"));
  await db().from("orders").update({ status: "refunded" }).eq("id", id);
  // An introduction that ended in the shop handing the money back is not
  // an introduction the shop pays for. Only one still waiting: an
  // approved one may already have been spent, and taking that back
  // quietly would leave somebody short at a checkout with no reason why.
  void withdrawReferralFor(id, "The order was refunded.");
  revalidatePath("/admin", "layout");
}

/**
 * Calling off an order nobody paid for.
 *
 * A test, a duplicate, somebody who changed their mind before any money
 * moved. Deleting it would take the row out of the books and leave a gap in
 * the numbering nobody could explain later, so it is cancelled instead: it
 * still exists and says what happened, and every count leaves it out.
 *
 * Refused the moment money has moved, whatever the form says, because that
 * is a refund and a refund is somebody being given something back.
 */
export async function cancelOrder(form: FormData): Promise<void> {
  await assertAdmin();

  const id = String(form.get("order_id"));
  const { data: order } = await db()
    .from("orders")
    .select("paid_at, status")
    .eq("id", id)
    .maybeSingle();

  if (!order || order.paid_at || order.status !== "pending") return;

  const { data: was } = await db()
    .from("orders")
    .update({ status: "cancelled" })
    .eq("id", id)
    .select("batch_id")
    .maybeSingle();

  void withdrawReferralFor(id, "The order was cancelled.");

  // A cancelled order is no longer something the run is waiting on, so a run
  // whose only outstanding order this was can finish now.
  await followRun((was as { batch_id: string | null } | null)?.batch_id);
  revalidatePath("/admin", "layout");
}

/**
 * Taking an order off the books altogether.
 *
 * Cancelling is the ordinary answer and leaves a row that says what
 * happened. This is for the ones that should never have existed: a test, a
 * bot, a duplicate of a duplicate. It really is gone, and the numbering
 * simply skips it.
 *
 * Only ever an order nobody paid for. Checked here rather than trusted from
 * the form, because a delete is the one thing that cannot be undone by
 * clicking something else.
 */
export async function deleteOrder(form: FormData): Promise<void> {
  await assertAdmin();

  const id = String(form.get("order_id"));
  // Everything, not the three columns the check needs: what is written down
  // has to be enough to put the order back, and a deleted row cannot be
  // asked for afterwards.
  const { data: order } = await db()
    .from("orders")
    .select("*")
    .eq("id", id)
    .maybeSingle();

  if (!order || order.paid_at) return;
  // Cancel it first. A live order is somebody waiting for food, and going
  // from waiting to gone in one press is how #1019 disappeared overnight
  // with nobody able to say what had happened to it. Cancelling is the
  // decision; deleting is only tidying up afterwards.
  if (order.status !== "cancelled") return;

  // The lines and the choices on them, so what is written down is the whole
  // order rather than its heading. They cascade away with it.
  const { data: lines } = await db()
    .from("order_items")
    .select("*, order_item_options(*)")
    .eq("order_id", id);

  // Its lines go with it: order_items cascades on this delete.
  await db().from("orders").delete().eq("id", id);

  await recordDeletion({
    kind: "order",
    label: `${orderRef(order as { order_no: number | null; id: string })} · ${order.customer_name} · ${naira(order.total as number)}`,
    who: "admin",
    detail: "Admin, order page",
    body: { order, lines: lines ?? [] },
  });

  // A group with nothing left in it is a group that never happened.
  if (order.group_id) {
    const { count } = await db()
      .from("orders")
      .select("id", { count: "exact", head: true })
      .eq("group_id", order.group_id as string);
    if ((count ?? 0) === 0) {
      await db().from("order_groups").delete().eq("id", order.group_id as string);
    }
  }

  revalidatePath("/admin", "layout");

  // Deleting from the order's own page left you standing on the page of an
  // order that no longer exists, which renders as a 404 telling a shop owner
  // their link is old. Say it is done, and go back to the list.
  redirect(`/admin/orders?deleted=${encodeURIComponent(
    orderRef(order as { order_no: number | null; id: string })
  )}`);
}

/**
 * Changing what is in an order after it was placed.
 *
 * A box says "a cake" and the conversation says twelve inches, vanilla, with
 * something written on it. Somebody has to be able to make the order say
 * that, or the order and the agreement drift apart and the wrong thing gets
 * delivered on the strength of a page nobody updated.
 *
 * All of these edit this one order. The collection everybody else buys is
 * untouched, which is the whole point of doing it here.
 */
export async function setLineQty(form: FormData): Promise<void> {
  await assertAdmin();
  const lineId = String(form.get("line_id") ?? "");
  if (lineId === "") return;

  const orderId = await orderOfLine(lineId);
  if (orderId === "") return;

  const qty = Math.round(Number(String(form.get("qty") ?? "")));
  if (!Number.isFinite(qty) || qty < 0 || qty > 99) return;

  // Nothing of it left is not a line. Its options go with it.
  if (qty === 0) {
    await db().from("order_item_options").delete().eq("order_item_id", lineId);
    await db().from("order_items").delete().eq("id", lineId);
  } else {
    const fields: Record<string, number> = { qty };
    const price = Math.round(Number(String(form.get("unit_price") ?? "")));
    if (Number.isFinite(price) && price >= 0) fields.unit_price_at_order = price;
    await db().from("order_items").update(fields).eq("id", lineId);
  }

  await retotal(orderId);
  revalidatePath("/admin", "layout");
  // Their own page shows what is in the order, so it has to be told
  // as well: an edit nobody can see is an edit that did not happen.
  revalidatePath("/o", "layout");
}

/**
 * Making a line a different thing.
 *
 * "Two rice, but the ten kilo one" is not a quantity change and not a new
 * line: it is the same line, a different product. Doing it as a delete and
 * an add loses the choices on it and takes two presses to get wrong.
 */
export async function swapOrderLine(form: FormData): Promise<void> {
  await assertAdmin();
  const lineId = String(form.get("line_id") ?? "");
  const itemId = String(form.get("menu_item_id") ?? "");
  if (lineId === "" || itemId === "") return;

  const orderId = await orderOfLine(lineId);
  if (orderId === "") return;

  // Today's price for the new thing unless somebody types one, because the
  // thing being swapped in was not priced when this order was placed.
  const typed = Math.round(Number(String(form.get("unit_price") ?? "")));
  let price = Number.isFinite(typed) && typed >= 0 ? typed : -1;
  if (price < 0) {
    const { data } = await db()
      .from("menu_items")
      .select("price_food")
      .eq("id", itemId)
      .maybeSingle();
    price = Number((data as { price_food?: number } | null)?.price_food ?? 0);
  }

  // The choices on the line outlive the swap, and a line's price includes
  // them, so they are carried onto the new thing's price rather than
  // silently stopping being charged for.
  await db()
    .from("order_items")
    .update({
      menu_item_id: itemId,
      unit_price_at_order: price + (await choicesOn(lineId)),
    })
    .eq("id", lineId);

  await retotal(orderId);
  revalidatePath("/admin", "layout");
  revalidatePath("/o", "layout");
}

export async function addOrderLine(form: FormData): Promise<void> {
  await assertAdmin();
  const orderId = String(form.get("order_id") ?? "");
  const itemId = String(form.get("menu_item_id") ?? "");
  if (orderId === "" || itemId === "") return;

  const qty = Math.round(Number(String(form.get("qty") ?? "1"))) || 1;

  // Today's price unless somebody types one. A thing agreed on WhatsApp is
  // often not the price on the shelf, which is the reason the box is high
  // level in the first place.
  const typed = Math.round(Number(String(form.get("unit_price") ?? "")));
  let price = Number.isFinite(typed) && typed >= 0 ? typed : -1;
  if (price < 0) {
    const { data } = await db()
      .from("menu_items")
      .select("price_food")
      .eq("id", itemId)
      .maybeSingle();
    price = Number((data as { price_food?: number } | null)?.price_food ?? 0);
  }

  await db().from("order_items").insert({
    order_id: orderId,
    menu_item_id: itemId,
    qty: Math.min(99, Math.max(1, qty)),
    unit_price_at_order: price,
  });

  await retotal(orderId);
  revalidatePath("/admin", "layout");
  // Their own page shows what is in the order, so it has to be told
  // as well: an edit nobody can see is an edit that did not happen.
  revalidatePath("/o", "layout");
}

/**
 * A choice made up for this one order.
 *
 * Twelve inches, in red, with her name on it. None of that is on any menu
 * and none of it should be: a shop that has to have thought of every option
 * in advance is a shop that can never say yes to anything. So the name and
 * what it adds are typed, and they belong to this line alone.
 */
export async function addLineOption(form: FormData): Promise<void> {
  await assertAdmin();
  const lineId = String(form.get("line_id") ?? "");
  const name = String(form.get("name") ?? "").trim();
  if (lineId === "" || name === "") return;

  const orderId = await orderOfLine(lineId);
  if (orderId === "") return;

  // Negative on purpose: agreeing something smaller should be able to take
  // money off, not only put it on.
  const delta = Math.round(Number(String(form.get("delta") ?? "0")));

  const worth = Number.isFinite(delta) ? delta : 0;

  await db().from("order_item_options").insert({
    order_item_id: lineId,
    option_id: null,
    name_at_order: name.slice(0, 120),
    price_delta_at_order: worth,
  });

  // The line's price is the thing plus its choices, so adding a choice moves
  // it. The rows beside it only say what was chosen; nothing adds them up
  // afterwards, because the checkout already did.
  await nudgeLinePrice(lineId, worth);

  await retotal(orderId);
  revalidatePath("/admin", "layout");
  // Their own page shows what is in the order, so it has to be told
  // as well: an edit nobody can see is an edit that did not happen.
  revalidatePath("/o", "layout");
}

export async function removeLineOption(form: FormData): Promise<void> {
  await assertAdmin();
  const id = String(form.get("option_row_id") ?? "");
  if (id === "") return;

  const orderId = await orderOfOption(id);
  // Read before it is deleted: afterwards there is nothing to say what the
  // choice was worth, and the line would keep charging for it.
  const { data: going } = await db()
    .from("order_item_options")
    .select("order_item_id, price_delta_at_order")
    .eq("id", id)
    .maybeSingle();

  await db().from("order_item_options").delete().eq("id", id);

  if (going) {
    const row = going as { order_item_id: string; price_delta_at_order?: number };
    await nudgeLinePrice(row.order_item_id, -Number(row.price_delta_at_order ?? 0));
  }
  if (orderId !== "") await retotal(orderId);
  revalidatePath("/admin", "layout");
  // Their own page shows what is in the order, so it has to be told
  // as well: an edit nobody can see is an edit that did not happen.
  revalidatePath("/o", "layout");
}

/** The price is agreed. The order stops saying it might still move. */
export async function settleCustom(form: FormData): Promise<void> {
  await assertAdmin();
  const orderId = String(form.get("order_id") ?? "");
  if (orderId === "") return;
  await db().from("orders").update({ custom_pending: false }).eq("id", orderId);
  revalidatePath("/admin", "layout");
  revalidatePath("/o", "layout");
}

/**
 * Agreeing the day a box goes.
 *
 * Somebody said any day was fine, or asked for one we cannot do. This is
 * where the day becomes real: their page stops saying we are agreeing one
 * and names it.
 */
export async function setBoxDay(form: FormData): Promise<void> {
  await assertAdmin();
  const orderId = String(form.get("order_id") ?? "");
  const day = String(form.get("run_date") ?? "").trim();
  if (orderId === "" || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return;

  const { data: order } = await db()
    .from("orders")
    .select("batch_id")
    .eq("id", orderId)
    .maybeSingle();
  const batchId = (order as { batch_id?: string } | null)?.batch_id ?? "";
  if (batchId === "") return;

  await db()
    .from("batches")
    .update({ run_date: day, cut_off_at: lagosInstant(day, 23, 59) })
    .eq("id", batchId)
    .eq("kind", "box");

  await db().from("orders").update({ wanted_on: day }).eq("id", orderId);
  revalidatePath("/admin", "layout");
  revalidatePath("/o", "layout");
}

/**
 * The next one in a repeat, raised by hand.
 *
 * Nothing here charges itself and nothing here should: a shop that takes
 * money on a schedule is a shop that takes money for a box nobody checked.
 * So this makes the next order, unpaid, and hands back a link to send them.
 *
 * Copied from what the order finally became rather than what was first
 * ordered. If it was changed to barbecue beef in a chat six weeks ago, the
 * next one is barbecue beef, or somebody goes and buys the wrong thing.
 */
export async function orderAgain(form: FormData): Promise<void> {
  await assertAdmin();
  const orderId = String(form.get("order_id") ?? "");
  const day = String(form.get("run_date") ?? "").trim();
  if (orderId === "") return;

  const { data: old } = await db()
    .from("orders")
    .select("*")
    .eq("id", orderId)
    .maybeSingle();
  if (!old) return;

  const was = old as Record<string, unknown>;
  const wanted = /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : "";

  const trip = await tripForBox(
    wanted,
    `Repeat · ${String(was.customer_name ?? "")}`.slice(0, 60)
  );
  if (!trip) return;

  const { data: made, error } = await db()
    .from("orders")
    .insert({
      batch_id: trip.id,
      customer_phone: was.customer_phone,
      customer_name: was.customer_name,
      hostel: was.hostel,
      subtotal_food: was.subtotal_food,
      fee: was.fee,
      discount: 0,
      total: Number(was.subtotal_food ?? 0) + Number(was.fee ?? 0),
      status: "pending",
      payment_method: was.payment_method,
      customer_note: was.customer_note,
      box_id: was.box_id,
      deliver_to_name: was.deliver_to_name,
      deliver_to_phone: was.deliver_to_phone,
      promoter_code: was.promoter_code,
      repeat_every: was.repeat_every,
      repeat_note: was.repeat_note,
      ...(wanted !== "" ? { wanted_on: wanted } : {}),
    })
    .select("id")
    .single();
  if (error || !made) return;

  // The lines as they stand today, choices and all, including anything
  // agreed in a chat and typed in afterwards.
  const { data: lines } = await db()
    .from("order_items")
    .select("id, menu_item_id, qty, unit_price_at_order, for_name")
    .eq("order_id", orderId);

  for (const line of (lines ?? []) as Record<string, unknown>[]) {
    const { data: copy } = await db()
      .from("order_items")
      .insert({
        order_id: made.id,
        menu_item_id: line.menu_item_id,
        qty: line.qty,
        unit_price_at_order: line.unit_price_at_order,
        for_name: line.for_name,
      })
      .select("id")
      .single();
    if (!copy) continue;

    const { data: chose } = await db()
      .from("order_item_options")
      .select("option_id, name_at_order, price_delta_at_order")
      .eq("order_item_id", line.id as string);

    const carried = (chose ?? []) as Record<string, unknown>[];
    if (carried.length > 0) {
      await db().from("order_item_options").insert(
        carried.map((one) => ({
          order_item_id: copy.id,
          option_id: one.option_id,
          name_at_order: one.name_at_order,
          price_delta_at_order: one.price_delta_at_order,
        }))
      );
    }
  }

  await retotal(made.id as string);
  revalidatePath("/admin", "layout");
  redirect(`/admin/orders/${made.id as string}`);
}

export async function setBatchStatus(form: FormData): Promise<void> {
  await assertAdmin();
  const batchId = String(form.get("batch_id"));
  const status = String(form.get("status"));
  if (!batchId) return;

  const { data: batch } = await db()
    .from("batches")
    .select("stage")
    .eq("id", batchId)
    .maybeSingle();
  const stage = (batch?.stage ?? "ordering") as BatchStage;

  // A run that is not going out is not taking orders either. Only the status
  // moved here, so a cancelled run went on saying "Ordering is open" on its
  // own page and on every order that was already on it, which is the one
  // sentence that could send somebody to pay for a car that is not going.
  //
  // Only where nothing has happened yet: a run cancelled after the shopping
  // keeps where it actually got to, because that is the truth about it.
  const patch: Record<string, string> = { status };
  if (status === "cancelled" && stage === "ordering") patch.stage = "closed";
  // Reopening puts it back where it was, for the same reason: a run taking
  // orders again is a run whose orders are open.
  if (status === "open" && stage === "closed") patch.stage = "ordering";
  if (patch.stage) patch.stage_updated_at = new Date().toISOString();

  await db().from("batches").update(patch).eq("id", batchId);
  revalidatePath("/admin", "layout");
}

/**
 * What the run cost to make. Typed in on the night, so the money tab can show
 * profit rather than "left before fuel and driver".
 */
/**
 * What things actually cost at the counter, line by line.
 *
 * Only the lines somebody typed something into. Most of the time one or two
 * prices moved and the rest were exactly the menu, so a blank means "the menu
 * was right" rather than "this was free", and clearing a figure puts that
 * line back to the menu price.
 */
export async function setCounterSpend(form: FormData): Promise<void> {
  await assertAdmin();
  const batchId = String(form.get("batch_id") ?? "");
  if (!batchId) return;

  const keys = form.getAll("line_key").map(String);
  const typed = form.getAll("paid").map(String);

  for (const [index, key] of keys.entries()) {
    const raw = (typed[index] ?? "").trim();
    const value = Math.round(Number(raw));

    if (raw === "" || !Number.isFinite(value) || value < 0) {
      // Back to the menu price for that one thing.
      await db()
        .from("counter_spend")
        .delete()
        .eq("batch_id", batchId)
        .eq("line_key", key);
      continue;
    }

    // What the customer handed back, when they were asked to cover a gap.
    // Blank is none, which is the usual answer.
    const backRaw = String(form.getAll("recovered")[index] ?? "").trim();
    const back = Math.round(Number(backRaw));
    const recovered = backRaw !== "" && Number.isFinite(back) && back > 0 ? back : 0;

    await db()
      .from("counter_spend")
      .upsert(
        {
          batch_id: batchId,
          line_key: key,
          paid: value,
          recovered,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "batch_id,line_key" }
      );
  }

  revalidatePath("/admin", "layout");
}

/**
 * One figure for everything bought at one counter.
 *
 * "I paid Domino's 67,810": typed once, instead of line by line. It replaces
 * the per-line figures for that counter in the run's profit. Blank puts the
 * counter back to how it was.
 */
export async function setShopTotal(form: FormData): Promise<void> {
  await assertAdmin();
  const batchId = String(form.get("batch_id") ?? "");
  const restaurant = String(form.get("restaurant") ?? "").trim();
  if (!batchId || !restaurant) return;

  const key = `shop:${restaurant}`;
  const raw = String(form.get("paid") ?? "").replace(/[,\s₦]/g, "");
  const value = Math.round(Number(raw));

  if (raw === "" || !Number.isFinite(value) || value < 0) {
    await db().from("counter_spend").delete().eq("batch_id", batchId).eq("line_key", key);
  } else {
    await db()
      .from("counter_spend")
      .upsert(
        { batch_id: batchId, line_key: key, paid: value, recovered: 0, updated_at: new Date().toISOString() },
        { onConflict: "batch_id,line_key" }
      );
  }
  revalidatePath("/admin", "layout");
}

/**
 * Put a menu price up, because a counter really has put it up.
 *
 * Only ever upward, and only from a figure somebody typed after paying it.
 * A counter charging less is usually a promo or a good mood on the day, and
 * following it down would drop the shop's own price on the strength of one
 * afternoon. Charging more tends to stay charged, and a menu that is behind
 * loses money on every order until somebody notices.
 *
 * Never automatic. The figure came from a phone at a counter, so a slipped
 * digit would otherwise raise a price nobody meant to raise.
 */
export async function raiseMenuPrice(form: FormData): Promise<void> {
  await assertAdmin();

  const itemId = String(form.get("item_id") ?? "");
  const by = Math.round(Number(form.get("by") ?? 0));
  if (!itemId || !Number.isFinite(by) || by <= 0) return;

  const { data: item } = await db()
    .from("menu_items")
    .select("price_food")
    .eq("id", itemId)
    .maybeSingle();
  if (!item) return;

  await db()
    .from("menu_items")
    .update({ price_food: (item.price_food as number) + by })
    .eq("id", itemId);

  updateTag("menu");
  revalidatePath("/admin", "layout");
  revalidatePath("/", "layout");
}

/**
 * Move a same day car into another window.
 *
 * Somebody asks for three to six, you ring them, and they are happy to have
 * it at lunchtime instead. That turns two shopping trips into one, and the
 * only way to say so was to have no way to say so.
 *
 * Moving it is all that is needed: trips are clustered by the time asked for,
 * so a car moved into another window joins that trip on its own.
 *
 * The customer is not told by this. It comes from a phone call, so the
 * agreement already happened; changing it here is writing down what was said.
 */
export async function moveSameDayCar(form: FormData): Promise<void> {
  await assertAdmin();

  const id = String(form.get("batch_id") ?? "");
  const at = String(form.get("deliver_at") ?? "");
  if (!id || !at) return;

  const { data: batch } = await db()
    .from("batches")
    .select("kind, stage")
    .eq("id", id)
    .maybeSingle();

  // Only a car, and only one that has not been bought for yet: moving a
  // delivery after the food is in the boot moves nothing but the record.
  if (!batch || batch.kind !== "same_day") return;
  if (batch.stage !== "ordering") return;

  const slot = (await deliverySlots(new Date(), await hoursByDay())).find(
    (one) => one.at === at
  );
  if (!slot) return;

  await db()
    .from("batches")
    .update({
      deliver_at: slot.at,
      delivery_window_text: slot.label,
      run_date: lagosToday(new Date(slot.at)),
      // The enum only knows the two, and nothing reads it on a same day car.
      slot: new Date(slot.at).getUTCHours() >= 16 ? "night" : "afternoon",
    })
    .eq("id", id);

  revalidatePath("/admin", "layout");
  revalidatePath("/");
}

/**
 * What the whole day's driving cost, typed once.
 *
 * She goes to the market once. Asking for the fare on each batch asks
 * for it twice and, typed twice, counts it twice: the day's profit comes
 * out short by a whole fare and nothing anywhere says why. So it is one
 * form for the day, shared out across the batches by how many bags each
 * is carrying, because every sum in the shop reads costs off a batch.
 * See lib/day-costs.ts.
 */
export async function setDayCosts(form: FormData): Promise<void> {
  await assertAdmin();

  const day = String(form.get("day") ?? "").trim();
  if (day === "") return;

  const money = (field: string) => {
    const value = Math.round(Number(form.get(field) ?? 0));
    return Number.isFinite(value) && value > 0 ? value : 0;
  };

  const { data } = await db()
    .from("batches")
    .select("id, kind, status, settled_at, stage")
    .eq("run_date", day)
    .neq("status", "cancelled");

  const batches = ((data ?? []) as {
    id: string;
    kind?: string | null;
    settled_at?: string | null;
    stage?: string | null;
  }[])
    .filter((one) => (one.kind ?? "run") === "run" || one.kind === "same_day")
    // One drive, one fare, and a trip that has left is its own drive. See
    // setRunCosts, where the same rule is written out at length.
    .filter((one) => !one.settled_at && stillShopping(one.stage));
  if (batches.length === 0) return;

  // How many bags each is carrying, which is what the fare is shared out
  // by. Unpaid orders are not in the car and so are not in the split.
  const { data: orders } = await db()
    .from("orders")
    .select("batch_id, status")
    .in("batch_id", batches.map((one) => one.id))
    .not("status", "in", NOT_ORDERS_SQL);

  const bags = new Map<string, number>();
  for (const order of (orders ?? []) as { batch_id: string; status: string }[]) {
    if (!isPaid(order.status)) continue;
    bags.set(order.batch_id, (bags.get(order.batch_id) ?? 0) + 1);
  }

  const shares = splitDayCosts(
    {
      fuel: money("fuel_cost"),
      transport: money("transport_cost"),
      driver: money("driver_cost"),
      other: money("other_cost"),
    },
    batches.map((one) => ({ id: one.id, bags: bags.get(one.id) ?? 0 }))
  );

  const note = String(form.get("cost_note") ?? "").trim();

  for (const share of shares) {
    const costs = {
      // Absent means leave it alone, not set it to nothing. The form stopped
      // asking for fuel and a driver, because the fare is the only one ever
      // answered, and writing a nought for a field nobody was shown would
      // quietly erase the runs that do carry one.
      ...(form.has("fuel_cost") ? { fuel_cost: share.fuel } : {}),
      ...(form.has("driver_cost") ? { driver_cost: share.driver } : {}),
      other_cost: share.other,
      cost_note: note,
    };
    // Transport is the newest of these, and naming a column the database
    // has not been given yet fails the whole update.
    const { error } = await db()
      .from("batches")
      .update({ ...costs, transport_cost: share.transport })
      .eq("id", share.id);
    if (error) await db().from("batches").update(costs).eq("id", share.id);
  }

  revalidatePath("/admin", "layout");
}

export async function setRunCosts(form: FormData): Promise<void> {
  await assertAdmin();
  const money = (field: string) => {
    const value = Math.round(Number(form.get(field) ?? 0));
    return Number.isFinite(value) && value > 0 ? value : 0;
  };

  // The food is priced at the counter now, item by item, so this form no
  // longer carries a figure for the whole shop. Runs reconciled the old way
  // keep theirs: absent means leave it alone, not set it to nothing.
  const whole = form.has("food_spend") ? { food_spend: money("food_spend") } : {};

  const id = String(form.get("batch_id"));
  const note = String(form.get("cost_note") ?? "").trim();

  /*
   * One evening, one set of costs.
   *
   * She goes to the market once, so the fare is one fare. A run and a car
   * of its own on the same night are two batches and one drive, and
   * asking each of them for the fare asks for it twice: typed twice it is
   * counted twice, and the day's profit comes out short by a whole fare
   * with nothing anywhere saying why.
   *
   * So what is typed here is the whole evening's, shared across what is
   * going by how many bags each is carrying, because every sum in the
   * shop reads costs off a batch. One batch on the night and this is
   * exactly what it always was. See lib/day-costs.ts.
   */
  const { data: mine } = await db()
    .from("batches")
    .select("run_date, kind")
    .eq("id", id)
    .maybeSingle();
  const day = (mine as { run_date?: string } | null)?.run_date ?? "";
  const kind = ((mine as { kind?: string | null } | null)?.kind ?? "run");

  const sharing =
    day !== "" && (kind === "run" || kind === "same_day")
      ? await (async () => {
          const { data } = await db()
            .from("batches")
            .select("id, kind, status, settled_at, stage")
            .eq("run_date", day)
            .neq("status", "cancelled");
          return ((data ?? []) as {
            id: string;
            kind?: string | null;
            settled_at?: string | null;
            stage?: string | null;
          }[])
            .filter((one) => (one.kind ?? "run") === "run" || one.kind === "same_day")
            /*
             * And only the ones that have not left yet.
             *
             * A fare is shared because she goes to the market once: a run
             * and a car of its own being shopped for at the same time are
             * one drive and one keke. Two trips on one date are not that.
             * The driver goes out, drops at the school and comes back for
             * the next lot, which is two journeys and two fares, and
             * halving one of them between them is the shop paying itself
             * with money it spent.
             *
             * On the road is the line, the same one the run sheet draws.
             * Before it the shopping is still to be done and a journey can
             * be shared; after it the trip has happened and the next one
             * stands on its own.
             *
             * Settled is the firmer version of the same thing: the bags
             * are out, the counters are paid and the profit is a number
             * somebody has read. Three thousand typed on tonight's run
             * took a thousand off this afternoon's, hours after it was
             * closed, and the only sign was tonight's box redisplaying
             * its own two thirds as though the save had failed.
             */
            .filter(
              (one) =>
                one.id === id || (!one.settled_at && stillShopping(one.stage))
            )
            .map((one) => one.id);
        })()
      : [id];

  const spread = sharing.length > 1 ? sharing : [id];

  // How many bags each is carrying, which is what the fare is shared by.
  const bags = new Map<string, number>();
  if (spread.length > 1) {
    const { data: orders } = await db()
      .from("orders")
      .select("batch_id, status")
      .in("batch_id", spread)
      .not("status", "in", NOT_ORDERS_SQL);
    for (const order of (orders ?? []) as { batch_id: string; status: string }[]) {
      if (!isPaid(order.status)) continue;
      bags.set(order.batch_id, (bags.get(order.batch_id) ?? 0) + 1);
    }
  }

  const shares =
    spread.length > 1
      ? splitDayCosts(
          {
            fuel: money("fuel_cost"),
            transport: money("transport_cost"),
            driver: money("driver_cost"),
            other: money("other_cost"),
          },
          spread.map((one) => ({ id: one, bags: bags.get(one) ?? 0 }))
        )
      : [
          {
            id,
            fuel: money("fuel_cost"),
            transport: money("transport_cost"),
            driver: money("driver_cost"),
            other: money("other_cost"),
          },
        ];

  for (const share of shares) {
    const costs = {
      // Absent means leave it alone, the same way the food figure above
      // works. The form no longer asks for fuel or a driver: the fare is
      // the only one ever answered, and a nought written for a box nobody
      // saw would wipe the old runs that have one.
      ...(form.has("fuel_cost") ? { fuel_cost: share.fuel } : {}),
      ...(form.has("driver_cost") ? { driver_cost: share.driver } : {}),
      other_cost: share.other,
      // What was spent on the food is this batch's own, so it is written
      // only where it was typed.
      ...(share.id === id ? whole : {}),
      cost_note: note,
    };

    // Transport is the newest of these. Naming a column the database has
    // not been given yet fails the whole update, which would lose the
    // fuel and the driver along with it, so it is tried and then dropped.
    const { error } = await db()
      .from("batches")
      .update({ ...costs, transport_cost: share.transport })
      .eq("id", share.id);
    if (error) await db().from("batches").update(costs).eq("id", share.id);
  }

  revalidatePath("/admin", "layout");
}

/**
 * When a run lands and when it closes, changed after the run exists. A run
 * that slips by an hour has to be able to say so without being recreated.
 */
export async function updateRun(form: FormData): Promise<void> {
  await assertAdmin();
  const id = String(form.get("batch_id"));

  const { data: batch } = await db()
    .from("batches")
    .select("run_date, slot")
    .eq("id", id)
    .maybeSingle();
  if (!batch) return;

  const orders = await orderCount(id);
  // The day and the slot decide which orders belong where, so they only move
  // while the run is still empty. The window and the cut-off change any time.
  const runDate =
    orders === 0 && String(form.get("run_date") ?? "").trim()
      ? String(form.get("run_date")).trim()
      : (batch.run_date as string);
  const slot =
    orders === 0 && String(form.get("slot") ?? "")
      ? String(form.get("slot"))
      : (batch.slot as string);

  const patch: Record<string, string> = { run_date: runDate, slot };

  // Two times rather than a sentence, so this run's hours can be compared
  // with a same day window instead of being read out of prose. Both empty
  // leaves the window exactly as it was.
  const said = sayWindow(
    String(form.get("window_from") ?? ""),
    String(form.get("window_to") ?? "")
  );
  if (said !== "") patch.delivery_window_text = said;

  const time = String(form.get("cut_off_time") ?? "").trim();
  if (/^\d{2}:\d{2}$/.test(time)) {
    const [hour, minute] = time.split(":").map(Number);
    patch.cut_off_at = lagosInstant(runDate, hour, minute);
  }

  // Where this car goes beyond Sangotedo, which it always passes. A run that
  // was never going to Lekki cannot pick up a Lekki order because somebody
  // put one in a basket, so this is what the checkout checks against.
  if (form.get("areas_set") !== null) {
    patch.areas = areaText(form.getAll("area").map(String));
  }

  // The counters this one fetches from. Nothing ticked is every counter,
  // which is what a run is unless somebody says otherwise: a night that is
  // a Domino's run and nothing else is the exception, not the rule.
  if (form.get("places_set") !== null) {
    patch.only_places = placesText(form.getAll("place").map(String));
  }

  await db().from("batches").update(patch).eq("id", id);

  revalidatePath("/admin", "layout");
  updateTag("menu");
  revalidatePath("/", "layout");
}

/** One line of the weekly schedule: a day, a slot, a cut-off and a window. */
export async function saveScheduleRun(form: FormData): Promise<void> {
  await assertAdmin();
  const weekday = Number(form.get("weekday"));
  const slot = String(form.get("slot") ?? "afternoon");
  const cutOff = String(form.get("cut_off") ?? "").trim();
  if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6) return;
  if (!/^\d{2}:\d{2}$/.test(cutOff)) return;

  // When it lands, picked on a clock rather than typed as a sentence, and
  // worded exactly as a run's own window is worded. Both left empty keeps the
  // wording that is already stored: a row written before the clocks existed
  // has wording and no times, and saving a cut-off must not wipe it.
  const from = String(form.get("window_from") ?? "").trim();
  const to = String(form.get("window_to") ?? "").trim();
  const said = sayWindow(from, to);

  const { data: before } = await db()
    .from("run_schedule")
    .select("window_text")
    .eq("weekday", weekday)
    .eq("slot", slot)
    .maybeSingle();

  const windowText = said || String(before?.window_text ?? "").trim();

  // Where these runs go beyond Sangotedo, which they always pass. Sent only
  // by a form that shows the boxes, so adding a day from somewhere that does
  // not ask cannot silently take Lekki off a Saturday.
  const setsAreas = form.get("areas_set") !== null;
  const areas = setsAreas ? areaText(form.getAll("area").map(String)) : null;

  const { error } = await db()
    .from("run_schedule")
    .upsert(
      {
        weekday,
        slot,
        cut_off: cutOff,
        window_from: from || null,
        window_to: to || null,
        window_text: windowText,
        ...(areas === null ? {} : { areas }),
        // Saving a time must not quietly bring a paused day back.
        active: form.get("active") !== "false",
      },
      { onConflict: "weekday,slot" }
    );
  if (error) throw new Error(`Could not save that day: ${error.message}`);

  // The runs already opened for that day follow the new time. Only ones still
  // to come, and only while nothing has been ordered on them: a run with
  // orders keeps the cut-off and the delivery time its customers were told.
  const { data: rows } = await db()
    .from("batches")
    .select("id, run_date")
    .eq("slot", slot)
    // A same day car borrows a run's date and slot, and is somebody's own
    // trip asked for by hand. Editing the week must not rewrite the time
    // they were told their car is coming.
    .eq("kind", "run")
    .gte("run_date", lagosToday());

  // Midday UTC, so the day cannot slip either side of midnight.
  const sameDay = ((rows ?? []) as { id: string; run_date: string }[]).filter(
    (row) => new Date(`${row.run_date}T12:00:00Z`).getUTCDay() === weekday
  );

  if (sameDay.length > 0) {
    const ids = sameDay.map((row) => row.id);
    // Cancelled and refunded orders are not a reason to freeze a run's time.
    const { data: taken } = await db()
      .from("orders")
      .select("batch_id")
      .in("batch_id", ids)
      .not("status", "in", NOT_ORDERS_SQL);
    const busy = new Set((taken ?? []).map((row) => row.batch_id as string));
    const [hour, minute] = cutOff.split(":").map(Number);

    for (const row of sameDay) {
      if (busy.has(row.id)) continue;
      await db()
        .from("batches")
        .update({
          cut_off_at: lagosInstant(row.run_date, hour, minute),
          ...(windowText ? { delivery_window_text: windowText } : {}),
          ...(areas === null ? {} : { areas }),
        })
        .eq("id", row.id);
    }
  }

  revalidatePath("/admin", "layout");
}

/**
 * Removes a day from the schedule. Runs already opened for it are left alone:
 * they are deleted one at a time, and only while nothing has been ordered.
 */
export async function deleteScheduleRun(form: FormData): Promise<void> {
  await assertAdmin();

  const weekday = Number(form.get("weekday"));
  const slot = String(form.get("slot") ?? "");
  if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6 || !slot) {
    throw new Error("Could not tell which day that was.");
  }

  // Removed by the day and the slot it is, rather than by a row id carried
  // through the browser. The pair is what makes a schedule row unique, it is
  // on the form either way, and a row id that arrived empty or malformed took
  // the whole page down with "invalid input syntax for type uuid" instead of
  // removing anything.
  const { error } = await db()
    .from("run_schedule")
    .delete()
    .eq("weekday", weekday)
    .eq("slot", slot);
  // Saying nothing is how a Remove button that removes nothing goes unnoticed.
  if (error) throw new Error(`Could not remove that day: ${error.message}`);

  // The runs it already opened go with it, or Friday is off the schedule and
  // still on the shop, which is what "I deleted it and it is still there"
  // turned out to mean. Only ones still to come, and only while nothing has
  // been ordered on them: a run somebody has paid into is never swept away by
  // an edit to the week.
  const { data: rows } = await db()
    .from("batches")
    .select("id, run_date")
    .eq("slot", slot)
    // A same day car borrows a run's date and slot. It is somebody's own
    // trip, asked for by hand, and has nothing to do with the week.
    .eq("kind", "run")
    .gte("run_date", lagosToday());

  // Midday UTC, so the day cannot slip either side of midnight.
  const sameDay = ((rows ?? []) as { id: string; run_date: string }[]).filter(
    (row) => new Date(`${row.run_date}T12:00:00Z`).getUTCDay() === weekday
  );

  if (sameDay.length > 0) {
    const ids = sameDay.map((row) => row.id);
    // Cancelled and refunded orders are not a reason to keep a run standing.
    const { data: taken } = await db()
      .from("orders")
      .select("batch_id")
      .in("batch_id", ids)
      .not("status", "in", NOT_ORDERS_SQL);
    const busy = new Set((taken ?? []).map((row) => row.batch_id as string));
    const empty = ids.filter((id) => !busy.has(id));
    const failed = await removeBatches(empty);
    if (failed) throw new Error(`The day went, but its runs did not: ${failed}`);
  }

  revalidatePath("/admin", "layout");
}

export async function toggleScheduleRun(form: FormData): Promise<void> {
  await assertAdmin();
  const { error } = await db()
    .from("run_schedule")
    .update({ active: form.get("next_active") === "true" })
    .eq("id", String(form.get("schedule_id")));
  if (error) throw new Error(`Could not change that day: ${error.message}`);
  revalidatePath("/admin", "layout");
}

/**
 * Opens every run the schedule calls for, up to the horizon. It happens on its
 * own whenever admin is opened; this is the button for when a schedule has
 * just changed and the runs should appear now.
 */
export async function generateRuns(form: FormData): Promise<void> {
  await assertAdmin();

  // A month at a time, because that is how somebody plans a term: "October is
  // open" is a thing you can hold in your head, "the next 21 days" is not.
  const month = String(form.get("month") ?? "").trim();
  if (/^\d{4}-\d{2}$/.test(month)) {
    const [year, index] = month.split("-").map(Number);
    const last = new Date(Date.UTC(year, index, 0)).getUTCDate();
    const from = `${month}-01`;
    const to = `${month}-${String(last).padStart(2, "0")}`;
    // Opening a month deliberately is how a day that was taken off comes
    // back. The automatic opener leaves those exceptions alone; pressing this
    // button says the week is what you want, all of it.
    await db().from("run_skips").delete().gte("run_date", from).lte("run_date", to);
    await openRunsBetween(from, to);
  } else {
    await ensureUpcomingBatches();
  }

  revalidatePath("/admin", "layout");
  updateTag("menu");
  revalidatePath("/", "layout");
}

/** Orders on a run that still count. A refunded one is not a reason to keep it. */
async function orderCount(batchId: string): Promise<number> {
  const { count } = await db()
    .from("orders")
    .select("id", { count: "exact", head: true })
    .eq("batch_id", batchId)
    .not("status", "in", NOT_ORDERS_SQL);
  return count ?? 0;
}

/**
 * Lets go of everything that points at these runs, then deletes them.
 *
 * Nothing can be deleted while something holds it, and the delete fails
 * outright rather than skipping what it cannot take, which is how deleting an
 * empty run and removing a day both ended on an error page.
 *
 * What can let go of a run does: a checkout link outlives the run it was
 * first pointed at, an occasion keeps its date and loses its car, and a payout
 * is money and is never deleted to tidy a run away. What cannot let go is only
 * ever a note about that one run, so it goes with it.
 *
 * Only ever called for runs with nothing live ordered into them.
 */
async function removeBatches(ids: string[]): Promise<string | null> {
  if (ids.length === 0) return null;

  await db().from("carts").delete().in("batch_id", ids);

  // Runs are only ever deleted when nothing live is on them, so this should
  // find nothing. It is written down when it does not, because "should" is
  // how an order leaves without anybody knowing: the callers check, and a
  // check somewhere else is not a guarantee here.
  const { data: doomed } = await db()
    .from("orders")
    .select("*")
    .in("batch_id", ids);
  await db().from("orders").delete().in("batch_id", ids);
  for (const order of (doomed ?? []) as Record<string, unknown>[]) {
    await recordDeletion({
      kind: "order",
      label: `${orderRef(order as { order_no: number | null; id: string })} · ${String(order.customer_name ?? "")} · ${naira(Number(order.total ?? 0))}`,
      who: "admin",
      detail: "Went with the run it was on",
      body: order,
    });
  }
  for (const id of ids) await clearDeadGroups(id);

  await db().from("checkout_links").update({ batch_id: null }).in("batch_id", ids);
  await db().from("occasions").update({ batch_id: null }).in("batch_id", ids);
  await db().from("promoter_payouts").update({ batch_id: null }).in("batch_id", ids);
  await db().from("coupon_runs").delete().in("batch_id", ids);
  await db().from("counter_spend").delete().in("batch_id", ids);

  const { data: runs } = await db().from("batches").select("*").in("id", ids);
  const { error } = await db().from("batches").delete().in("id", ids);
  if (!error) {
    for (const run of (runs ?? []) as Record<string, unknown>[]) {
      await recordDeletion({
        kind: "run",
        label: `${String(run.run_date ?? "")} · ${String(run.slot ?? "")}`,
        who: "admin",
        detail: "Admin, runs page",
        body: run,
      });
    }
  }
  return error ? error.message : null;
}

/**
 * Removes a run entirely. Only ever an empty one: a run with orders on it is
 * somebody's dinner and a row in the books, so that is cancelled instead.
 */
export async function deleteRun(form: FormData): Promise<void> {
  await assertAdmin();
  const id = String(form.get("batch_id"));
  if ((await orderCount(id)) > 0) return;

  const { data: batch } = await db()
    .from("batches")
    .select("run_date, slot, kind")
    .eq("id", id)
    .maybeSingle();


  // A run the schedule still calls for used to come straight back: opening
  // admin makes every run the week is supposed to have, and a deleted row is
  // just a missing one. It was marked cancelled instead, which stopped it
  // returning but left it on the page reading "cancelled" when what was
  // wanted was gone.
  //
  // Nothing has been ordered into it, so it goes. The date and slot are
  // written down as a day taken off, which is what stops the opener making it
  // again. Opening that month from the schedule clears those and brings it
  // back.
  if (batch && batch.kind !== "same_day") {
    await db()
      .from("run_skips")
      .upsert(
        { run_date: batch.run_date, slot: batch.slot },
        { onConflict: "run_date,slot" }
      );
  }

  // Silence here is what made this a fight nobody could win: the page came
  // back looking exactly as it did, with the run still on it and nothing
  // anywhere saying why.
  const failed = await removeBatches([id]);
  if (failed) throw new Error(`Could not delete that run: ${failed}`);

  revalidatePath("/admin", "layout");
  revalidatePath("/");
  redirect("/admin/runs");
}

/*
 * A stretch of days with no runs on it: a break, exams, a week away.
 *
 * Taking a day off one run at a time nearly worked and quietly did not. A
 * skip is one date and one slot, so a week away is ten of them deleted by
 * hand, nothing anywhere says why, and the day a night run joins the week
 * the opener fills every one of those holes back in. A closure is the range
 * said once: it covers every slot in it, the opener passes over it, opening
 * a month leaves it alone, and the shop has a name to show for it.
 *
 * Saving one also clears what is already open inside it, because a closure
 * that only stops future runs leaves the three days of this week's runs
 * sitting there taking orders. Only the empty ones: a run with somebody's
 * dinner on it is not tidying, and it is left exactly where it is with a
 * line on the page saying so.
 */
export async function saveClosure(form: FormData): Promise<void> {
  await assertAdmin();

  const id = String(form.get("closure_id") ?? "").trim();
  const name = String(form.get("name") ?? "").trim().slice(0, 80);
  const note = String(form.get("note") ?? "").trim().slice(0, 300);
  let from = String(form.get("starts_on") ?? "").trim();
  let to = String(form.get("ends_on") ?? "").trim();

  const day = /^\d{4}-\d{2}-\d{2}$/;
  if (!day.test(from)) throw new Error("A closure needs a first day.");
  // One day off is a closure too, and leaving the second box empty is how
  // anybody would say so.
  if (!day.test(to)) to = from;
  // Typed the wrong way round rather than meant: the dates are what they are
  // whichever box they went in, and refusing it teaches nothing.
  if (to < from) [from, to] = [to, from];

  const row = { name, note, starts_on: from, ends_on: to };
  const { error } = id === ""
    ? await db().from("run_closures").insert(row)
    : await db().from("run_closures").update(row).eq("id", id);
  if (error) throw new Error(`Could not save that closure: ${error.message}`);

  await clearRunsBetween(from, to);

  revalidatePath("/admin", "layout");
  revalidatePath("/", "layout");
  updateTag("menu");
}

/**
 * The empty runs inside a closure, removed.
 *
 * Runs with orders on them are left alone and never counted as a problem
 * here: the page the closure was saved from says how many there are, and
 * what to do about somebody's dinner is a decision rather than housekeeping.
 *
 * Same day cars and parcels are somebody's one trip at a time they chose,
 * not a run the week called for, so a closure has nothing to say about them.
 */
async function clearRunsBetween(from: string, to: string): Promise<void> {
  const ask = (byKind: boolean) => {
    const query = db()
      .from("batches")
      .select("id")
      .gte("run_date", from)
      .lte("run_date", to);
    return byKind ? query.eq("kind", "run") : query;
  };
  let found = await ask(true);
  if (found.error) found = await ask(false);

  const ids = (found.data ?? []).map((one) => one.id as string);
  const empty: string[] = [];
  for (const id of ids) {
    if ((await orderCount(id)) === 0) empty.push(id);
  }
  if (empty.length === 0) return;

  // Failure is not worth throwing over: the closure itself is saved, it
  // already stops anything new opening, and the runs it could not take are
  // on the page to be deleted by hand.
  await removeBatches(empty);
}

/**
 * A closure called off.
 *
 * Deleting it is all there is to do: the opener makes every run the week
 * calls for inside three weeks, so the days come back on their own. Further
 * out than that, the month is opened from the schedule the same way it
 * always is.
 */
export async function deleteClosure(form: FormData): Promise<void> {
  await assertAdmin();
  const id = String(form.get("closure_id") ?? "").trim();
  if (id === "") return;

  const { error } = await db().from("run_closures").delete().eq("id", id);
  if (error) throw new Error(`Could not remove that closure: ${error.message}`);

  // The near days straight away, so the page that comes back has them on it
  // rather than looking as though nothing happened.
  await ensureUpcomingBatches();

  revalidatePath("/admin", "layout");
  revalidatePath("/", "layout");
  updateTag("menu");
}

/** A real capacity cap. Only set this when the car genuinely fills up. */
/**
 * Close the books on a run.
 *
 * Checked again here rather than trusted from the page: the page can be old,
 * and a run settled with money still outstanding is a run nobody will think
 * to look at again.
 */
export async function settleRun(form: FormData): Promise<void> {
  await assertAdmin();
  const id = String(form.get("batch_id"));

  const sheet = await batchSheet(id);
  if (!sheet) return;

  const open = stillOpen(sheet);
  if (open.length > 0) {
    throw new Error(`That run is not finished: ${open.join(" ")}`);
  }

  // A run where nothing was typed at the counter is either a run that cost
  // exactly the menu price or one nobody checked, and the difference is
  // money. Somebody has to say which.
  if (
    sheet.summary.reconciled.lines === 0 &&
    sheet.summary.reconciled.of > 0 &&
    form.get("counter_checked") !== "on"
  ) {
    throw new Error(
      "Nothing was typed at the counter on that run. Say the prices were the menu prices first."
    );
  }

  await db()
    .from("batches")
    .update({ settled_at: new Date().toISOString() })
    .eq("id", id);

  revalidatePath("/admin", "layout");
}

/** Something was wrong after all, so it goes back to being work. */
export async function reopenRun(form: FormData): Promise<void> {
  await assertAdmin();
  await db()
    .from("batches")
    .update({ settled_at: null })
    .eq("id", String(form.get("batch_id")));

  revalidatePath("/admin", "layout");
}

export async function setBatchCapacity(form: FormData): Promise<void> {
  await assertAdmin();
  const raw = String(form.get("capacity") ?? "").trim();
  const capacity = raw === "" ? null : Number(raw);

  await db()
    .from("batches")
    .update({ capacity: Number.isFinite(capacity as number) ? capacity : null })
    .eq("id", String(form.get("batch_id")));
  revalidatePath("/admin", "layout");
}

/**
 * How much of the car one item takes, read off a form.
 *
 * Typed as a percentage because that is how it is stored, and because "25"
 * next to a bottle of Coke says more than "0.25" does. Anything unreadable
 * leaves it a whole container rather than guessing.
 */
function containerFrom(raw: FormDataEntryValue | null): number {
  const pct = Math.round(Number(String(raw ?? "").trim()));
  return Number.isFinite(pct) && pct >= 0 && pct <= 10_000 ? pct : 100;
}

export async function updateMenuItem(form: FormData): Promise<void> {
  await assertAdmin();
  const price = Number(form.get("price_food"));
  if (!Number.isFinite(price) || price < 0) return;

  /*
   * The cost, and whether anybody has checked it.
   *
   * Typing one is the act of checking it: four thousand items were given a
   * cost by working back from the menu, which is arithmetic rather than
   * knowledge, and the only way to tell those apart is whether a person
   * has since put a figure in. So saving a cost that differs from what was
   * there, or confirming the one that was, marks it.
   *
   * Emptying the box takes the cost off and the tick with it, which is the
   * honest answer for an item nobody knows the cost of.
   */
  const costTyped = String(form.get("price_cost") ?? "").trim();
  const costValue = Math.round(Number(costTyped));
  const cost =
    costTyped === "" || !Number.isFinite(costValue) || costValue < 0 ? null : costValue;

  /*
   * The counter's own sale, with an end on it.
   *
   * The ordinary price above is never touched by this: a sale is a second
   * price that stops. No end date, no sale, which is what stops a Black
   * Friday price still being charged on a Tuesday in December because
   * nobody remembered to put it back.
   *
   * The end is typed as a day and runs to the close of it, because a
   * counter's sale ends on a date rather than at a minute.
   */
  const dealTyped = Math.round(Number(form.get("deal_price") ?? 0)) || 0;
  const dealEnds = String(form.get("deal_until") ?? "").trim();
  const dealCost = Math.round(Number(form.get("deal_cost") ?? 0)) || 0;
  const dealOn = dealTyped > 0 && dealEnds !== "";
  const pairLabel = String(form.get("deal_pair") ?? "").trim();
  const pairOn = pairLabel !== "" && dealEnds !== "";

  const fields = {
    price_food: Math.round(price),
    price_cost: cost,
    deal_price: dealOn ? dealTyped : null,
    deal_cost: dealOn && dealCost > 0 ? dealCost : null,
    /*
     * Buy one get one free, which is a rule rather than a price.
     *
     * Dishes that pair with each other share a label, and the size the
     * counter put the deal on is named beside it. Same end date as a price
     * cut, and for the same reason: without one there is no deal at all.
     */
    deal_kind: pairOn ? "pair" : null,
    deal_pair: pairOn ? pairLabel : null,
    deal_choice: pairOn ? String(form.get("deal_choice") ?? "").trim() : null,
    deal_until: dealOn || pairOn ? `${dealEnds}T23:59:59+01:00` : null,
    cost_confirmed: cost !== null && form.get("cost_confirmed") === "on",
    // Priced at nothing means off, whatever the tick says. The menu prints a
    // zero rather than hiding it, so an item on sale at ₦0 is free food on
    // the website. The database refuses this outright; coercing it here means
    // a save that would have been refused saves, with the item switched off,
    // rather than throwing an error at somebody mid-edit.
    available: form.get("available") === "on" && Math.round(price) > 0,
    /* A kitchen that keeps its menu in capitals is not a kitchen that
       decided its dishes should shout on our cards. Only a name kept all
       in one case is touched, so anything typed deliberately survives. */
    name: tidyName(String(form.get("name") ?? "")) || undefined,
    description: String(form.get("description") ?? "").trim(),
    // A new photo wins; otherwise whatever link is in the box stays.
    image_url:
      (await uploadImage(fileFrom(form, "photo"), "items")) ??
      String(form.get("image_url") ?? "").trim(),
    category_id: String(form.get("category_id") ?? "") || null,
    container_pct: containerFrom(form.get("container_pct")),
    // The weekdays it can be delivered on, ticked on the item. None ticked
    // is any day, which is nearly everything.
    only_days: form
      .getAll("only_days")
      .map((one) => String(one))
      .filter((one) => /^[0-6]$/.test(one))
      .join(","),
    // Priced by the cool box rather than by the room it takes, for
    // something small that people buy a lot of. Empty is the ordinary
    // ladder, which is nearly everything.
    step_fee: String(form.get("step_fee") ?? "").trim(),
    // Where to go and get it, for us, never for the customer.
    source: String(form.get("source") ?? "").trim(),
    // Has to travel on ice. Ticked item by item rather than guessed from
    // a counter: Domino's sells one dessert among forty pizzas, and the
    // small ice creams in the shop ride along in a cool box instead.
    needs_ice: form.get("needs_ice") === "on",
  };

  // Naming a column the database has not got refuses the whole statement, so
  // a shop that has not run the migration yet saves everything but that one.
  const id = String(form.get("item_id"));
  let { error } = await db().from("menu_items").update(fields).eq("id", id);
  if (error) {
    const { needs_ice: _noIce, ...withoutIceFlag } = fields;
    ({ error } = await db().from("menu_items").update(withoutIceFlag).eq("id", id));
  }
  if (error) {
    const { needs_ice: _alsoNoIce, step_fee: _noSteps, ...withoutSteps } = fields;
    ({ error } = await db().from("menu_items").update(withoutSteps).eq("id", id));
  }
  if (error) {
    const {
      needs_ice: _neverIce,
      step_fee: _alsoNoSteps,
      source: _noSource,
      ...withoutSource
    } = fields;
    ({ error } = await db().from("menu_items").update(withoutSource).eq("id", id));
    if (error) {
      const { container_pct: _dropped, ...rest } = withoutSource;
      await db().from("menu_items").update(rest).eq("id", id);
    }
  }
  /*
   * Which item the bag of ice block itself is.
   *
   * Kept as one setting rather than a column, because there is one of
   * them in the whole shop and the question is "which item is it", not
   * "is this one of many". Ticked and untitled from the item's own
   * editor, where somebody is already looking at the thing.
   */
  if (form.get("is_ice__asked") !== null) {
    const had = (await safeSettings()).ice_item_id ?? "";
    const wanted = form.get("is_ice") === "on" ? id : "";
    // Only ever this item's own tick: unticking here must not clear a
    // pointer that was never about this item.
    if (wanted !== "" || had === id) {
      await db()
        .from("settings")
        .update({ ice_item_id: wanted, updated_at: new Date().toISOString() })
        .eq("id", true);
    }
  }

  revalidatePath("/admin", "layout");
  updateTag("menu");
  revalidatePath("/", "layout");
}

export async function addMenuItem(form: FormData): Promise<void> {
  await assertAdmin();
  const name = tidyName(String(form.get("name") ?? ""));
  const price = Number(form.get("price_food"));
  if (!name || !Number.isFinite(price) || price < 0) return;

  const restaurantId = String(form.get("restaurant_id"));
  await db().from("menu_items").insert({
    restaurant_id: restaurantId,
    category_id: String(form.get("category_id") ?? "") || null,
    name,
    slug: (await freeItemSlug(restaurantId, name)) || null,
    price_food: Math.round(price),
    description: String(form.get("description") ?? "").trim(),
    image_url:
      (await uploadImage(fileFrom(form, "photo"), "items")) ??
      String(form.get("image_url") ?? "").trim(),
    sort_order: 100,
  });
  revalidatePath("/admin", "layout");
  updateTag("menu");
  revalidatePath("/", "layout");
}

/**
 * One item with its choices, saved in a single go: an item on its own was
 * never the whole product. `groups` is JSON from the builder form, so sizes,
 * crusts and extras land with the item rather than in a second visit.
 */
export async function createFullItem(form: FormData): Promise<void> {
  await assertAdmin();
  const name = tidyName(String(form.get("name") ?? ""));
  const price = Number(form.get("price_food"));
  const restaurantId = String(form.get("restaurant_id"));
  if (!name || !Number.isFinite(price) || price < 0) return;

  const { data: item } = await db()
    .from("menu_items")
    .insert({
      restaurant_id: restaurantId,
      category_id: String(form.get("category_id") ?? "") || null,
      name,
      slug: (await freeItemSlug(restaurantId, name)) || null,
      price_food: Math.round(price),
      description: String(form.get("description") ?? "").trim(),
      image_url:
        (await uploadImage(fileFrom(form, "photo"), "items")) ??
        String(form.get("image_url") ?? "").trim(),
      sort_order: 100,
    })
    .select("id")
    .single();
  if (!item) return;

  await saveGroups(item.id as string, String(form.get("groups") ?? "[]"));

  // The shop's own menu is cached under this tag, and every other write
  // here clears it. This one did not, so a brand new item was in admin the
  // moment it was saved and invisible to customers until the cache happened
  // to age out: added it, looked at the shop, and it was not there.
  updateTag("menu");
  revalidatePath("/admin", "layout");
  revalidatePath("/");
  redirect(`/admin/menu/${restaurantId}`);
}

type GroupDraft = {
  name: string;
  required: boolean;
  maxSelect: number;
  options: { name: string; priceDelta: number }[];
};

/** Writes a builder's option groups onto an item, in the order they were typed. */
async function saveGroups(itemId: string, json: string): Promise<void> {
  let groups: GroupDraft[] = [];
  try {
    groups = JSON.parse(json) as GroupDraft[];
  } catch {
    return; // A malformed draft is not worth failing the item over.
  }

  for (const [index, group] of groups.entries()) {
    const groupName = String(group.name ?? "").trim();
    if (!groupName) continue;

    const { data: saved } = await db()
      .from("item_option_groups")
      .insert({
        menu_item_id: itemId,
        name: groupName,
        required: Boolean(group.required),
        max_select: Math.max(1, Number(group.maxSelect) || 1),
        sort_order: index * 10,
      })
      .select("id")
      .single();
    if (!saved) continue;

    const options = (group.options ?? [])
      .map((option, position) => ({
        group_id: saved.id as string,
        name: String(option.name ?? "").trim(),
        price_delta: Math.round(Number(option.priceDelta) || 0),
        sort_order: position * 10,
      }))
      .filter((option) => option.name.length > 0);

    if (options.length > 0) await db().from("item_options").insert(options);
  }
}

/** Adds choices to an item that already exists, from the same builder. */
export async function addGroupsToItem(form: FormData): Promise<void> {
  await assertAdmin();
  await saveGroups(String(form.get("item_id")), String(form.get("groups") ?? "[]"));
  revalidatePath("/admin", "layout");
  updateTag("menu");
  revalidatePath("/", "layout");
}

/** The delivery blocks a customer can pick from. */
export async function addHostel(form: FormData): Promise<void> {
  await assertAdmin();
  const name = String(form.get("name") ?? "").trim();
  if (!name) return;

  await db()
    .from("hostels")
    .upsert(
      {
        name,
        note: String(form.get("note") ?? "").trim(),
        sort_order: Math.round(Number(form.get("sort_order") ?? 100)) || 100,
        active: true,
      },
      { onConflict: "name" }
    );

  revalidatePath("/admin", "layout");
  revalidatePath("/checkout");
}

export async function toggleHostel(form: FormData): Promise<void> {
  await assertAdmin();
  await db()
    .from("hostels")
    .update({ active: form.get("next_active") === "true" })
    .eq("id", String(form.get("hostel_id")));

  revalidatePath("/admin", "layout");
  revalidatePath("/checkout");
}

export async function deleteHostel(form: FormData): Promise<void> {
  await assertAdmin();
  // Orders keep the block they were placed with, as plain text, so removing a
  // hostel from the list never rewrites where an old order went.
  await db().from("hostels").delete().eq("id", String(form.get("hostel_id")));

  revalidatePath("/admin", "layout");
  revalidatePath("/checkout");
}

/** A note on one order, for the admin's own eyes. */
export async function saveOrderNote(form: FormData): Promise<void> {
  await assertAdmin();
  await db()
    .from("orders")
    .update({ admin_note: String(form.get("admin_note") ?? "").trim() })
    .eq("id", String(form.get("order_id")));

  revalidatePath("/admin", "layout");
  }

/**
 * A customer made by hand, with no order behind them.
 *
 * A PIN normally arrives with somebody's first order, which is fine until you
 * need a working number and PIN for something that must not put food in a car:
 * an app reviewer who has to sign in and try the delete, or somebody who
 * orders by WhatsApp and wants to see their history on the site.
 *
 * It only ever creates. An existing customer is left exactly as they are,
 * because overwriting a real person's PIN from a form that looks like this is
 * how somebody loses access to their own orders.
 */
export async function addCustomer(form: FormData): Promise<void> {
  await assertAdmin();

  const phone = normalisePhone(String(form.get("phone") ?? ""));
  const name = String(form.get("name") ?? "").trim();
  if (!phone || name === "") return;

  const pin = String(form.get("pin") ?? "").trim();

  await db()
    .from("customers")
    .insert({
      phone,
      name,
      hostel: String(form.get("hostel") ?? "").trim(),
      // Four digits of their choosing, or one made the same way a first
      // order makes them.
      pin: /^\d{4}$/.test(pin) ? pin : newPin(),
    });

  revalidatePath("/admin/customers");
}

/** A note on a person, carried across every order they place. */
/**
 * A customer with nothing behind them, removed.
 *
 * Testing a checkout makes a customer, and a shop that has been tested a few
 * times has a list mostly of itself. Anybody who has ever ordered stays: the
 * orders point at the phone number, and a name and a PIN that vanish from
 * under a real order help nobody.
 */
export async function deleteCustomer(form: FormData): Promise<void> {
  await assertAdmin();
  const phone = String(form.get("phone"));
  if (!phone) return;

  /*
   * Said, not thrown.
   *
   * These are refusals rather than faults: there is a good reason the
   * customer stays and somebody should read it. A server action that
   * throws renders the error boundary instead, and the message is hidden
   * in production, so "they have orders, so they stay" reached whoever
   * pressed it as a crash page with a reference number on it.
   */
  const no = (why: string) =>
    redirect(`/admin/customers/${encodeURIComponent(phone)}?problem=${encodeURIComponent(why)}`);

  // Cancelled ones are not a reason to keep anybody: nothing was bought
  // and nothing was paid, and it is the state a test order is left in.
  // Refunded is, because money moved and came back.
  const { count } = await db()
    .from("orders")
    .select("id", { count: "exact", head: true })
    .eq("customer_phone", phone)
    .neq("status", "cancelled");
  if ((count ?? 0) > 0) {
    no("That number has real orders behind it, so it stays.");
  }


  // A room that has been drawn is a ring, and a person in it is two gifts.
  // Deleting the customer behind one is not a tidy-up, it is a hole.
  const { data: inRooms } = await db()
    .from("santa_members")
    .select("id, room_id, santa_rooms!inner(status)")
    .eq("phone", phone)
    .is("left_at", null);

  const drawn = ((inRooms ?? []) as Record<string, any>[]).filter(
    (one) => one.santa_rooms?.status !== "open"
  );
  if (drawn.length > 0) {
    no("They are in a Secret Santa room that has been drawn, so they stay.");
  }

  // Out of the open ones, though: a room counting somebody who no longer
  // exists is a room that never reaches its number.
  for (const one of (inRooms ?? []) as Record<string, any>[]) {
    await db().from("santa_wishes").delete().eq("member_id", one.id);
    await db().from("santa_members").delete().eq("id", one.id);
  }

  // Their abandoned carts go too: a cart with nobody behind it is a row
  // nobody will ever chase.
  await db().from("carts").delete().eq("phone", phone);
  const { error } = await db().from("customers").delete().eq("phone", phone);
  if (error) no(`Could not delete that customer: ${error.message}`);

  revalidatePath("/admin", "layout");
  // Back to the book, because the page this was pressed on was very likely
  // theirs and that page no longer has anybody on it. Staying put left the
  // shop's own 404 sitting inside admin, offering to take somebody back to
  // the menu.
  redirect("/admin/customers");
}

export async function saveCustomerNote(form: FormData): Promise<void> {
  await assertAdmin();
  await db()
    .from("customers")
    .update({ admin_note: String(form.get("admin_note") ?? "").trim() })
    .eq("phone", String(form.get("phone")));

  revalidatePath("/admin/customers");
}

/**
 * Whether somebody has left a Google review.
 *
 * Ticked by hand, because Google never says who wrote what. The only point
 * of keeping it is so the next time somebody works down the customer list
 * asking for reviews, the people who have already given one are not asked
 * again.
 */
export async function setCustomerReviewed(form: FormData): Promise<void> {
  await assertAdmin();
  const on = form.get("reviewed") === "true";
  await db()
    .from("customers")
    .update({ reviewed_at: on ? new Date().toISOString() : null })
    .eq("phone", String(form.get("phone")));

  // The whole of admin, because the tick is on the order card now as well
  // as in the book: ticking it there and finding the order still offering
  // to ask would be the page disagreeing with itself.
  revalidatePath("/admin", "layout");
}

/**
 * Several people ticked off as having left a review at once.
 *
 * The same thing the single tick does, for the moment somebody sits down
 * with the reviews that came in this week and works down the list. Doing
 * that one person at a time is the page reloading nine times.
 *
 * It goes both ways, because the box beside it says which way it is about
 * to go. It began as on only, and a tick that cannot come off is a tick
 * that does nothing at all when the people picked are already ticked, which
 * is a control you press twice and then report as broken.
 */
export async function markManyReviewed(form: FormData): Promise<void> {
  await assertAdmin();

  const phones = form.getAll("phone").map(String).filter(Boolean);
  if (phones.length === 0) return;
  const on = form.get("reviewed") !== "false";

  if (!on) {
    await db().from("customers").update({ reviewed_at: null }).in("phone", phones);
    revalidatePath("/admin", "layout");
    return;
  }

  await db()
    .from("customers")
    .update({ reviewed_at: new Date().toISOString() })
    .in("phone", phones)
    // Whoever was already ticked keeps the day they were ticked on, which is
    // the day they actually left it rather than the day somebody tidied up.
    .is("reviewed_at", null);

  revalidatePath("/admin", "layout");
}

/**
 * Answering a letter.
 *
 * Out through the same Resend the shop sends everything else through, with
 * the two headers that keep it in the same conversation: a reply with
 * neither of them opens as a fresh email in their client, below the thing
 * they asked about and with no sign it is an answer.
 *
 * Reply-To is hello@ rather than whatever this deployment sends from, so
 * the next one comes back here instead of to a no-reply address.
 */
export async function replyToMail(
  _previous: BulkState,
  form: FormData
): Promise<BulkState> {
  await assertAdmin();

  const id = String(form.get("mail_id") ?? "");
  const body = String(form.get("body") ?? "").trim();
  if (id === "") return { error: "No letter to answer.", done: null };
  if (body === "") return { error: "Nothing written yet.", done: null };

  const { data } = await db()
    .from("mail")
    .select("from_addr, subject, message_id")
    .eq("id", id)
    .maybeSingle();
  const letter = data as
    | { from_addr: string; subject: string; message_id: string }
    | null;
  if (!letter) return { error: "That letter is no longer here.", done: null };

  const to = addressOf(letter.from_addr);
  if (to === "") {
    return { error: "There is no address to reply to on that one.", done: null };
  }

  const answer = await sendOneEmail({
    to: [to],
    subject: replySubject(letter.subject),
    // Written as plain words in a box, so the markup is only what turns
    // the line breaks into lines.
    html: body
      .split("\n")
      .map((line) => `<p>${wordsFrom(line) || "&nbsp;"}</p>`)
      .join(""),
    text: body,
    replyTo: READS_AT,
    headers:
      letter.message_id === ""
        ? undefined
        : {
            "In-Reply-To": letter.message_id,
            References: letter.message_id,
          },
  });

  if (!answer.ok) return { error: answer.why, done: null };

  await db().from("mail_replies").insert({
    mail_id: id,
    body,
    sent_id: answer.id,
  });
  await db()
    .from("mail")
    .update({ replied_at: new Date().toISOString(), read_at: new Date().toISOString() })
    .eq("id", id);

  revalidatePath("/admin", "layout");
  return { error: null, done: "Sent." };
}

/**
 * A letter, gone.
 *
 * "Nothing needed" is the ordinary answer and keeps the letter, because a
 * record of what the shop was asked is worth having. This is for the rest:
 * spam, a test, a newsletter nobody signed up for. Written down in the
 * deleted log on the way out, with the words in it, so a letter deleted in
 * a hurry can still be read back.
 *
 * The original stays at Resend either way. Nothing here reaches into their
 * store, so this is the shop's copy and not the last one.
 */
export async function deleteMail(form: FormData): Promise<void> {
  await assertAdmin();
  const id = String(form.get("mail_id") ?? "");
  if (id === "") return;

  const { data } = await db().from("mail").select("*").eq("id", id).maybeSingle();
  const letter = data as Record<string, unknown> | null;
  if (!letter) return;

  const { error } = await db().from("mail").delete().eq("id", id);
  if (error) throw new Error(`Could not delete that letter: ${error.message}`);

  await recordDeletion({
    kind: "mail",
    label: `${String(letter.from_addr ?? "")} · ${String(letter.subject ?? "no subject")}`,
    who: "admin",
    detail: "Admin, inbox",
    body: letter,
  });

  revalidatePath("/admin", "layout");
  redirect("/admin/inbox");
}

/** Read, so the list stops shouting about it. Never undoes a reply. */
export async function markMailRead(form: FormData): Promise<void> {
  await assertAdmin();
  const id = String(form.get("mail_id") ?? "");
  if (id === "") return;
  await db()
    .from("mail")
    .update({ read_at: new Date().toISOString() })
    .eq("id", id)
    .is("read_at", null);
  revalidatePath("/admin", "layout");
}

/**
 * Put aside: dealt with, without an answer going out.
 *
 * Most of what arrives at a shop's public address needs no reply, and a
 * list that only empties when somebody writes back is a list that is always
 * full. Reversible, because deciding something needs nothing is a decision
 * somebody can change their mind about.
 */
export async function setMailDone(form: FormData): Promise<void> {
  await assertAdmin();
  const id = String(form.get("mail_id") ?? "");
  if (id === "") return;
  const done = form.get("done") !== "false";
  await db()
    .from("mail")
    .update({
      done_at: done ? new Date().toISOString() : null,
      ...(done ? { read_at: new Date().toISOString() } : {}),
    })
    .eq("id", id);
  revalidatePath("/admin", "layout");
}

/**
 * What to greet somebody as.
 *
 * Messages open with a first name, and the first word of a saved name is
 * only a guess at which one that is: names arrive written both ways round,
 * so the guess is as likely to produce a surname. This is where somebody
 * says which, once, for the people it gets wrong. Empty puts the guess
 * back.
 */
/**
 * Where to message somebody, when that is not the number they ordered on.
 *
 * Somebody orders with one number and has WhatsApp on another, and then
 * there is no reaching them at all: every message the shop sends is built
 * from the number on the order.
 *
 * The ordering number does not move. It is the primary key here, every
 * order hangs off it, and it is what they type to sign in, so this is only
 * an address for messages. Empty means use the number they ordered on,
 * which is almost everybody.
 *
 * The PIN is deliberately not sent here, and the form says so. A PIN is the
 * key to an order history kept against the ordering number, and sending a
 * key to a number nobody has checked belongs to them is how somebody else
 * reads their orders.
 */
export async function saveCustomerWhatsapp(form: FormData): Promise<void> {
  await assertAdmin();

  const phone = String(form.get("phone") ?? "").trim();
  if (phone === "") return;

  // Unticked clears it, whatever is left in the box: the tick is the
  // decision and the number is only how it is carried out.
  const elsewhere = String(form.get("elsewhere") ?? "") !== "";
  const typed = String(form.get("whatsapp") ?? "").trim();

  if (!elsewhere) {
    await db()
      .from("customers")
      .update({ whatsapp: "", whatsapp_whose: "" })
      .eq("phone", phone);
    revalidatePath("/admin/customers", "layout");
    return;
  }

  // Not normalisePhone: that is the rule for an ordering number, which is
  // the shop's identity for somebody and is always a Nigerian mobile. This
  // is only an address, and students have numbers from everywhere. A UK
  // number that WhatsApp is actually on was being turned away.
  const to = messagingNumber(typed);
  if (to === null) {
    redirect(
      `/admin/customers/${encodeURIComponent(phone)}?problem=${encodeURIComponent(
        typed === ""
          ? "Give the WhatsApp number, or untick the box."
          : `Could not read "${typed}". A Nigerian number as 0803… , anywhere else with its country code, like +44 7440 419145.`
      )}`
    );
  }

  /*
   * And whose it is, because it is not always theirs.
   *
   * This field was written for one person with two numbers and is being
   * used for two people: a father whose own line is not on WhatsApp at
   * all, and a son's number that every message actually went to. Left
   * empty it means what it always meant, the same person on another line.
   * Filled in, the cards say whose chat they are about to open, so nobody
   * sends a man's bank details to his son by accident.
   */
  await db()
    .from("customers")
    .update({
      whatsapp: to,
      whatsapp_whose: String(form.get("whatsapp_whose") ?? "").trim().slice(0, 60),
    })
    .eq("phone", phone);
  revalidatePath("/admin/customers", "layout");
  redirect(`/admin/customers/${encodeURIComponent(phone)}?saved=whatsapp`);
}

/**
 * Whoever pays for this one, written down because they said so.
 *
 * Never assumed and never guessed: at this university a student may well
 * be paying for their own food. This is for the sentence somebody actually
 * says, "my dad will sort the monthly one out", which is the moment a
 * student becomes an introduction to the customer the shop is trying to
 * reach.
 *
 * It is not shown to the customer anywhere. It is a note about who to
 * talk to, kept on the person rather than on one bag of rice.
 */
export async function saveCustomerParent(form: FormData): Promise<void> {
  await assertAdmin();

  const phone = String(form.get("phone") ?? "");
  const typed = String(form.get("parent_phone") ?? "").trim();

  /*
   * Nigerian if it can be, international if it cannot.
   *
   * This was normalisePhone alone, which is the rule for an ordering
   * number and refuses everything that is not a Nigerian mobile. The
   * household it was written for is a father on a Lagos line and a son
   * who came back from the UK and has kept his UK number on WhatsApp, so
   * the one number anybody needed to save was the one number the field
   * threw away, silently, leaving the panel looking untouched.
   *
   * A Nigerian number is kept in the local 0803… form on purpose: that is
   * how customers.phone is stored, so the household reads the same from
   * either side and each name links to the other's page. A foreign number
   * can never be a customer here, so it is kept as international digits,
   * which is all a wa.me link wants, and the panel says plainly that the
   * number has never ordered.
   */
  const local = normalisePhone(typed);
  const theirs = local ?? (typed === "" ? "" : messagingNumber(typed));

  if (theirs === null) {
    redirect(
      `/admin/customers/${encodeURIComponent(phone)}?problem=${encodeURIComponent(
        `Could not read "${typed}". A Nigerian number as 0803… , anywhere else with its country code, like +44 7440 419145.`
      )}`
    );
  }

  await db()
    .from("customers")
    .update({
      parent_name: String(form.get("parent_name") ?? "").trim().slice(0, 80),
      // Which of the two this one is. The columns above say the pair
      // belong together and cannot say which way round, so this is the
      // only thing that tells a father from his son.
      is_parent: String(form.get("is_parent") ?? "") !== "",
      // Their own number is not a parent's number, and saving one would
      // put a rider through to the wrong person later.
      parent_phone: theirs === phone ? "" : theirs,
    })
    .eq("phone", phone);

  revalidatePath("/admin/customers", "layout");
  redirect(`/admin/customers/${encodeURIComponent(phone)}?saved=parent`);
}

export async function saveCustomerName(form: FormData): Promise<void> {
  await assertAdmin();
  await db()
    .from("customers")
    .update({ calls_them: String(form.get("calls_them") ?? "").trim() })
    .eq("phone", String(form.get("phone")));

  revalidatePath("/admin/customers");
}

/**
 * Closing a cart, with what came of it. Chasing someone who has already said
 * no is the thing this prevents, so the reason is kept rather than a bare
 * flag: it is also the only record of why the money never arrived.
 */
export async function closeCart(form: FormData): Promise<void> {
  await assertAdmin();
  const reason = String(form.get("reason") ?? "").trim().slice(0, 120);

  /*
   * Two of the five reasons promise something, and this is where the promise
   * is kept.
   *
   * "Not interested" means stop nudging this person for a fortnight, so a
   * date a fortnight out is written down; "Wrong number" means never nudge
   * this number again, so the number is marked. Everything else closes the
   * cart and nothing more, which is what those hints say.
   *
   * Written against the exact words on the card on purpose. A reason typed
   * into the box underneath carries no promise, so it carries no
   * consequence either, even if somebody types the same three syllables.
   */
  const consequence =
    reason === "Not interested"
      ? { quiet_until: quietUntil() }
      : reason === "Wrong number"
        ? { bad_number: true }
        : {};

  await db()
    .from("carts")
    .update({
      handled_at: new Date().toISOString(),
      handled_reason: reason,
      ...consequence,
    })
    .eq("id", String(form.get("cart_id")));

  revalidatePath("/admin", "layout");
}

/**
 * Gone for good, for the ones that were never a customer: a test, a tap on
 * your own phone while checking something. Closing keeps a cart and says what
 * came of it, which is right for a real person who did not pay. For a test
 * there is nothing to keep and it only makes the list harder to read.
 */
export async function deleteCart(form: FormData): Promise<void> {
  await assertAdmin();
  const { error } = await db()
    .from("carts")
    .delete()
    .eq("id", String(form.get("cart_id")));
  if (error) throw new Error(`Could not delete that cart: ${error.message}`);

  revalidatePath("/admin", "layout");
}

/**
 * Several at once, closed with one reason between them.
 *
 * A morning of testing leaves six carts of your own in among the real ones,
 * and closing them is six taps each. The reason is the same five words it
 * would be one at a time, and the two that promise something keep the same
 * promise: "Not interested" stops the nudging for a fortnight, "Wrong
 * number" marks the number for good.
 */
export async function closeManyCarts(form: FormData): Promise<void> {
  await assertAdmin();
  const ids = form.getAll("id").map(String).filter(Boolean);
  if (ids.length === 0) return;

  const reason = String(form.get("reason") ?? "").trim().slice(0, 120);
  const consequence =
    reason === "Not interested"
      ? { quiet_until: quietUntil() }
      : reason === "Wrong number"
        ? { bad_number: true }
        : {};

  const { error } = await db()
    .from("carts")
    .update({
      handled_at: new Date().toISOString(),
      handled_reason: reason,
      ...consequence,
    })
    .in("id", ids);
  if (error) throw new Error(`Could not close those: ${error.message}`);

  revalidatePath("/admin", "layout");
}

/**
 * Several at once, gone for good.
 *
 * The same thing deleting one is for, and for the same reason: a test or a
 * tap on your own phone is not a customer who did not pay, so there is
 * nothing to keep and keeping it only makes the list harder to read.
 */
export async function deleteManyCarts(form: FormData): Promise<void> {
  await assertAdmin();
  const ids = form.getAll("id").map(String).filter(Boolean);
  if (ids.length === 0) return;

  const { error } = await db().from("carts").delete().in("id", ids);
  if (error) throw new Error(`Could not delete those: ${error.message}`);

  revalidatePath("/admin", "layout");
}

/* ------------------------------------------------------------- plans */

/**
 * A standing order, saved.
 *
 * One action for making and for changing, because a plan is six fields and
 * two forms holding the same six is one form that quietly falls behind.
 */
export async function savePlan(form: FormData): Promise<void> {
  await assertAdmin();

  const id = String(form.get("plan_id") ?? "").trim();
  const row = {
    customer_name: String(form.get("customer_name") ?? "").trim(),
    customer_phone: normalisePhone(String(form.get("customer_phone") ?? "")),
    for_name: String(form.get("for_name") ?? "").trim(),
    for_phone: normalisePhone(String(form.get("for_phone") ?? "")),
    hostel: String(form.get("hostel") ?? "").trim(),
    kind: String(form.get("box_id") ?? "") === "parcel" ? "parcel" : "box",
    box_id:
      String(form.get("box_id") ?? "").trim() === "parcel"
        ? null
        : String(form.get("box_id") ?? "").trim() || null,
    every: String(form.get("every") ?? "monthly"),
    on_day: Math.min(28, Math.max(1, Math.round(Number(form.get("on_day") ?? 1)) || 1)),
    active: form.get("active") === "on",
    auto: form.get("auto") === "on",
    paused_until: String(form.get("paused_until") ?? "").trim() || null,
    note: String(form.get("note") ?? "").trim().slice(0, 300),
    from_order_id: null as string | null,
  };

  /* The order somebody built by hand, named by its number. Most plans
     start as "we will discuss it", and what comes of that discussion is an
     order put together on the orders screen: naming it here makes it the
     template, and every month copies its lines at that month's prices. */
  const said = String(form.get("from_order") ?? "").trim();
  const fromOrder = said === "" ? null : await orderByRef(said);

  if (row.customer_phone === "" || row.hostel === "") return;

  /* The same number twice is one number. Theirs is who the driver rings
     from outside the block and the payer's is who is chased for the money;
     the checkout refuses a gift to the payer's own number, so a plan
     holding one would fail on the first month it tried to raise anything.
     Dropped rather than refused here, because an admin typing one number
     for both is saying there is only one. */
  if (row.for_phone === row.customer_phone) row.for_phone = "";

  row.from_order_id = fromOrder;

  if (id === "") await db().from("plans").insert(row);
  else await db().from("plans").update(row).eq("id", id);

  revalidatePath("/admin", "layout");
}

/**
 * An order somebody keeps asking for, turned into a standing order.
 *
 * The two were doing one job from different ends. A repeat is a tick on an
 * order saying "same again next month", which leaves somebody to remember
 * it and press a button; a plan is the same intention with a day on it,
 * a hold for the holidays and a history. This is the one press between
 * them, and it copies the order rather than the box, so six weeks of
 * changes agreed over WhatsApp are in it.
 *
 * It arrives switched off, like every other plan: what day it lands and
 * whether it raises itself are decisions, and they are made on the plan.
 */
export async function planFromOrder(form: FormData): Promise<void> {
  await assertAdmin();

  const orderId = String(form.get("order_id") ?? "");
  if (orderId === "") return;

  const { data } = await db()
    .from("orders")
    .select(
      "id, customer_name, customer_phone, hostel, deliver_to_name, deliver_to_phone, repeat_every, repeat_note, box_id"
    )
    .eq("id", orderId)
    .maybeSingle();
  if (!data) return;

  const was = data as Record<string, unknown>;

  // Already one? Open it rather than making a second.
  const { data: had } = await db()
    .from("plan_orders")
    .select("plan_id")
    .eq("order_id", orderId)
    .maybeSingle();
  if (had) redirect("/admin/plans");

  const every = String(was.repeat_every ?? "");
  const { data: made } = await db()
    .from("plans")
    .insert({
      customer_name: String(was.customer_name ?? ""),
      customer_phone: String(was.customer_phone ?? ""),
      for_name: String(was.deliver_to_name ?? ""),
      for_phone: String(was.deliver_to_phone ?? ""),
      hostel: String(was.hostel ?? ""),
      // The order, not the box: what it finally became is what they want
      // again, and a box would throw away everything agreed since.
      from_order_id: orderId,
      every: ["weekly", "fortnightly", "monthly"].includes(every) ? every : "monthly",
      // The day of the month it is being set up on, which is the only day
      // anybody has said anything about. It is a field on the plan.
      on_day: Math.min(28, Math.max(1, Number(lagosToday().slice(8, 10)) || 1)),
      active: false,
      auto: false,
      note: String(was.repeat_note ?? "").slice(0, 300),
    })
    .select("id")
    .single();

  revalidatePath("/admin", "layout");
  if (made) redirect("/admin/plans");
}

/** A plan, and everything it has raised, gone. The orders stay: they were
 *  real orders and some of them were paid for. */
export async function deletePlan(form: FormData): Promise<void> {
  await assertAdmin();
  await db().from("plans").delete().eq("id", String(form.get("plan_id") ?? ""));
  revalidatePath("/admin", "layout");
}

/**
 * This month's order, raised by hand.
 *
 * The one press the whole page exists for. It lands on the order itself,
 * because the next thing anybody does is send the parent the account and
 * the amount.
 */
export async function raisePlanNow(form: FormData): Promise<void> {
  await assertAdmin();

  const plan = await planById(String(form.get("plan_id") ?? ""));
  if (!plan) return;

  const land = String(form.get("cycle") ?? "").trim();
  const made = await raiseCycle(
    plan,
    /^\d{4}-\d{2}-\d{2}$/.test(land)
      ? land
      : nextLanding(plan, plan.madeThrough ?? lagosToday())
  );

  revalidatePath("/admin", "layout");
  if (made.ok) redirect(`/admin/orders/${made.orderId}`);
}

/** Every cart already closed, cleared out in one go. */
export async function deleteClosedCarts(): Promise<void> {
  await assertAdmin();
  const { error } = await db()
    .from("carts")
    .delete()
    .not("handled_at", "is", null);
  if (error) throw new Error(`Could not clear those: ${error.message}`);

  revalidatePath("/admin", "layout");
}

/**
 * Make a link somebody can order off.
 *
 * A basket picked by hand: "I am going to Domino's, the meatball pizza is on
 * offer, here is a link." The food is fixed here and the price is not, because
 * prices live on the menu and a link that carried its own would disagree with
 * the shop the moment anything moved.
 */
export async function saveLink(form: FormData): Promise<{ ok: boolean; error?: string }> {
  await assertAdmin();

  // The basket, and the dishes somebody can have instead of it. Both are
  // ordinary cart lines, so a size or a flavour is settled on either.
  // Three lists that line up, rather than fields named after the dish: the
  // same dish can be offered twice, once hand tossed and once thin crust, and
  // a name built from its id would have collided.
  const asLines = (prefix: string) => {
    const ids = form.getAll(`${prefix}_id`).map(String);
    const quantities = form.getAll(`${prefix}_qty`).map(String);
    const options = form.getAll(`${prefix}_options`).map(String);

    return ids
      .map((id, index) => ({
        menu_item_id: id,
        qty: Math.max(1, Number(quantities[index] ?? 1)),
        // Everything that moves the price, settled when the link was made.
        // Priced on the server like any other order.
        option_ids: String(options[index] ?? "")
          .split(",")
          .map((one) => one.trim())
          .filter(Boolean),
      }))
      .filter((line) => line.menu_item_id !== "");
  };

  const lines = asLines("item");

  const when = String(form.get("when") ?? "");
  const fee = String(form.get("fee") ?? "").trim();

  const result = await saveCheckoutLink({
    id: String(form.get("link_id") ?? "") || undefined,
    label: String(form.get("label") ?? ""),
    lines,
    alternatives: asLines("alt"),
    // One control, two kinds of answer: a run is its id behind a marker, a
    // time is the instant itself, exactly as the group form does it.
    batchId: when.startsWith("run:") ? when.slice(4) : null,
    deliverAt: when.startsWith("run:") || when === "" ? null : when,
    // Empty means the ordinary rules, which is not the same as nought.
    fee: fee === "" ? null : Math.max(0, Math.round(Number(fee))),
    couponCode: String(form.get("coupon") ?? "").trim().toUpperCase() || null,
    paymentLink: String(form.get("payment_link") ?? ""),
    note: String(form.get("note") ?? ""),
    asCart: form.get("as_cart") === "on",
  });

  revalidatePath("/admin", "layout");
  // The front page shows these as tiles, so it has to hear about a change.
  revalidatePath("/", "layout");
  updateTag("menu");
  return result.ok ? { ok: true } : { ok: false, error: result.error };
}

export async function stopLink(form: FormData): Promise<void> {
  await assertAdmin();
  await setCheckoutLinkActive(String(form.get("link_id")), false);
  revalidatePath("/admin", "layout");
}

export async function startLink(form: FormData): Promise<void> {
  await assertAdmin();
  await setCheckoutLinkActive(String(form.get("link_id")), true);
  revalidatePath("/admin", "layout");
}

export async function removeLink(form: FormData): Promise<void> {
  await assertAdmin();
  await deleteCheckoutLink(String(form.get("link_id")));
  revalidatePath("/admin", "layout");
}

/**
 * Close a shared delivery from this side.
 *
 * The clock is the usual way, and whoever is looking at the board is the
 * second. Neither helps when the leader has shut their phone and the rest are
 * waiting on a car nobody is going to close. This prices it now and turns
 * every seat that has food and a number into an ordinary order.
 */
export async function closeGroupNow(
  form: FormData
): Promise<{ ok: boolean; error?: string }> {
  await assertAdmin();
  const id = String(form.get("group_id"));

  // Finalising food and giving a number are two steps, and closing between
  // them orders nothing: the seats cannot travel, so the group shuts with
  // nobody in it and everybody has to come back and fill their details in.
  // Better to say so than to do it.
  // Said rather than thrown. A throw here took the whole page down to the
  // error screen, which tells somebody standing in a kitchen nothing about
  // what to do next.
  const seats = await groupCarts(id);
  if (seats.length > 0 && !seats.some(canTravel)) {
    return {
      ok: false,
      error:
        "Nobody in that group has given a number and a block yet, so closing " +
        "it would order nothing. Leave it to the clock, or ask them to finish.",
    };
  }

  const result = await closeGroup(id);
  if (!result.ok) return { ok: false, error: result.error };

  revalidatePath("/admin", "layout");
  return { ok: true };
}

/**
 * Shut a group without ordering any of it.
 *
 * For a link nobody used, or a car that was a test. The seats go with it,
 * because food left behind in a closed group is food somebody is still
 * waiting for. Nobody is charged and nothing is bought.
 */
export async function cancelGroup(
  form: FormData
): Promise<{ ok: boolean; error?: string }> {
  await assertAdmin();
  const id = String(form.get("group_id"));

  const seats = await db().from("group_carts").delete().eq("group_id", id);
  if (seats.error) {
    return { ok: false, error: `Could not clear those seats: ${seats.error.message}` };
  }

  const { error } = await db()
    .from("order_groups")
    .update({ closed_at: new Date().toISOString() })
    .eq("id", id)
    .is("closed_at", null);
  if (error) return { ok: false, error: `Could not cancel that group: ${error.message}` };

  revalidatePath("/admin", "layout");
  return { ok: true };
}

/** Closed by mistake, or they came back. It goes back on the list. */
export async function reopenCart(form: FormData): Promise<void> {
  await assertAdmin();
  const cartId = String(form.get("cart_id"));
  await db()
    .from("carts")
    .update({ handled_at: null, handled_reason: "" })
    .eq("id", cartId);

  // Back on the list has to mean back on the list. Two of the reasons stop
  // the number being nudged at all, and a cart put back with either still
  // standing would have come off the list again on the way to drawing it.
  await freeNumber(cartId);

  revalidatePath("/admin", "layout");
}

/**
 * Nudge this number again, without reopening anything.
 *
 * The cart itself is closed and should stay closed: the fortnight of quiet
 * and the bad number outlive it, and the thing being undone is the rule, not
 * the decision about that one cart. A number typed wrong is the case this
 * exists for.
 */
export async function nudgeNumberAgain(form: FormData): Promise<void> {
  await assertAdmin();
  await freeNumber(String(form.get("cart_id")));
  revalidatePath("/admin", "layout");
}

/** Money actually handed to a promoter, so "owed" means what is still owed. */
export async function recordPayout(form: FormData): Promise<void> {
  await assertAdmin();
  const amount = Math.round(Number(form.get("amount") ?? 0));
  if (!Number.isFinite(amount) || amount <= 0) return;

  const { error } = await db().from("promoter_payouts").insert({
    promoter_code: String(form.get("code")),
    amount,
    note: String(form.get("note") ?? "").trim(),
    // Which run it settles. Left empty for a payment covering several.
    batch_id: String(form.get("batch_id") ?? "") || null,
  });
  if (error) {
    throw new Error(
      `Could not record that: ${error.message}. ` +
        "If it mentions a column, run supabase/promoter_setup.sql in Supabase."
    );
  }

  revalidatePath("/admin", "layout");
  revalidatePath("/promoter");
}

/** A slide on the home page: words, a picture, and where the button goes. */
export async function saveSlide(form: FormData): Promise<void> {
  await assertAdmin();
  const headline = String(form.get("headline") ?? "").trim();
  if (!headline) return;

  const id = String(form.get("slide_id") ?? "").trim();
  const row = {
    headline,
    body: String(form.get("body") ?? "").trim(),
    image_url:
      (await uploadImage(fileFrom(form, "photo"), "slides")) ??
      String(form.get("image_url") ?? "").trim(),
    link_url: String(form.get("link_url") ?? "").trim(),
    link_text: String(form.get("link_text") ?? "").trim(),
    sort_order: Math.round(Number(form.get("sort_order") ?? 100)) || 100,
    active: form.get("active") === "on",
  };

  if (id) await db().from("slides").update(row).eq("id", id);
  else await db().from("slides").insert(row);

  revalidatePath("/admin", "layout");
  updateTag("menu");
  revalidatePath("/", "layout");
}

export async function deleteSlide(form: FormData): Promise<void> {
  await assertAdmin();
  await db().from("slides").delete().eq("id", String(form.get("slide_id")));
  revalidatePath("/admin", "layout");
  updateTag("menu");
  revalidatePath("/", "layout");
}

/** A discount code: what it takes off, and how long it lasts. */
/**
 * Ticked choices, as one set per question the dish asks.
 *
 * They arrive as "Size::Medium 12\"", because the question is what decides
 * whether two of them are alternatives or conditions. Within a question any
 * will do; across questions all must hold.
 */
function choiceJson(values: string[]): string {
  // The question is kept alongside the answer, not thrown away: without it
  // the picker cannot put its own ticks back, and BBQ Chicken means one thing
  // under First half and another under Second half.
  const sets = new Map<string, string[]>();
  for (const value of values) {
    const raw = value.trim();
    if (raw === "" || raw.endsWith("::")) continue;
    const group = raw.includes("::") ? raw.slice(0, raw.indexOf("::")) : "";
    sets.set(group, [...(sets.get(group) ?? []), raw]);
  }
  return sets.size === 0 ? "" : JSON.stringify([...sets.values()]);
}

export async function saveCoupon(form: FormData): Promise<void> {
  await assertAdmin();
  const code = String(form.get("code") ?? "").trim().toUpperCase();
  const amount = Math.round(Number(form.get("amount") ?? 0));
  // Nothing is a real answer now: free delivery is a fee of nothing. It is
  // only allowed where the offer sets the fee, so a code cannot be saved as
  // taking nothing off.
  const sets = form.get("applies_to") === "fee";
  // The whole offer was on screen, so a box left empty is an answer rather
  // than a question that was never asked.
  const whole = form.get("editing") === "1" || form.has("applies_to");
  if (!code || !Number.isFinite(amount) || amount < 0) return;
  if (amount === 0 && !sets) return;

  const starts = String(form.get("starts_at") ?? "").trim();
  const expires = String(form.get("expires_at") ?? "").trim();
  const maxUses = Math.round(Number(form.get("max_uses") ?? 0));

  const effect = String(form.get("applies_to") ?? "delivery");
  const included = Math.round(Number(form.get("included_items") ?? 0));
  const perItem = Math.round(Number(form.get("extra_per_item") ?? 0));

  await db().from("coupons").upsert({
    code,
    applies_to: effect === "order" || effect === "fee" ? effect : "delivery",
    amount,
    // What the offer is about, for the shop rather than for the books.
    // Naming the counters says who is in it; this says what it is, which
    // is the half a customer remembers.
    headline: String(form.get("headline") ?? "").trim().slice(0, 60),
    // A promotion applies itself; a code is typed. Nothing else about them
    // differs, which is why they live in one table.
    automatic: effect === "fee",
    included_items: Number.isFinite(included) && included > 0 ? included : null,
    extra_per_item: Number.isFinite(perItem) && perItem > 0 ? perItem : 0,
    min_per_person: (() => {
      const floor = Math.round(Number(form.get("min_per_person") ?? 0));
      return Number.isFinite(floor) && floor > 0 ? floor : 0;
    })(),
    // Whether it reaches a car somebody has to themselves at all. Off by
    // default: a flat price built for a shared run does not cover one trip
    // for one person.
    same_day: form.get("same_day") === "on",
    // A size, by the name of the option on the dish, grouped by the question
    // it answers: Medium and two BBQ flavours is a medium and one of those
    // two, not any of three.
    required_choice: choiceJson(form.getAll("required_choice").map(String)),
    note: String(form.get("note") ?? "").trim(),
    active: form.get("active") === "on",
    // From the first minute of that day in Lagos. Blank is every code there
    // has ever been: live the moment it is switched on.
    starts_at: starts ? new Date(`${starts}T00:00:00+01:00`).toISOString() : null,
    // Blank means no limit, which is the normal case for a code in a group.
    expires_at: expires ? new Date(`${expires}T23:59:59+01:00`).toISOString() : null,
    max_uses: Number.isFinite(maxUses) && maxUses > 0 ? maxUses : null,
    first_order_only: form.get("first_order_only") === "on",
    /* The days of the week it runs on. Nothing ticked is every day, which
       is what every offer written before this did. */
    on_days: form
      .getAll("on_days")
      .map((one) => String(one).trim().toLowerCase())
      .filter((one) => (OFFER_DAYS as readonly string[]).includes(one))
      .join(","),
  });

  // Everything the offer covers, written on the same save as the offer
  // itself. It used to be four forms with four buttons, so filling in three
  // things and pressing one of them threw the other two away.
  //
  // Empty clears, which is how "any run" and "anywhere" are said. That only
  // holds when the whole form was on screen: creating one leaves alone what
  // it never showed.
  const runs = form.getAll("batch_id").map(String).filter(Boolean);
  if (whole || runs.length > 0) {
    await db().from("coupon_runs").delete().eq("coupon_code", code);
    if (runs.length > 0) {
      await db()
        .from("coupon_runs")
        .insert(runs.map((batch_id) => ({ coupon_code: code, batch_id })));
    }
  }

  const places = form.getAll("restaurant_id").map(String).filter(Boolean);
  if (whole || places.length > 0) await writeCouponPlaces(code, places);

  const dishes = form.getAll("menu_item_id").map(String).filter(Boolean);
  if (whole || dishes.length > 0) await writeCouponItems(code, dishes);

  const sections = form.getAll("category_id").map(String).filter(Boolean);
  if (whole || sections.length > 0) await writeCouponCategories(code, sections);

  revalidatePath("/admin", "layout");
}





async function writeCouponCategories(code: string, sections: string[]): Promise<void> {
  await db().from("coupon_categories").delete().eq("coupon_code", code);
  if (sections.length > 0) {
    await db()
      .from("coupon_categories")
      .insert(sections.map((category_id) => ({ coupon_code: code, category_id })));
  }
}

async function writeCouponItems(code: string, dishes: string[]): Promise<void> {
  await db().from("coupon_items").delete().eq("coupon_code", code);
  if (dishes.length > 0) {
    await db()
      .from("coupon_items")
      .insert(dishes.map((menu_item_id) => ({ coupon_code: code, menu_item_id })));
  }
}

async function writeCouponPlaces(code: string, places: string[]): Promise<void> {
  await db().from("coupon_restaurants").delete().eq("coupon_code", code);
  if (places.length > 0) {
    await db()
      .from("coupon_restaurants")
      .insert(places.map((restaurant_id) => ({ coupon_code: code, restaurant_id })));
  }
}


export async function toggleCoupon(form: FormData): Promise<void> {
  await assertAdmin();
  await db()
    .from("coupons")
    .update({ active: form.get("next_active") === "true" })
    .eq("code", String(form.get("code")));
  revalidatePath("/admin", "layout");
}

export async function deleteCoupon(form: FormData): Promise<void> {
  await assertAdmin();
  await db().from("coupons").delete().eq("code", String(form.get("code")));
  revalidatePath("/admin", "layout");
}

export async function savePromoter(form: FormData): Promise<void> {
  await assertAdmin();
  const code = String(form.get("code") ?? "").trim().toUpperCase();
  if (!code) return;

  // A new promoter gets a PIN straight away, and an existing one keeps
  // theirs, since it may already be in their WhatsApp. Typing one over the
  // top wins, for when they have forgotten it.
  const { data: existing } = await db()
    .from("promoters")
    .select("pin")
    .eq("code", code)
    .maybeSingle();

  const typedPin = String(form.get("pin") ?? "").replace(/\D/g, "").slice(0, 4);

  // The short name in their own link, sudu.store/s/ada. Falls back to their
  // code lower cased, so every promoter has a link the day they are added
  // rather than only the ones somebody remembered to fill this in for.
  const handle = tidyHandle(String(form.get("handle") ?? "")) || tidyHandle(code);

  const row = {
    code,
    handle,
    name: String(form.get("name") ?? "").trim(),
    phone: String(form.get("phone") ?? "").trim(),
    rate: Math.round(Number(form.get("rate")) || 500),
    // A box is a different sale from a wrap, so it pays differently.
    box_rate: Math.round(Number(form.get("box_rate")) || 1000),
    active: form.get("active") === "on",
    pin: typedPin || (existing?.pin as string) || newPin(),
  };

  let { error } = await db().from("promoters").upsert(row);
  // Somebody else already has that link. Their name is not wrong and their
  // rate is not wrong, so the rest is saved and only the link is left alone.
  if (error) {
    const { handle: _taken, ...noHandle } = row;
    ({ error } = await db().from("promoters").upsert(noHandle));
  }
  // A shop that has not had the box rate migration yet still saves the rest.
  if (error) {
    const { box_rate: _noBoxRate, handle: _noHandle, ...older } = row;
    ({ error } = await db().from("promoters").upsert(older));
  }

  // A save that quietly does nothing is worse than one that fails loudly:
  // the form comes back empty and reads as the data being wiped.
  if (error) {
    throw new Error(
      `Could not save the promoter: ${error.message}. ` +
        "If it mentions a column, run supabase/update.sql in Supabase."
    );
  }

  revalidatePath("/admin", "layout");
  revalidatePath("/promoter");
}

/**
 * Settings are saved section by section, so only the fields a form actually
 * posts are written. Anything left out keeps its current value instead of
 * being blanked by a form that never showed it.
 */
const SETTING_FIELDS = [
  "google_profile",
  "google_review",
  "google_rating",
  "google_reviews",
  "google_quotes",
  "google_tag",
  "terms_updated",
  "privacy_updated",
  "returns_updated",
  "bank_name",
  "bank_account_name",
  "bank_account_number",
  "whatsapp_number",
  "card_note",
  "instagram_handle",
  "x_handle",
  "contact_email",
  "ios_app_id",
  "android_package",
  "abroad_on",
  "gbp_rate",
  "usd_rate",
  "whatsapp_group_link",
  "pitch_line",
  "product_notes",
  "footer_line",
  "msg_confirmed",
  "msg_payment",
  "msg_card",
  "msg_pin",
  "msg_ready",
  "msg_landed",
  "msg_late",
  "msg_review",
  "msg_google",
  "msg_google_payer",
  "msg_parents",
  "msg_basket",
  "paid_note",
  "card_item_id",
  "fee_bands",
  "same_day_bands",
  "same_day_urgent_extra",
  "group_fee_floor",
  "menu_aisles",
  "home_tiles",
  "more_photos",
  "featured_shelf",
  "books_gallery",
  "pickup_on",
  "pickup_fee",
  "pickup_days",
  "pickup_hours",
  "pickup_places",
  "pickup_print_places",
  "pickup_banner",
  "plans_paused_until",
  "plan_lead_days",
  "same_day_on",
  "same_day_first_hour",
  "same_day_last_hour",
  "same_day_day_hours",
  "run_last_hour",
  "admin_emails",
  "abandon_minutes",
  "window_afternoon",
  "window_night",
  "window_afternoon_from",
  "window_afternoon_to",
  "window_night_from",
  "window_night_to",
  "order_horizon_days",
  "car_window_hours",
  "tagline",
  "hide_promoter_link",
  "hide_footer",
  "ribbon_text",
  "ribbon_href",
  "offer_code",
  "deals_headline",
  "promoter_perk_code",
  "auto_headline",
  "auto_lines",
  "home_order",
  "parcel_on",
  "parcel_routes",
  "parcel_max_value",
  "parcel_blurb",
  "parcel_terms",
  "shirts_blurb",
  "books_blurb",
  "skincare_on",
  "skincare_fee",
  "skincare_day",
  "skincare_cut_off",
  "skincare_window",
  "skincare_blurb",
  "skincare_bands",
  "skincare_promise",
  "pharmacy_on",
  "pharmacy_fee",
  "pharmacy_day",
  "pharmacy_cut_off",
  "pharmacy_window",
  "pharmacy_blurb",
  "pharmacy_bands",
  "pharmacy_promise",
  "laundry_on",
  "laundry_markup",
  "laundry_minimum",
  "laundry_note",
  "laundry_days",
  "laundry_other_day",
  "laundry_window",
  "laundry_back",
  "santa_delivery",
  "santa_delivery_included",
  "santa_delivery_extra",
  "delivery_areas",
  "area_pairs",
  "transport_fares",
  "season",
  "email_mute",
] as const;

/**
 * The settings that are a tick box rather than a line of text.
 *
 * A tick box that is not ticked posts nothing at all, and this form only
 * wrote the fields it was sent. So ticking one saved fine and unticking one
 * saved nothing, the old "on" survived, and the box came back ticked on the
 * next load. Every one of these was a switch that could be turned on and
 * never off: the footer, the promoter link, paying from abroad, and same
 * day delivery.
 *
 * Each ships a hidden line saying the form asked the question. Where that
 * is present, a missing tick is an answer rather than a silence.
 */
/*
 * Switches held as real booleans rather than as on/off text.
 *
 * The older ones are text because that is how the first one was written;
 * a column added as a boolean cannot take "on" as a value, so it is
 * written here instead of being quietly coerced.
 */
const SETTING_BOOLS = ["show_perk_strip"] as const;

const SETTING_BOXES = [
  "card_on",
  "shirts_on",
  "books_on",
  "hide_footer",
  "hide_promoter_link",
  "abroad_on",
  "same_day_on",
  "bot_on",
  "auto_paid",
] as const;

/** What a form sends to say it put this question to somebody. Not exported:
 *  everything a "use server" file exports has to be an async action, and
 *  this is a name, not an action. The forms write the same suffix. */
const askedName = (field: string) => `${field}__asked`;

/**
 * The two settings the database keeps as a number rather than as words.
 *
 * Everything else on this table is text, so every setting was saved as text,
 * and an empty box went down as the empty string. Postgres will not read ""
 * as a number: it rejected the whole update, the retry loop could not find a
 * column name in "invalid input syntax for type numeric", and saving the
 * legal page dates failed because two unrelated boxes further up the form
 * were blank.
 *
 * Blank saves as zero rather than as null, because both columns are NOT NULL
 * with a default of zero, and zero is already what the rest of the code reads
 * as "nobody has said": the rating and the review count each hide themselves
 * at zero rather than printing it.
 */
const SETTING_NUMBERS: Record<string, "whole" | "decimal"> = {
  google_rating: "decimal",
  google_reviews: "whole",
};

export async function saveSettings(form: FormData): Promise<void> {
  await assertAdmin();

  const patch: Record<string, string | number> = {};
  for (const field of SETTING_FIELDS) {
    const value = form.get(field);
    if (value === null) continue;
    const said = String(value).trim();

    const kind = SETTING_NUMBERS[field];
    if (kind) {
      const number = Number(said);
      patch[field] =
        said === "" || !Number.isFinite(number)
          ? 0
          : kind === "whole"
            ? Math.round(number)
            : number;
      continue;
    }

    patch[field] = said;
  }

  // The same rule for the boolean ones, written as true and false.
  const flags: Record<string, boolean> = {};
  for (const field of SETTING_BOOLS) {
    if (form.get(askedName(field)) !== null) {
      flags[field] = form.get(field) !== null;
    }
  }

  // Asked and not ticked is "no". Not asked at all is a different form,
  // which has no business turning anything off.
  for (const field of SETTING_BOXES) {
    if (form.get(askedName(field)) !== null) {
      patch[field] = form.get(field) !== null ? "on" : "";
    }
  }

  // The reviews used to arrive here as three pairs of fields. They have a
  // page of their own now, at /admin/google, which writes the same column
  // and is not limited to three.

  // Tick boxes say what to send; the setting holds what to stop. Unticked
  // boxes post nothing at all, so the form says it is answering this
  // question and the unticked ones are read from what is missing.
  if (form.get("email_asked") !== null) {
    const on = new Set(form.getAll("email_on").map(String));
    patch.email_mute = ["order", "group", "abandoned"]
      .filter((kind) => !on.has(kind))
      .join(",");
  }

  if (Object.keys(patch).length === 0 && Object.keys(flags).length === 0) return;

  const write = (fields: Record<string, string | number>) =>
    db()
      .from("settings")
      .update({ ...fields, ...flags, updated_at: new Date().toISOString() })
      .eq("id", true);

  let { error } = await write(patch);

  // One column the database has not been given yet rejects the whole update,
  // so a newly added setting took every other setting on the form down with
  // it: changing the delivery hours did nothing, silently, and came back
  // showing the old ones. The unknown column is dropped and the rest saved,
  // and what did not save is said out loud rather than guessed at.
  // Tick boxes as well as text fields. A new switch is a new column just
  // the same, and leaving them out of this is why ticking two boxes threw
  // the whole form out with an error nobody could act on instead of
  // saying which column was missing.
  const everySetting: readonly string[] = [...SETTING_FIELDS, ...SETTING_BOXES];
  const missing: string[] = [];
  while (error && missing.length < everySetting.length) {
    const named = everySetting.find(
      (field) => field in patch && error!.message.includes(field)
    );
    if (!named) break;

    missing.push(named);
    delete patch[named];
    if (Object.keys(patch).length === 0) break;
    ({ error } = await write(patch));
  }

  // A setting that saves to nowhere looks exactly like one that will not
  // stick, and you would have no way to tell which.
  if (error) {
    throw new Error(
      `Could not save that: ${error.message}. ` +
        "If it mentions a column, run supabase/update.sql in Supabase."
    );
  }
  if (missing.length > 0) {
    throw new Error(
      `Saved everything except ${missing.join(", ")}: the database has not got ` +
        "that column yet. Run supabase/update.sql in Supabase and save again."
    );
  }

  revalidatePath("/admin", "layout");
  updateTag("menu");
  // The settings row is cached across requests for a few seconds; saving
  // them must show at once.
  updateTag("settings");
  revalidatePath("/", "layout");
}

/**
 * A flash fee drop on one batch. Blank clears it. The reason is shown to
 * customers, because a bare cut reads as an admission that the normal fee was
 * always too high (addendum §4).
 */
export async function setFlashFee(form: FormData): Promise<void> {
  await assertAdmin();
  const raw = String(form.get("flash_fee") ?? "").trim();
  const fee = raw === "" ? null : Math.round(Number(raw));

  await db()
    .from("batches")
    .update({
      flash_fee: fee !== null && Number.isFinite(fee) && fee >= 0 ? fee : null,
      flash_fee_reason: String(form.get("flash_fee_reason") ?? "").trim(),
    })
    .eq("id", String(form.get("batch_id")));

  revalidatePath("/admin", "layout");
  updateTag("menu");
  revalidatePath("/", "layout");
}

/**
 * The first thing ticked off at a counter says where the run has got to.
 *
 * Ticking something is standing at a till with it in your hand, and the
 * run said "getting ready to go" for the whole of that because moving it
 * on is a separate tap on a separate card. So the tick moves it, and only
 * ever forwards: a run already on the road is not put back to a counter
 * by somebody correcting a tick at the stop they have just left.
 */
export async function nowAtTheCounter(batchId: string): Promise<void> {
  await assertAdmin();

  if (batchId === "") return;

  const { data } = await db()
    .from("batches")
    .select("stage")
    .eq("id", batchId)
    .maybeSingle();
  const stage = (data as { stage?: BatchStage } | null)?.stage;
  if (!stage || stageIndex(stage) >= stageIndex("at_counter")) return;

  const move = new FormData();
  move.set("batch_id", batchId);
  move.set("stage", "at_counter");
  await setBatchStage(move);
}

/**
 * The tick was a mistake, so put the run back where it was.
 *
 * Ticking a counter moves the run to it, and that move closes the run:
 * closed is what the last minute ladder reads, so the next order pays a
 * car's fee rather than a run's. Untick it and nothing went back, because
 * the ticks live in the browser of whoever is holding the phone and the
 * shop never heard about either of them. A mis-tap on a run sheet quietly
 * put 2,500 on the next person's delivery.
 *
 * Only ever out of the counter, and never backwards past it: a run on the
 * road or at the hostels has genuinely been to its counters, and somebody
 * tidying up a tick at a stop they left an hour ago must not drag it
 * back. The clock says where it lands, because the clock is what said so
 * before anybody ticked anything.
 */
export async function notAtTheCounter(batchId: string): Promise<void> {
  await assertAdmin();

  if (batchId === "") return;

  const { data } = await db()
    .from("batches")
    .select("stage, cut_off_at")
    .eq("id", batchId)
    .maybeSingle();

  const row = data as { stage?: BatchStage; cut_off_at?: string } | null;
  // Exactly at the counter. Anything earlier has nothing to undo, and
  // anything later is a run that really did get there.
  if (!row || row.stage !== "at_counter") return;

  const move = new FormData();
  move.set("batch_id", batchId);
  move.set("stage", backFromCounter(String(row.cut_off_at ?? "")));
  await setBatchStage(move);
}

/**
 * No more orders on this one, said by hand.
 *
 * The shop works out whether another order could still be fetched: the
 * run has not left, these counters have not been reached, there is time.
 * None of that can see how much room is left in the boot. She can, so
 * there is a button, and what she says wins over the lot.
 *
 * It goes both ways, because the mistake to expect is pressing it on the
 * wrong run, and a thing that cannot be taken back is a thing nobody
 * presses.
 */
export async function noMoreOrders(form: FormData): Promise<void> {
  await assertAdmin();

  const id = String(form.get("batch_id") ?? "");
  if (id === "") return;

  const shut = form.get("open_again") === null;
  const { error } = await db()
    .from("batches")
    .update({ no_more_orders: shut })
    .eq("id", id);
  // Before the column exists there is nothing to say, and nothing to
  // break: the run goes on taking orders the way it always did.
  if (error) return;

  revalidatePath("/admin", "layout");
  revalidatePath("/", "layout");
  updateTag("menu");
}

/**
 * Move the whole day along in one press.
 *
 * A run and a car of its own on one evening are one drive, so where the
 * food has got to is one fact. Moving each batch separately is the same
 * tap twice for a thing that happened once, and the half somebody
 * forgets sits there telling its customers the wrong story.
 *
 * Each batch still goes through the shop's own stage action, which
 * carries the status, the cut-off and the notifications with it.
 */
export async function setDayStage(form: FormData): Promise<void> {
  await assertAdmin();

  const day = String(form.get("day") ?? "").trim();
  const stage = String(form.get("stage") ?? "");
  if (day === "" || !STAGES.includes(stage as BatchStage)) return;

  const { data } = await db()
    .from("batches")
    .select("id, kind, status")
    .eq("run_date", day)
    .neq("status", "cancelled");

  const going = ((data ?? []) as { id: string; kind?: string | null }[]).filter(
    (one) => (one.kind ?? "run") === "run" || one.kind === "same_day"
  );

  for (const one of going) {
    const move = new FormData();
    move.set("batch_id", one.id);
    move.set("stage", stage);
    await setBatchStage(move);
  }
}

/**
 * Everything going out today, at the counter at once.
 *
 * A run and a car of its own on one evening are two batches because they
 * were two promises, and they are one drive. She stands at one counter
 * for all of them, so the first thing ticked off the day's sheet moves
 * all of them, rather than leaving half the day saying "getting ready to
 * go" while she is standing at the till.
 *
 * Only to the counter, and only forwards. The stages after it are where
 * the promises differ: a car of its own is on the road to one person
 * while a run is still being packed for ten.
 */
export async function everythingAtTheCounter(day: string): Promise<void> {
  await assertAdmin();

  const { data } = await db()
    .from("batches")
    .select("id, kind, stage, status")
    .eq("run_date", day)
    .neq("status", "cancelled")
    .neq("status", "delivered");

  const going = ((data ?? []) as {
    id: string;
    kind?: string | null;
    stage: BatchStage;
  }[]).filter(
    (one) =>
      ((one.kind ?? "run") === "run" || one.kind === "same_day") &&
      stageIndex(one.stage) < stageIndex("at_counter")
  );

  for (const one of going) {
    const move = new FormData();
    move.set("batch_id", one.id);
    move.set("stage", "at_counter");
    await setBatchStage(move);
  }
}

/**
 * One tap per stage of the run, shared by everyone in the batch. This is the
 * whole of tracking: no rider app, no GPS, nothing to go wrong on the road.
 */
export async function setBatchStage(form: FormData): Promise<void> {
  const batchId = String(form.get("batch_id"));

  /*
   * Admin, or whoever is driving this particular run.
   *
   * Moving a run along is most of what the person in the car does, and it
   * is the one thing they were having to borrow an admin password for. The
   * token has to name this run: a link for Tuesday cannot move Saturday.
   *
   * Widened here rather than copied into a second action on purpose. A
   * stage tap carries the run's status, the cut-off when it reopens, two
   * notifications and the delivery of every paid order with it, and a
   * second copy of that would drift from this one inside a month.
   */
  const driving = await runForAction(String(form.get("runner_token") ?? ""));
  const asDriver = driving !== null && driving.id === batchId && batchId !== "";
  if (!asDriver) await assertAdmin();

  const stage = String(form.get("stage"));
  if (!STAGES.includes(stage as BatchStage)) return;

  // A stage says where the food is; a status says whether the shop is still
  // taking orders for it. Keeping the two in step by hand was busywork nobody
  // should have to remember, so a stage tap carries the status with it.
  const status =
    stage === "ordering"
      ? "open"
      : stage === "handed_out"
        ? "delivered"
        : "closed";

  const patch: Record<string, unknown> = {
    stage,
    status,
    stage_updated_at: new Date().toISOString(),
  };

  /*
   * Putting a run back to ordering has to move its cut-off with it.
   *
   * Whether the shop is taking orders is one column, cut_off_at, and a
   * dozen things read it: the home page, the checkout, the arrival line.
   * The sweep that closes runs takes every open one whose cut-off has
   * passed and shuts it again. So reopening a run after its closing time
   * set status back to open, and the next sweep, which runs on the home
   * page, closed it within the minute. The admin page said "Ordering is
   * open" and the website went on offering tomorrow, and nothing anywhere
   * said why.
   *
   * Half an hour from now, to the next five minutes. Enough to be worth
   * reopening for and short enough that nobody is promised a delivery the
   * run cannot make, and it is said on the run afterwards rather than done
   * quietly: a guessed closing time is a guess, and the one person who
   * knows what this run can still manage is the one who just reopened it.
   *
   * Only ever when it has already passed, so a run reopened before its
   * proper closing time keeps the closing time it had.
   */
  let movedTo = "";
  if (stage === "ordering") {
    const { data: row } = await db()
      .from("batches")
      .select("cut_off_at")
      .eq("id", batchId)
      .maybeSingle();

    const was = new Date(String((row as { cut_off_at?: string })?.cut_off_at ?? ""));
    if (!Number.isFinite(was.getTime()) || was.getTime() <= Date.now()) {
      const soon = new Date(Date.now() + 30 * 60 * 1000);
      soon.setSeconds(0, 0);
      soon.setMinutes(Math.ceil(soon.getMinutes() / 5) * 5);
      patch.cut_off_at = soon.toISOString();
      movedTo = soon.toLocaleTimeString("en-GB", {
        timeZone: "Africa/Lagos",
        hour: "2-digit",
        minute: "2-digit",
      });
    }
  }

  await db().from("batches").update(patch).eq("id", batchId);

  /*
   * The counter has the order, which is the one worth telling people.
   *
   * It is the moment the waiting turns from a promise into something
   * happening, and it is the one stage where we can name the place: a run
   * goes to several counters and each person ordered from one or two of
   * them, so the message says theirs rather than the run's. Handled in
   * lib/push, per order rather than per phone, because the sentence is
   * about what that order holds.
   */
  if (stage === "at_counter") {
    void (async () => {
      try {
        const { data } = await db()
          .from("batches")
          .select("kind")
          .eq("id", batchId)
          .maybeSingle();
        const kind = String((data as { kind?: string } | null)?.kind ?? "");
        await tellAtCounter(batchId, kind === "parcel");
      } catch {
        /* The run still reached the counter, which is the part that matters. */
      }
    })();
  }

  // The two stages a customer is actually waiting for. Told once, to the
  // people on that run who have paid and have the app, and never awaited: a
  // notification must not hold up the tap that moves a run along.
  if (stage === "on_the_road" || stage === "at_drop") {
    void (async () => {
      try {
        const { data } = await db()
          .from("orders")
          .select("customer_phone")
          .eq("batch_id", batchId)
          .neq("status", "pending")
          .not("status", "in", NOT_ORDERS_SQL);

        const phones = [
          ...new Set(((data ?? []) as { customer_phone: string }[]).map((row) => row.customer_phone)),
        ];

        for (const phone of phones) {
          await pushToPhone(phone, {
            title: stage === "on_the_road" ? "On the road to you" : "We are at your hostel",
            body:
              stage === "on_the_road"
                ? "Your food has left the restaurants. Keep your phone near you."
                : "Come down when you are ready, or we will call you.",
          });
        }
      } catch {
        /* The run still moved on, which is the part that matters. */
      }
    })();
  }

  // Handed out means handed out: every paid order in the run is delivered,
  // rather than a run marked delivered sitting above twenty orders that still
  // read "paid". Anything unpaid is left alone, since it never travelled.
  if (stage === "handed_out") {
    // Asking which rows changed rather than which rows were paid a moment
    // ago: a bag ticked off during the run is already delivered and must not
    // be told twice, and this is the only answer that cannot drift.
    const { data: moved } = await db()
      .from("orders")
      .update({ status: "delivered", done_at: handedOverAt(form, String(form.get("run_date") ?? "")) })
      .eq("batch_id", batchId)
      .eq("status", "paid")
      .select("id");

    const justDone = ((moved ?? []) as { id: string }[]).map((row) => row.id);
    void tellDelivered(justDone);
    // And whoever sent any of them, for their first delivered order.
    void noteReferrals(justDone);
  }

  revalidatePath("/admin", "layout");
  revalidatePath("/orders");
  revalidatePath("/o", "layout");
  // And the shop itself. Whether a run is taking orders decides what the
  // home page offers and what the checkout will put an order on, and this
  // was the one stage action that moved a run without telling either of
  // them: the run reopened and the website went on offering tomorrow.
  revalidatePath("/", "layout");
  updateTag("menu");

  // Said rather than done quietly, and last, because a redirect stops
  // everything after it.
  if (movedTo !== "" && !asDriver) {
    redirect(`/admin/batch/${batchId}?moved=${encodeURIComponent(movedTo)}`);
  }
  if (asDriver) revalidatePath(`/run/${driving?.runner_token}`);
}

/** Restaurants are added and edited here, not only by running the seed file. */
/**
 * A name turned into the readable half of a link.
 *
 * Apostrophes go rather than becoming hyphens: Domino's Pizza is
 * dominos-pizza, not domino-s-pizza. The same rule the migration used when
 * it made them for the restaurants that were already here, so a restaurant
 * added afterwards gets the kind of link people expect rather than a uuid.
 */
function slugFor(name: string): string {
  return name
    .toLowerCase()
    .replace(/['\u2019`]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

/**
 * A slug nothing else has.
 *
 * Two restaurants called Local Market would collide on a unique index, and
 * the second one would fail to save over a thing nobody asked about. It gets
 * a number instead, exactly as the migration numbered its duplicates.
 */
async function freeSlug(name: string): Promise<string> {
  const base = slugFor(name);
  if (base === "") return "";

  const { data } = await db()
    .from("restaurants")
    .select("slug")
    .like("slug", `${base}%`);
  const taken = new Set(
    ((data ?? []) as { slug?: string | null }[]).map((one) => one.slug ?? "")
  );

  if (!taken.has(base)) return base;
  for (let at = 2; at < 50; at += 1) {
    if (!taken.has(`${base}-${at}`)) return `${base}-${at}`;
  }
  return "";
}

/**
 * A dish's own readable link, with the kitchen's name in front of it.
 *
 * Same shape the migration made: the counter, then the dish, so a link reads
 * dominos-pepperoni-pizza and says where the food comes from. Without this,
 * an item added from here is only ever reachable as a uuid, which is neither
 * a thing anybody pastes into a group chat nor a thing a search engine can
 * read a word of.
 *
 * Empty when there is nothing to make one out of, and empty is fine: the
 * page falls back to the uuid, exactly as it did for everything.
 */
async function freeItemSlug(restaurantId: string, name: string): Promise<string> {
  const { data: shop } = await db()
    .from("restaurants")
    .select("name, slug")
    .eq("id", restaurantId)
    .maybeSingle();
  const place = shop as { name?: string; slug?: string | null } | null;
  if (!place) return "";

  const base = slugFor(`${place.slug || place.name || ""} ${name}`).slice(0, 90);
  if (base === "") return "";

  const { data } = await db()
    .from("menu_items")
    .select("slug")
    .like("slug", `${base}%`);
  const taken = new Set(
    ((data ?? []) as { slug?: string | null }[]).map((one) => one.slug ?? "")
  );

  if (!taken.has(base)) return base;
  for (let at = 2; at < 200; at += 1) {
    if (!taken.has(`${base}-${at}`)) return `${base}-${at}`;
  }
  return "";
}

export async function addRestaurant(form: FormData): Promise<void> {
  await assertAdmin();
  const name = String(form.get("name") ?? "").trim();
  if (!name) return;

  const row: Record<string, unknown> = {
    name,
    // The readable half of its link, made once. Without this a restaurant
    // added from here is only ever reachable as a uuid, which is not a thing
    // anybody pastes into a group chat.
    slug: await freeSlug(name),
    address: String(form.get("address") ?? "").trim(),
    closes_at: String(form.get("closes_at") ?? "").trim() || "21:00",
    active: true,
    sort_order: 100,
    // Where it is, from the off. Setting it afterwards means a window where
    // a Lekki restaurant is priced as a Sangotedo one, and the orders placed
    // in that window are the expensive kind of mistake.
    area: String(form.get("area") ?? "").trim(),
  };

  let { error } = await db().from("restaurants").insert(row);
  // A database that has not had the areas migration yet has no column, and
  // refusing to add a restaurant over it would be worse than adding one that
  // is in Sangotedo by default.
  if (error) {
    delete row.area;
    ({ error } = await db().from("restaurants").insert(row));
  }
  if (error) {
    delete row.slug;
    await db().from("restaurants").insert(row);
  }
  revalidatePath("/admin", "layout");
  updateTag("menu");
  revalidatePath("/", "layout");
}

export async function updateRestaurant(form: FormData): Promise<void> {
  await assertAdmin();

  const id = String(form.get("restaurant_id"));
  const name = String(form.get("name") ?? "").trim();

  // Filled in only where it is missing, never changed: a restaurant added
  // before this had none and was reachable only as a uuid, and one whose
  // link has been sent out must keep working.
  const { data: had } = await db()
    .from("restaurants")
    .select("slug")
    .eq("id", id)
    .maybeSingle();
  const slug =
    ((had as { slug?: string | null } | null)?.slug ?? "") === "" && name !== ""
      ? await freeSlug(name)
      : "";

  /* The drawing this counter wears where it has no photograph. A name
     says what a kitchen sells only when the name is about food: "Uncle
     Stan's" is small chops to everybody at PAU and nothing at all to a
     regular expression, so it wore whatever the spare rotation handed it.
     Empty goes back to the guess. */
  const drawing = String(form.get("drawing") ?? "").trim();

  const fields: Record<string, unknown> = {
      name: name || undefined,
      ...(slug !== "" ? { slug } : {}),
      address: String(form.get("address") ?? "").trim(),
      // Where tonight's list gets sent before the car leaves. Standing at a
      // counter reading six lines off a phone and then waiting for them to
      // be cooked is most of a run; sending the same six lines forty
      // minutes earlier turns the stop into a collection.
      phone: String(form.get("phone") ?? "").trim(),
      // And how that number is used, because not every kitchen is on
      // WhatsApp and some take an order only in person.
      orders_ahead: String(form.get("orders_ahead") ?? "").trim(),
      // Who settles it. A counter the shop pays ahead is a stop with
      // nothing to pay, and saying otherwise strands somebody at a till.
      pay_by: String(form.get("pay_by") ?? "").trim(),
      // Whether what it sells melts, which puts it last on every run
      // without anybody having to remember on the night.
      melts: form.get("melts") === "on",
      // The counter whose presence moves this one to its other branch.
      // Empty is the overwhelming majority: one address, one place on the
      // route. Never itself, which would be a stop that follows itself.
      beside_id: (() => {
        const said = String(form.get("beside_id") ?? "").trim();
        return said === "" || said === String(form.get("id") ?? "") ? null : said;
      })(),
      closes_at: String(form.get("closes_at") ?? "").trim() || undefined,
      // All seven, or none ticked, both mean "every day": a restaurant
      // nobody has thought about must behave exactly as it always has.
      open_days: openDaysText(form.getAll("open_days").map((one) => Number(one))),
      /* What they sell, for the chat to answer "can I order from Pizza
         Hut" with the places that do pizza rather than the first three
         on the list. A name cannot carry this: Panarottis says nothing
         about pizza, and no name says that Burger King does chicken. */
      tags: String(form.get("tags") ?? "").trim(),
      /* Whether the chat may put this counter forward when somebody says
         they do not know what to order. A shelf of cooking oil and a shelf
         of serums are both on the shop and neither is dinner, and the shop
         is the only thing that knows which of its counters is a kitchen. */
      suggest_in_chat: String(form.get("suggest_in_chat") ?? "") === "on",
      logo_url:
        (await uploadImage(fileFrom(form, "logo"), "logos")) ??
        String(form.get("logo_url") ?? "").trim(),
      banner_url:
        (await uploadImage(fileFrom(form, "banner"), "banners")) ??
        String(form.get("banner_url") ?? "").trim(),
      // Off keeps a restaurant and its menu but takes it off the site, which is
      // how the brief adds Panarottis and the rest once the run is boring.
      active: form.get("active") === "on",
      // Where it is. Empty is Sangotedo, which is what the ladders were
      // written for; anywhere else adds to every band and may be run only.
      area: String(form.get("area") ?? "").trim(),
      // Priced by what the shopping comes to rather than by how many things
      // it is. Empty puts it back on the ordinary ladder.
      value_bands: String(form.get("value_bands") ?? "").trim(),
      drawing,
  };

  // Naming a column the database has not got refuses the whole statement,
  // so a shop that has not run the migration yet saves everything but it.
  const { error } = await db().from("restaurants").update(fields).eq("id", id);
  if (error) {
    const { drawing: _dropped, ...rest } = fields;
    await db().from("restaurants").update(rest).eq("id", id);
  }
  revalidatePath("/admin", "layout");
  updateTag("menu");
  revalidatePath("/", "layout");
}

/** The two launch restaurants and their menu, for a database with no seed. */
export async function seedLaunchRestaurants(): Promise<void> {
  await assertAdmin();

  const { data: existing } = await db().from("restaurants").select("id").limit(1);
  if (existing && existing.length > 0) return;

  const launch = [
    {
      name: "KFC Novare",
      address: "Novare Mall, Sangotedo",
      closes_at: "21:00",
      sort_order: 1,
      items: [
        ["Original Recipe 2pc + chips", 6500],
        ["8pc bucket", 18000],
        ["Wrap meal", 5500],
        ["Refuel Meal", 7000],
        ["Zinger burger meal", 8000],
      ] as const,
    },
    {
      name: "Domino's Pizza",
      address: "KM 34 Lekki-Epe Expy, Emperor Estate",
      closes_at: "22:00",
      sort_order: 2,
      items: [
        ["Medium pepperoni", 11000],
        ["Medium BBQ chicken", 12000],
        ["Large meat lovers", 17500],
        ["Chicken wings (6)", 6500],
        ["Garlic bread", 3000],
      ] as const,
    },
  ];

  for (const place of launch) {
    const { data: restaurant } = await db()
      .from("restaurants")
      .insert({
        name: place.name,
        address: place.address,
        closes_at: place.closes_at,
        active: true,
        sort_order: place.sort_order,
      })
      .select("id")
      .single();
    if (!restaurant) continue;

    await db().from("menu_items").insert(
      place.items.map(([name, price], index) => ({
        restaurant_id: restaurant.id,
        name,
        price_food: price,
        sort_order: index + 1,
      }))
    );
  }
  revalidatePath("/admin", "layout");
  updateTag("menu");
  revalidatePath("/", "layout");
}

/**
 * A run on any day, at any cut-off. The automatic Friday batches cover the
 * usual week; this is for everything else, including exam-week late runs.
 */
export async function createBatch(form: FormData): Promise<void> {
  await assertAdmin();

  const runDate = String(form.get("run_date") ?? "").trim();
  const slot = String(form.get("slot") ?? "night");
  const time = String(form.get("cut_off_time") ?? "").trim();
  if (!runDate || !time) return;

  const [hour, minute] = time.split(":").map(Number);
  if (!Number.isFinite(hour) || !Number.isFinite(minute)) return;

  const fields = {
    run_date: runDate,
    slot,
    cut_off_at: lagosInstant(runDate, hour, minute),
    delivery_window_text:
      String(form.get("delivery_window_text") ?? "").trim() ||
      (await deliveryWindows())[slot as BatchSlot],
    status: "open",
    stage: "ordering",
  };

  // Found by hand rather than by ON CONFLICT, because (run_date, slot) is no
  // longer unique across every batch: a same day car and a skincare drop both
  // borrow a run's date and slot.
  //
  // A run, and only a run. Excluding the car but not the drop meant making
  // the Saturday run on a day with a drop on it quietly rewrote the drop
  // instead, and no run appeared: the page came back with the skincare drop
  // where the new run should have been. Taking the first rather than asking
  // for exactly one, because a day can hold a run, a drop and a car at once,
  // and "more than one row" is not a reason to refuse to edit a run.
  const findRun = (byKind: boolean) => {
    const query = db()
      .from("batches")
      .select("id")
      .eq("run_date", runDate)
      .eq("slot", slot)
      .order("cut_off_at")
      .limit(1);
    return byKind ? query.eq("kind", "run") : query;
  };

  // Falls back when the database has not got `kind` yet, for the same reason
  // every other read of it does: a column that is not there must not stop
  // somebody editing a run.
  let { data: found, error: findError } = await findRun(true);
  if (findError) ({ data: found } = await findRun(false));
  const existingRun = ((found ?? []) as { id: string }[])[0] ?? null;

  if (existingRun) {
    // Where it goes is not touched here: it belongs to the run, and this form
    // does not ask about it.
    await db().from("batches").update(fields).eq("id", existingRun.id);
  } else {
    // A run made by hand goes where that weekday's runs go. Without this it
    // opened Sangotedo only however the schedule read, so a Saturday that
    // always goes to Lekki made one by hand that did not, and three
    // restaurants stayed unorderable with nothing on the page saying why.
    const weekday = new Date(`${runDate}T12:00:00Z`).getUTCDay();
    const forThatDay = (await runSchedule(true)).find(
      (entry) => entry.weekday === weekday && entry.slot === slot
    );
    await db()
      .from("batches")
      .insert({ ...fields, areas: forThatDay?.areas ?? "" });
  }

  // Making a day by hand is the plainest way of saying you want it, so it
  // stops being a day that was taken off.
  await db().from("run_skips").delete().eq("run_date", runDate).eq("slot", slot);

  revalidatePath("/admin", "layout");
  updateTag("menu");
  revalidatePath("/", "layout");
}

export async function addCategory(form: FormData): Promise<void> {
  await assertAdmin();
  const name = String(form.get("name") ?? "").trim();
  if (!name) return;

  /* Guessed rather than asked for. A menu arrives with forty sections and
     nobody files forty dropdowns before they can browse; the guess is a
     starting point and every one of them is a dropdown afterwards. */
  const row = {
    restaurant_id: String(form.get("restaurant_id")),
    name,
    sort_order: Number(form.get("sort_order") ?? 100),
    aisle: guessAisle(name),
  };
  const { error } = await db().from("menu_categories").insert(row);
  if (error) {
    const { aisle: _dropped, ...rest } = row;
    await db().from("menu_categories").insert(rest);
  }
  revalidatePath("/admin", "layout");
  updateTag("menu");
  revalidatePath("/", "layout");
}

/**
 * Rename a category in place.
 *
 * Deleting one and adding it back would leave every item in it with no
 * category, so a name that is simply wrong needs a rename rather than a
 * round trip. The items keep their id, so nothing moves.
 */
export async function renameCategory(form: FormData): Promise<void> {
  await assertAdmin();
  const name = String(form.get("name") ?? "").trim();
  const id = String(form.get("category_id") ?? "");
  if (!name || !id) return;

  /* And which aisle it is browsed under over on the everything list. The
     same form, because they are one decision about one section, and because
     a second save button beside the first is a second thing to forget. */
  const aisle = String(form.get("aisle") ?? "").trim();

  let { error } = await db().from("menu_categories").update({ name, aisle }).eq("id", id);
  // A shop that has not run the migration yet still gets the rename.
  if (error) await db().from("menu_categories").update({ name }).eq("id", id);
  revalidatePath("/admin", "layout");
  updateTag("menu");
  revalidatePath("/", "layout");
}

export async function deleteCategory(form: FormData): Promise<void> {
  await assertAdmin();
  await db().from("menu_categories").delete().eq("id", String(form.get("category_id")));
  revalidatePath("/admin", "layout");
  updateTag("menu");
  revalidatePath("/", "layout");
}

/** A choice on an item: Size, Flavour, Extras. */
export async function addOptionGroup(form: FormData): Promise<void> {
  await assertAdmin();
  const name = String(form.get("name") ?? "").trim();
  if (!name) return;

  await db().from("item_option_groups").insert({
    menu_item_id: String(form.get("item_id")),
    name,
    required: form.get("required") === "on",
    max_select: Math.max(1, Number(form.get("max_select") ?? 1)),
    sort_order: 100,
  });
  revalidatePath("/admin", "layout");
  updateTag("menu");
  revalidatePath("/", "layout");
}

export async function deleteOptionGroup(form: FormData): Promise<void> {
  await assertAdmin();
  await db().from("item_option_groups").delete().eq("id", String(form.get("group_id")));
  revalidatePath("/admin", "layout");
  updateTag("menu");
  revalidatePath("/", "layout");
}

export async function addOption(form: FormData): Promise<void> {
  await assertAdmin();
  const name = String(form.get("name") ?? "").trim();
  if (!name) return;

  await db().from("item_options").insert({
    group_id: String(form.get("group_id")),
    name,
    price_delta: Math.round(Number(form.get("price_delta") ?? 0)) || 0,
    price_cost: Math.round(Number(form.get("price_cost") ?? 0)) || 0,
    sort_order: 100,
  });
  revalidatePath("/admin", "layout");
  updateTag("menu");
  revalidatePath("/", "layout");
}

export async function updateOption(form: FormData): Promise<void> {
  await assertAdmin();
  await db()
    .from("item_options")
    .update({
      name: String(form.get("name") ?? "").trim() || undefined,
      price_delta: Math.round(Number(form.get("price_delta") ?? 0)) || 0,
      // What this choice adds at the till, where somebody has read it off
      // a board. Nought is nobody having said, and the run sheet then
      // takes the markup off what the choice sells for.
      price_cost: Math.round(Number(form.get("price_cost") ?? 0)) || 0,
      available: form.get("available") === "on",
    })
    .eq("id", String(form.get("option_id")));
  revalidatePath("/admin", "layout");
  updateTag("menu");
  revalidatePath("/", "layout");
}

export async function deleteOption(form: FormData): Promise<void> {
  await assertAdmin();
  await db().from("item_options").delete().eq("id", String(form.get("option_id")));
  revalidatePath("/admin", "layout");
  updateTag("menu");
  revalidatePath("/", "layout");
}

export async function deleteMenuItem(form: FormData): Promise<void> {
  await assertAdmin();
  await db().from("menu_items").delete().eq("id", String(form.get("item_id")));
  revalidatePath("/admin", "layout");
  updateTag("menu");
  revalidatePath("/", "layout");
}

/**
 * A whole menu in one paste. One item per line:
 *
 *   Category | Item name | Price | Description
 *
 * Category and description may be left out. Categories are created as they are
 * met, so a price list copied off a menu goes in without fifty separate forms.
 */
export async function importMenu(form: FormData): Promise<void> {
  await assertAdmin();

  const restaurantId = String(form.get("restaurant_id"));
  const text = String(form.get("menu_text") ?? "");
  if (!restaurantId || !text.trim()) return;

  const parsed = parseMenuText(text);
  if (parsed.length === 0) return;

  const { data: existing } = await db()
    .from("menu_categories")
    .select("id, name")
    .eq("restaurant_id", restaurantId);

  const categories = new Map(
    ((existing ?? []) as { id: string; name: string }[]).map((c) => [
      c.name.toLowerCase(),
      c.id,
    ])
  );

  let sort = 100;

  for (const item of parsed) {
    let categoryId: string | null = null;

    if (item.category) {
      const key = item.category.toLowerCase();
      if (!categories.has(key)) {
        const { data: created } = await db()
          .from("menu_categories")
          .insert({ restaurant_id: restaurantId, name: item.category, sort_order: sort })
          .select("id")
          .single();
        if (created) categories.set(key, created.id as string);
      }
      categoryId = categories.get(key) ?? null;
    }

    await db().from("menu_items").insert({
      restaurant_id: restaurantId,
      category_id: categoryId,
      name: item.name,
      slug: (await freeItemSlug(restaurantId, item.name)) || null,
      price_food: item.price,
      description: item.description,
      // Unpriced or sold-out items are created but hidden, so nobody can order
      // a ₦0 pizza or something the shop has run out of.
      available: item.available && item.price > 0,
      sort_order: sort,
    });
    sort += 1;
  }

  revalidatePath("/admin", "layout");
  updateTag("menu");
  revalidatePath("/", "layout");
}

/**
 * The same choice group on every item in a category. Fifteen pizzas each
 * needing Small, Medium and Large is not fifteen forms.
 */
/**
 * A whole shelf on sale, or off it.
 *
 * Domino's desserts went off the day there was no cold bag and came back
 * the day there was one: fifteen items, one decision. Doing that item by
 * item is fifteen taps through a list of sixty-seven, which is why it was
 * quicker to open the database, and anything quicker to do in the
 * database than in admin is a hole in admin.
 *
 * Turning a shelf on skips anything with no price on it. An item on sale
 * at nothing is the one mistake this cannot be allowed to make, and the
 * database refuses it anyway, which would take the whole shelf down with
 * it.
 */
/**
 * The ticked ones, on sale or off it.
 *
 * The stock page could switch one thing at a time, which is right at a
 * counter with somebody waiting and wrong for a shelf of fifteen that
 * went off the day there was no cold bag. Ticking is the obvious thing
 * and was the missing thing, and its absence sent somebody to the
 * database.
 *
 * Turning things on skips anything with no price, the same as everywhere
 * else: an item on sale at nothing is free food on the website.
 */
/**
 * A handful of items switched together.
 *
 * Stock is a daily job and it moves in groups: the desserts go off when
 * there is no cold bag, the whole grill comes back on when the gas is
 * refilled. Doing that one row at a time is twenty taps and twenty page
 * loads, and the person doing it is standing at a counter.
 *
 * Priced only, when switching on, for the same reason the single switch
 * refuses: an item with no price prints a zero on the menu, which reads as
 * free. So ticking the lot and pressing Put on sale puts on everything that
 * can go on, and says how many, rather than silently publishing free food.
 *
 * It is handed where to go back to, because the same control is on the
 * stock board and on a restaurant's own menu and both want their own
 * filters kept.
 */
export async function setManyStock(form: FormData): Promise<void> {
  await assertAdmin();

  const ids = form.getAll("id").map(String).filter(Boolean);
  const on = String(form.get("available") ?? "") === "true";
  const back = String(form.get("back") ?? "/admin/stock");

  let did = 0;
  if (ids.length > 0) {
    let query = db().from("menu_items").update({ available: on }).in("id", ids);
    if (on) query = query.gt("price_food", 0);
    const { data } = await query.select("id");
    did = (data ?? []).length;

    revalidatePath("/admin", "layout");
    updateTag("menu");
    revalidatePath("/", "layout");
  }

  // Said in the address rather than remembered, so the page can report it
  // after the redirect and a refresh does not repeat the claim.
  const mark = back.includes("?") ? "&" : "?";
  redirect(`${back}${mark}did=${did}&didon=${on ? "1" : "0"}&asked=${ids.length}`);
}

export async function setCategoryStock(form: FormData): Promise<void> {
  await assertAdmin();

  const categoryId = String(form.get("category_id") ?? "");
  if (categoryId === "") return;
  const on = form.get("available") === "true";

  let query = db().from("menu_items").update({ available: on }).eq("category_id", categoryId);
  if (on) query = query.gt("price_food", 0);
  await query;

  revalidatePath("/admin", "layout");
  updateTag("menu");
  revalidatePath("/", "layout");
}

export async function applyGroupToCategory(form: FormData): Promise<void> {
  await assertAdmin();

  const categoryId = String(form.get("category_id"));
  const groupName = String(form.get("group_name") ?? "").trim();
  const raw = String(form.get("options") ?? "").trim();
  if (!categoryId || !groupName || !raw) return;

  // "Small, Medium +2000, Large +5500"
  const options = raw
    .split(/[,\n]/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part, index) => {
      const match = part.match(/^(.*?)(?:\s*([+-]\s*[\d,.]+))?$/);
      const name = (match?.[1] ?? part).trim();
      const delta = match?.[2]
        ? Math.round(Number(match[2].replace(/[^\d.-]/g, "")))
        : 0;
      return { name, delta: Number.isFinite(delta) ? delta : 0, sort: index + 1 };
    })
    .filter((option) => option.name);

  const { data: items } = await db()
    .from("menu_items")
    .select("id")
    .eq("category_id", categoryId);

  for (const item of (items ?? []) as { id: string }[]) {
    const { data: existing } = await db()
      .from("item_option_groups")
      .select("id")
      .eq("menu_item_id", item.id)
      .eq("name", groupName)
      .maybeSingle();
    if (existing) continue;

    const { data: group } = await db()
      .from("item_option_groups")
      .insert({
        menu_item_id: item.id,
        name: groupName,
        required: form.get("required") === "on",
        max_select: Math.max(1, Number(form.get("max_select") ?? 1)),
        sort_order: 1,
      })
      .select("id")
      .single();
    if (!group) continue;

    await db().from("item_options").insert(
      options.map((option) => ({
        group_id: group.id,
        name: option.name,
        price_delta: option.delta,
        sort_order: option.sort,
      }))
    );
  }

  revalidatePath("/admin", "layout");
  updateTag("menu");
  revalidatePath("/", "layout");
}

/**
 * One tap on and off, for the times a branch has run out mid-week.
 *
 * Never on for something with no price. The menu does not hide a zero, it
 * prints it, so an item switched on before anybody priced it is free food on
 * the website that anybody can order. The restaurant page has always said
 * "set a price before this can go on sale" in a tooltip and nothing enforced
 * it, which held until a stray tap put a ₦0 Cinnamon Roll on sale.
 *
 * Switching off is never refused, whatever the price. Taking something down
 * must always work.
 */
export async function toggleItemAvailable(form: FormData): Promise<void> {
  await assertAdmin();

  const id = String(form.get("item_id"));
  const wanted = form.get("available") === "true";

  if (wanted) {
    const { data } = await db()
      .from("menu_items")
      .select("price_food")
      .eq("id", id)
      .maybeSingle();
    if (!data || Number(data.price_food ?? 0) <= 0) return;
  }

  await db().from("menu_items").update({ available: wanted }).eq("id", id);

  revalidatePath("/admin", "layout");
  updateTag("menu");
  revalidatePath("/", "layout");
}

/**
 * The same switch, from the stock page, which says what it did afterwards.
 *
 * A page built for speed has no room for an "are you sure" on every tap, and
 * a confirmation people tap through teaches nothing anyway. The real problem is not
 * being asked twice, it is a tap you cannot undo because you cannot remember
 * what you hit. So this hands the item back in the address: the page then
 * names what changed, which way it went, and offers to put it back.
 *
 * The search goes back too, or switching one thing off would drop somebody
 * into an empty box and lose the list they were working through.
 */
export async function setItemStock(form: FormData): Promise<void> {
  await toggleItemAvailable(form);

  const asked = String(form.get("q") ?? "").trim();
  const back = new URLSearchParams();
  if (asked !== "") back.set("q", asked);
  // And the cut somebody is working through. Switching an item off from
  // inside "No photo" used to land back on the resting list, which loses
  // the place in the one list that was being worked down.
  const show = String(form.get("show") ?? "").trim();
  if (show !== "") back.set("show", show);
  back.set("changed", String(form.get("item_id")));

  redirect(`/admin/stock?${back.toString()}`);
}

/**
 * Move one row up or down a list that the customer sees.
 *
 * The whole list is renumbered rather than the two rows swapped, because a
 * seeded list is full of ties: everything arrives at sort_order 100 and a
 * swap between two hundreds changes nothing. Renumbering also means the
 * order you see in admin is the order that gets saved.
 */
async function shuffle(
  table: "restaurants" | "slides",
  id: string,
  direction: "up" | "down"
): Promise<void> {
  // Restaurants have no created_at, so ties break on the name instead.
  const tiebreak = table === "slides" ? "created_at" : "name";
  const { data } = await db()
    .from(table)
    .select("id")
    .order("sort_order")
    .order(tiebreak);

  const list = (data ?? []) as { id: string }[];
  const at = list.findIndex((row) => row.id === id);
  if (at < 0) return;

  const to = direction === "up" ? at - 1 : at + 1;
  if (to < 0 || to >= list.length) return;

  [list[at], list[to]] = [list[to], list[at]];

  await Promise.all(
    list.map((row, index) =>
      db().from(table).update({ sort_order: index + 1 }).eq("id", row.id)
    )
  );

  revalidatePath("/admin", "layout");
  updateTag("menu");
  revalidatePath("/", "layout");
}

/** Reorder the restaurant list, which is the order on the home page. */
export async function moveRestaurant(form: FormData): Promise<void> {
  await assertAdmin();
  await shuffle(
    "restaurants",
    String(form.get("restaurant_id")),
    form.get("direction") === "up" ? "up" : "down"
  );
}

/**
 * Move one stop up or down the route for one run.
 *
 * Which restaurant is nearest depends on where the driver starts from and
 * which branch of each chain this particular run is using, so it is a fact
 * about the run and not about the restaurant. Coming from Bogije, Chicken
 * Republic is first and Yin Yang is a detour west; coming from campus it is
 * the other way round. The list numbered its stops in whatever order the
 * orders arrived, which is not a route and changed every time somebody
 * ordered.
 *
 * The whole arrangement is written back each time rather than two rows
 * swapped, because until somebody has arranged this run there is no stored
 * order to swap within: the first press has to write the list it can see.
 */
export async function moveStop(form: FormData): Promise<void> {
  await assertAdmin();

  const batchId = String(form.get("batch_id"));
  const stop = String(form.get("restaurant") ?? "").trim();
  const up = form.get("direction") === "up";
  if (!batchId || stop === "") return;

  // The order on screen right now, which is what the arrow is pointing at.
  const shown = String(form.get("stops") ?? "")
    .split("\n")
    .map((one) => one.trim())
    .filter((one) => one !== "");

  const at = shown.indexOf(stop);
  if (at === -1) return;

  const to = up ? at - 1 : at + 1;
  if (to < 0 || to >= shown.length) return;

  const next = [...shown];
  [next[at], next[to]] = [next[to], next[at]];

  await db().from("batches").update({ stop_order: next }).eq("id", batchId);

  /*
   * And the shop learns its own route from it.
   *
   * Arranging the stops answers "tonight", and tonight is almost always
   * the answer to "always": Sky Mall before Novare before the two beside
   * it, every week, because that is the road. Doing it again on every run
   * is work the shop can do for itself once somebody has done it once.
   *
   * Merged rather than replaced, so a quiet run holding three counters
   * does not throw away what a busy one taught us about the other eight.
   * The arranged ones take their new places and everything else keeps its
   * old one, in the order it already had.
   */
  await rememberRoute(next);
  revalidatePath("/admin", "layout");
}

/**
 * The usual route, updated by what somebody just arranged.
 *
 * The stops they touched are authoritative and slot in where they were
 * put. Counters the run did not hold are untouched and keep their
 * standing order around them, because a run with three stops in it knows
 * nothing about the other eight.
 */
async function rememberRoute(arranged: string[]): Promise<void> {
  if (arranged.length === 0) return;
  try {
    const settings = await safeSettings();
    const known = String(settings.route_stops ?? "")
      .split("\n")
      .map((one) => one.trim())
      .filter((one) => one !== "");

    const tidy = mergeRoute(known, arranged);

    await db()
      .from("settings")
      .update({ route_stops: tidy.join("\n"), updated_at: new Date().toISOString() })
      .eq("id", true);
  } catch {
    // The run's own arrangement is saved either way. A house route that
    // failed to learn is a worse list next time, not a broken run now.
  }
}

/** Reorder the home page slider. */
export async function moveSlide(form: FormData): Promise<void> {
  await assertAdmin();
  await shuffle(
    "slides",
    String(form.get("slide_id")),
    form.get("direction") === "up" ? "up" : "down"
  );
}

/**
 * An account customers can pay into.
 *
 * Three accounts is not three times the choice: it is one account for most
 * people and a shorter, cheaper transfer for anyone who banks where you do.
 */
export async function addBankAccount(form: FormData): Promise<void> {
  await assertAdmin();
  const bank = String(form.get("bank_name") ?? "").trim();
  const number = String(form.get("account_number") ?? "").replace(/\D/g, "");
  if (!bank || number.length < 6) return;

  const { error } = await db().from("bank_accounts").insert({
    bank_name: bank,
    account_name: String(form.get("account_name") ?? "").trim(),
    account_number: number,
    sort_order: Number(form.get("sort_order")) || 100,
  });
  if (error) {
    throw new Error(
      `Could not add that account: ${error.message}. If it mentions ` +
        "bank_accounts, run supabase/update.sql."
    );
  }
  revalidatePath("/admin", "layout");
  revalidatePath("/", "layout");
}

export async function toggleBankAccount(form: FormData): Promise<void> {
  await assertAdmin();
  const { error } = await db()
    .from("bank_accounts")
    .update({ active: form.get("next_active") === "true" })
    .eq("id", String(form.get("account_id")));
  if (error) throw new Error(`Could not change that account: ${error.message}`);
  revalidatePath("/admin", "layout");
  revalidatePath("/", "layout");
}

export async function deleteBankAccount(form: FormData): Promise<void> {
  await assertAdmin();
  const { error } = await db()
    .from("bank_accounts")
    .delete()
    .eq("id", String(form.get("account_id")));
  if (error) throw new Error(`Could not remove that account: ${error.message}`);
  revalidatePath("/admin", "layout");
  revalidatePath("/", "layout");
}

export type DealPushState = { error: string | null; sent: number | null };

/**
 * A notification to everybody who has the app and still wants to hear from us.
 *
 * Where it lands matters as much as what it says: "new deal at Domino's" that
 * opens the whole shop makes somebody do the finding themselves, which is the
 * moment most of them stop. So the destination is picked here, and travels
 * with the message.
 */
export async function sendDealPush(
  _prev: DealPushState,
  form: FormData
): Promise<DealPushState> {
  await assertAdmin();

  const title = String(form.get("title") ?? "").trim().slice(0, 80);
  const body = String(form.get("body") ?? "").trim().slice(0, 180);
  if (title.length < 3) return { error: "Give it a title.", sent: null };
  if (body.length < 3) return { error: "Give it a line of text.", sent: null };

  const where = String(form.get("restaurant") ?? "").trim();
  const category = String(form.get("category") ?? "").trim();

  // Only ever one of ours, built here rather than typed, so a stray paste
  // cannot send everybody somewhere off the shop. The prefix says which
  // kind of thing was picked, because they all come off one list: whoever
  // is sending this is choosing where it lands, not what sort of place it
  // is.
  const path = where.startsWith("occasion:")
    ? `/collections/${where.slice(9)}`
    : where.startsWith("link:")
      ? `/c/${where.slice(5)}`
      : where === "deals"
        ? "/deals"
        : where === "skincare"
          ? "/skincare"
          : where
            ? `/r/${where}${category ? `?category=${category}` : ""}`
            : "/";

  /*
   * Everybody, or the few people whose names were ticked.
   *
   * Not every notification is for the whole shop, and one that is sent to
   * the whole shop anyway is how somebody comes to turn the switch off. The
   * numbers come off the list in admin rather than being typed, so this
   * only has to read them back.
   */
  const everyone = String(form.get("who") ?? "everyone") !== "picked";
  const picked = form
    .getAll("phones")
    .map((one) => String(one).trim())
    .filter(Boolean);
  if (!everyone && picked.length === 0) {
    return { error: "Tick at least one person, or send it to everybody.", sent: null };
  }

  // Whoever already has an order coming is left out unless the box is
  // unticked: they do not need telling to order.
  const leaveOut =
    form.get("skip_ordered") === "on"
      ? await (await import("@/lib/push")).phonesWithOrders()
      : [];
  const result = everyone
    ? await pushDeal({ title, body, path }, leaveOut)
    : await pushDealTo(picked, { title, body, path });
  if (result.of === 0) {
    return {
      error: everyone
        ? "No phone has the app with deals switched on yet."
        : "None of those people has the app with deals switched on.",
      sent: null,
    };
  }

  // Written down after it has gone, and never in the way of it going. The
  // phones have already buzzed by this line: a history that failed the send
  // it was recording would be worse than no history at all, so the write
  // swallows everything it can go wrong with.
  await recordDealSend({
    title,
    body,
    path,
    sent: result.sent,
    audience: result.of,
    everyone,
  });

  revalidatePath("/admin/notifications");
  return { error: null, sent: result.sent };
}

/**
 * Moving one order onto another run, by hand.
 *
 * Somebody pays after the cut off. The food for that run has been bought, so
 * their money is sitting against a car that has gone, and the only honest
 * answer is the next one: a run later today, or a car of its own within the
 * three hours it takes to fetch and drive. That is a decision about a person
 * rather than a rule, which is why it is a button here and not a job that
 * runs at night, and why the message telling them is written by hand.
 *
 * A time rather than a run makes the car first, exactly as a same day order
 * does, and then moves them into it.
 */
export async function moveOrderToAnother(form: FormData): Promise<void> {
  await assertAdmin();

  const orderId = String(form.get("order_id") ?? "");
  const going = String(form.get("going") ?? "");
  if (orderId === "" || going === "") return;

  let batchId = going.startsWith("run:") ? going.slice(4) : "";

  if (batchId === "") {
    // A window of its own. The label is what the customer sees on their
    // order, so it is said the way every other window is said.
    const car = await createSameDayBatch({
      deliverAt: going,
      label: windowPhrase(going).replace(/^./, (one) => one.toUpperCase()),
    });
    if (!car) {
      redirect(`/admin/orders/${orderId}?moved=Could+not+make+that+car.`);
    }
    batchId = car.id;
  }

  // By hand, so the rules that stop a customer moving themselves do not
  // apply: this is the person who bought the food deciding where it goes.
  const result = await moveOrder(orderId, batchId, true);
  revalidatePath("/admin", "layout");
  redirect(
    `/admin/orders/${orderId}?moved=${encodeURIComponent(
      result.ok ? "Moved. Tell them which run they are on now." : result.error
    )}`
  );
}

/**
 * A whole catalogue, in from the file a shop platform exported.
 *
 * Two thousand products is not something anybody types in, and it is not
 * something anybody wants to do twice, so this is safe to run again: a
 * product already there by name keeps its id, its picture and anything that
 * has been changed about it by hand. What comes in is the price, the brand
 * and the shelf it sits on.
 *
 * Anything the file does not mention is left alone rather than deleted. A
 * shorter export is a shorter export, not an instruction to empty the shop.
 */
export async function importSkincare(
  _prev: { done: string; error: string },
  form: FormData
): Promise<{ done: string; error: string }> {
  await assertAdmin();

  const file = form.get("csv");
  const text =
    file instanceof File && file.size > 0
      ? await file.text()
      : String(form.get("pasted") ?? "");

  const { products, skipped } = parseCatalogue(text);
  if (products.length === 0) {
    return {
      done: "",
      error:
        "Nothing to import. It wants a file with a title and a price on every " +
        "row, and a header naming its columns.",
    };
  }

  /*
   * The shop itself. One row, marked with its own kind, which is what
   * keeps a thousand products out of a food menu.
   *
   * Pharmacy came along and this was written for skincare alone, so a
   * drugs catalogue had nowhere to land: onto the food menu, where eight
   * hundred packets would bury every pizza, or onto the skincare counter,
   * where paracetamol is not skincare. It takes the kind now.
   */
  const kind = String(form.get("kind") ?? "").trim() === "pharmacy"
    ? "pharmacy"
    : "skincare";
  const shopName =
    String(form.get("shop_name") ?? "").trim() ||
    (kind === "pharmacy" ? "Pharmacy" : "Skincare");
  const { data: existing } = await db()
    .from("restaurants")
    .select("id")
    .eq("kind", kind)
    .limit(1);

  let shopId = ((existing ?? [])[0]?.id as string) ?? "";
  if (shopId === "") {
    const { data, error } = await db()
      .from("restaurants")
      .insert({
        name: shopName,
        slug: kind,
        address: "",
        closes_at: "23:59",
        active: true,
        sort_order: 99,
        logo_url: "",
        banner_url: "",
        brand_hex: "",
        kind,
        /* Never offered as an answer to "I do not know what to eat". The
           chat guards this by kind as well, because the column is the
           sort of thing an import forgets and unset reads as yes. */
        suggest_in_chat: false,
      })
      .select("id")
      .single();
    if (error || !data) {
      return { done: "", error: error?.message ?? "Could not make the shop." };
    }
    shopId = data.id as string;
  }

  const { added, changed, sections, choices, error } = await putCatalogue(shopId, products);
  if (error !== "") return { done: `${added} in, then it stopped.`, error };

  // The shelf is read through the same cached menu as everything else.
  updateTag("menu");
  updateTag(kind);
  revalidatePath("/admin", "layout");
  revalidatePath(COUNTERS[kind].href);

  return { done: said(added, changed, sections, skipped, choices), error: "" };
}

/**
 * How an import went, in the words somebody running a shop would use.
 *
 * The skipped count is named rather than buried: a file where half the rows
 * had no price is a file worth looking at again, and a silent import of the
 * other half is how a menu ends up missing things nobody notices for a week.
 */
function said(
  added: number,
  changed: number,
  sections: number,
  skipped: number,
  choices = 0
): string {
  return (
    `${added} new, ${changed} updated, ${sections} section${sections === 1 ? "" : "s"}` +
    (choices > 0 ? `, ${choices} choice${choices === 1 ? "" : "s"} to pick from` : "") +
    (skipped > 0
      ? `. ${skipped} row${skipped === 1 ? " was" : "s were"} left out for having no ` +
        "price: an export writes \"Out of stock\" where the price goes, and a " +
        "product with no price is not one anybody can order."
      : ".")
  );
}

/**
 * A catalogue put into one restaurant, safely to run again.
 *
 * What is already there by name keeps its id, its photograph and anything
 * changed by hand; what comes in is the price, the section and whether the
 * shop has it. Nothing is deleted, because a shorter file is a shorter file
 * and not an instruction to empty a menu.
 */
async function putCatalogue(
  shopId: string,
  products: ImportedProduct[]
): Promise<{
  added: number;
  changed: number;
  sections: number;
  /** How many choices were hung off the dishes, for the line it reports. */
  choices: number;
  error: string;
}> {
  // The shelves, by name. Everything already there keeps its id so that
  // anything filed under it stays filed under it.
  const wantedSections = [
    ...new Set(products.flatMap((one) => (one.shelves.length > 0 ? one.shelves : [one.category]))),
  ].filter(Boolean);
  const { data: sections } = await db()
    .from("menu_categories")
    .select("id, name")
    .eq("restaurant_id", shopId);
  const sectionId = new Map(
    ((sections ?? []) as { id: string; name: string }[]).map((one) => [one.name, one.id])
  );

  const newSections = wantedSections.filter((name) => !sectionId.has(name));
  if (newSections.length > 0) {
    const { data: made } = await db()
      .from("menu_categories")
      .insert(
        newSections.map((name, index) => ({
          restaurant_id: shopId,
          name,
          sort_order: sectionId.size + index,
        }))
      )
      .select("id, name");
    for (const one of ((made ?? []) as { id: string; name: string }[])) {
      sectionId.set(one.name, one.id);
    }
  }

  // What is already on the shelf, so running this again changes prices
  // rather than making a second copy of everything.
  //
  // Matched on the name and the section together, because one kitchen sells
  // the same dish as a plate and as a sharing tray at five times the price,
  // and by name alone the second one overwrites the first. Where a name
  // appears only once in the whole shop the section is not asked for, so a
  // catalogue imported before this, or one whose sections have been tidied
  // by hand since, still matches itself rather than arriving twice.
  const { data: already } = await db()
    .from("menu_items")
    .select("id, name, category_id")
    .eq("restaurant_id", shopId);
  const rowsThere = (already ?? []) as {
    id: string;
    name: string;
    category_id: string | null;
  }[];

  const byNameAndSection = new Map(
    rowsThere.map((one) => [`${one.name.toLowerCase()}|${one.category_id ?? ""}`, one.id])
  );
  const timesNamed = new Map<string, number>();
  for (const one of rowsThere) {
    const name = one.name.toLowerCase();
    timesNamed.set(name, (timesNamed.get(name) ?? 0) + 1);
  }
  const byName = new Map(
    rowsThere
      .filter((one) => timesNamed.get(one.name.toLowerCase()) === 1)
      .map((one) => [one.name.toLowerCase(), one.id])
  );

  const idOf = (name: string, categoryId: string | null): string | undefined =>
    byNameAndSection.get(`${name.toLowerCase()}|${categoryId ?? ""}`) ??
    byName.get(name.toLowerCase());

  const rows = products.map((one, index) => ({
    restaurant_id: shopId,
    category_id: one.category ? (sectionId.get(one.category) ?? null) : null,
    name: one.name,
    price_food: one.price,
    // What the menu says it is. Only ever written on the way in, so anything
    // rewritten by hand afterwards survives the next import.
    description: one.description,
    // The picture the export carried, so the shelf is not two thousand grey
    // boxes on the first day. Photographs uploaded later replace it.
    image_url: one.imageUrl,
    image_file: one.imageFile,
    shelves: shelfText(one.shelves),
    brand: one.brand,
    // What the shop says it has. Anything not plainly in stock is off the
    // shelf rather than something somebody orders and then has to be rung
    // about, and a later import puts it back the moment it returns.
    available: one.available,
    sort_order: index,
  }));

  // The kitchen's questions, kept beside the rows so they can be written once
  // the dishes have ids.
  const askedOn = new Map(rows.map((row, index) => [row, products[index].options]));

  // In chunks, because a single insert of two thousand rows is one request
  // that either works or loses the lot, and this way a failure says which
  // part of the file it got to.
  let added = 0;
  let changed = 0;
  const SIZE = 200;

  // Which dish each row became, so its options can be hung off it.
  const landedOn = new Map<(typeof rows)[number], string>();

  for (let at = 0; at < rows.length; at += SIZE) {
    const chunk = rows.slice(at, at + SIZE);
    const fresh = chunk.filter((row) => idOf(row.name, row.category_id) === undefined);
    const known = chunk.filter((row) => idOf(row.name, row.category_id) !== undefined);
    for (const row of known) landedOn.set(row, idOf(row.name, row.category_id)!);

    if (fresh.length > 0) {
      const { data: made, error } = await db()
        .from("menu_items")
        .insert(fresh)
        .select("id, name, category_id");
      if (error) {
        return {
          added,
          changed,
          sections: wantedSections.length,
          choices: 0,
          error: `${error.message}. Nothing after ${chunk[0].name} went in.`,
        };
      }
      // Matched back by name and section, which is the pair that told them
      // apart going in.
      const fromInsert = new Map(
        ((made ?? []) as { id: string; name: string; category_id: string | null }[]).map(
          (one) => [`${one.name.toLowerCase()}|${one.category_id ?? ""}`, one.id]
        )
      );
      for (const row of fresh) {
        const id = fromInsert.get(`${row.name.toLowerCase()}|${row.category_id ?? ""}`);
        if (id) landedOn.set(row, id);
      }
      added += fresh.length;
    }

    // What is already there, in one request rather than one each. A second
    // import used to be two thousand round trips, which is not a slow import,
    // it is one that never finishes.
    //
    // Only the columns named here are written, so a photograph uploaded
    // afterwards and anything typed in by hand survive being re-imported.
    if (known.length > 0) {
      const { error } = await db()
        .from("menu_items")
        .upsert(
          known.map((row) => ({
            id: landedOn.get(row)!,
            restaurant_id: row.restaurant_id,
            name: row.name,
            price_food: row.price_food,
            category_id: row.category_id,
            brand: row.brand,
            image_file: row.image_file,
            shelves: row.shelves,
            available: row.available,
          })),
          { onConflict: "id" }
        );
      if (error) {
        return {
          added,
          changed,
          sections: wantedSections.length,
          choices: 0,
          error: `${error.message}. Nothing after ${chunk[0].name} was touched.`,
        };
      }
      changed += known.length;
    }
  }

  const picks = await putOptions(rows, askedOn, landedOn);
  if (picks.error !== "") {
    return { added, changed, sections: wantedSections.length, choices: 0, error: picks.error };
  }

  return {
    added,
    changed,
    sections: wantedSections.length,
    choices: picks.choices,
    error: "",
  };
}

/**
 * The questions a dish asks, written under the dishes that have just landed.
 *
 * A restaurant export carries them and the shop cannot sell without them: a
 * burrito bowl with no rice choice is a dish nobody can order the way they
 * want it, and a spice level nobody was asked is an argument at the door.
 *
 * Only ever for a dish that has none. A second import must not wipe the
 * groups somebody tidied by hand, and re-running this is how a price list is
 * kept up to date, so it has to be safe to run every week.
 */
async function putOptions(
  rows: { name: string; category_id: string | null }[],
  askedOn: Map<(typeof rows)[number], ImportedGroup[]>,
  landedOn: Map<(typeof rows)[number], string>
): Promise<{ choices: number; error: string }> {
  const wanted = rows
    .map((row) => ({ id: landedOn.get(row), groups: askedOn.get(row) ?? [] }))
    .filter((one): one is { id: string; groups: ImportedGroup[] } =>
      Boolean(one.id) && one.groups.length > 0
    );
  if (wanted.length === 0) return { choices: 0, error: "" };

  const { data: existing } = await db()
    .from("item_option_groups")
    .select("menu_item_id")
    .in("menu_item_id", wanted.map((one) => one.id));
  const answered = new Set(
    ((existing ?? []) as { menu_item_id: string }[]).map((one) => one.menu_item_id)
  );

  const fresh = wanted.filter((one) => !answered.has(one.id));
  if (fresh.length === 0) return { choices: 0, error: "" };

  const groupRows = fresh.flatMap((one) =>
    one.groups.map((group, index) => ({
      menu_item_id: one.id,
      name: group.name,
      required: group.required,
      max_select: group.max,
      sort_order: index,
    }))
  );

  const { data: madeGroups, error: groupError } = await db()
    .from("item_option_groups")
    .insert(groupRows)
    .select("id, menu_item_id, name");
  if (groupError) {
    return { choices: 0, error: `The dishes went in, but their choices did not: ${groupError.message}` };
  }

  const groupId = new Map(
    ((madeGroups ?? []) as { id: string; menu_item_id: string; name: string }[]).map((one) => [
      `${one.menu_item_id}|${one.name}`,
      one.id,
    ])
  );

  const choiceRows = fresh.flatMap((one) =>
    one.groups.flatMap((group) => {
      const id = groupId.get(`${one.id}|${group.name}`);
      if (!id) return [];
      return group.choices.map((choice, index) => ({
        group_id: id,
        name: choice.name,
        price_delta: choice.price,
        available: choice.available,
        sort_order: index,
      }));
    })
  );
  if (choiceRows.length === 0) return { choices: 0, error: "" };

  // In chunks: a menu of sixty dishes carries fifteen hundred choices, which
  // is not one request anybody should bet the import on.
  const SIZE = 500;
  for (let at = 0; at < choiceRows.length; at += SIZE) {
    const { error } = await db()
      .from("item_options")
      .insert(choiceRows.slice(at, at + SIZE));
    if (error) {
      return { choices: 0, error: `The dishes went in, but their choices did not: ${error.message}` };
    }
  }

  return { choices: choiceRows.length, error: "" };
}

/**
 * Shelves nothing is on any more.
 *
 * An import makes a shelf for every collection the file names, and the next
 * file, or a hand edit, leaves some of them standing there empty. They are
 * only ever deleted when nothing is on them and nothing is filed under them,
 * which is checked here rather than trusted from the form: a page can be
 * stale by the time a button is pressed, and a shelf deleted out from under
 * two hundred products is a filing job nobody wants.
 */
export async function deleteEmptyShelves(form: FormData): Promise<void> {
  await assertAdmin();

  const asked = new Set(form.getAll("shelf_id").map(String).filter(Boolean));
  if (asked.size === 0) return;

  // Which counter's shelves are being tidied. Read off the form, because
  // asking skincare about a pharmacy shelf finds nothing and the button
  // would quietly do nothing at all.
  const kind = COUNTERS[String(form.get("kind") ?? "").trim()]
    ? String(form.get("kind")).trim()
    : "skincare";

  const empty = (await counterShelves(COUNTERS[kind]))
    .filter((one) => one.items === 0 && one.filed === 0)
    .map((one) => one.id)
    .filter((id) => asked.has(id));

  if (empty.length > 0) {
    await db().from("menu_categories").delete().in("id", empty);
  }

  revalidatePath("/admin", "layout");
  revalidatePath(COUNTERS[kind].href);
}

/**
 * The skincare settings, saved without taking the page down.
 *
 * The general settings action throws when the database has not got a column
 * yet, and a throw from a server action is the error boundary: a yellow
 * exclamation mark and a minified React number where the sentence explaining
 * what to do should be. These columns are the newest in the shop, so this is
 * exactly the form where that happens, and it hands back what went wrong
 * instead of losing it.
 */
export async function saveSkincare(
  _prev: { done: string; error: string },
  form: FormData
): Promise<{ done: string; error: string }> {
  await assertAdmin();

  /*
   * Which counter is being saved, read off the form rather than assumed.
   *
   * This was skincare's form alone and then the pharmacy arrived wanting
   * the identical eight fields with a different prefix. Two copies of the
   * dropped-column dance below would have been two places to fix it the
   * next time a column is added, so the form says which counter it is and
   * the rest of this is unchanged.
   */
  /*
   * Which settings are being saved, and which fields they are.
   *
   * A counter has eight of them and the laundry has four, which are not
   * the same four. Falling back to skincare on anything unrecognised was
   * about to mean that saving the laundry form turned the skincare shelf
   * off, so the shape is looked up rather than assumed and an unknown one
   * saves nothing at all.
   */
  const asked = String(form.get("kind") ?? "").trim();
  const SHAPES: Record<string, { fields: string[]; path: string }> = {
    laundry: {
      fields: [
        "laundry_on",
        "laundry_markup",
        "laundry_minimum",
        "laundry_note",
        "laundry_days",
        "laundry_other_day",
        "laundry_window",
        "laundry_back",
      ],
      path: "/pau-laundry",
    },
    ...Object.fromEntries(
      Object.values(COUNTERS).map((counter) => [
        counter.kind,
        {
          fields: [
            `${counter.kind}_on`,
            `${counter.kind}_fee`,
            `${counter.kind}_day`,
            `${counter.kind}_cut_off`,
            `${counter.kind}_window`,
            `${counter.kind}_blurb`,
            `${counter.kind}_bands`,
            `${counter.kind}_promise`,
          ],
          path: counter.href,
        },
      ])
    ),
  };

  const shape = SHAPES[asked] ?? SHAPES.skincare;
  const fields = shape.fields;

  const patch: Record<string, string> = {};
  for (const field of fields) {
    const value = form.get(field);
    if (value !== null) patch[field] = String(value).trim();
  }

  /*
   * A row of tick boxes is a list, and the column is one string.
   *
   * Saved as one field per box there would be seven columns for a
   * question that is "which days", so the ticks come back under one name
   * and are joined here. A form that offered the boxes and saved nothing
   * is worse than one that never offered them.
   *
   * Written even when nothing is ticked, because an unticked row is an
   * answer: it empties the setting, and reading it falls back to Monday
   * and Thursday, which is what the page beside the boxes promises. Only
   * the laundry form carries this field, so nothing else can reach it.
   */
  if (fields.includes("laundry_days")) {
    patch.laundry_days = form
      .getAll("laundry_day")
      .map((one) => String(one).trim())
      .filter((one) => /^[0-6]$/.test(one))
      .join(",");
  }
  if (Object.keys(patch).length === 0) return { done: "", error: "" };

  const write = (fields: Record<string, string>) =>
    db()
      .from("settings")
      .update({ ...fields, updated_at: new Date().toISOString() })
      .eq("id", true);

  let { error } = await write(patch);

  // One column the database has not been given yet rejects the whole update,
  // so the day and the cut off would fail to save because of a ladder added
  // later. The unknown one is dropped and the rest saved, and what did not
  // save is said plainly rather than guessed at.
  const missing: string[] = [];
  while (error && missing.length < fields.length) {
    const named = fields.find((field) => field in patch && error!.message.includes(field));
    if (!named) break;
    missing.push(named);
    delete patch[named];
    if (Object.keys(patch).length === 0) break;
    ({ error } = await write(patch));
  }

  revalidatePath("/admin", "layout");
  revalidatePath(shape.path);
  revalidatePath("/", "layout");

  if (error) {
    return {
      done: "",
      error: `Could not save that: ${error.message}. If it names a column, run supabase/update.sql in Supabase.`,
    };
  }
  if (missing.length > 0) {
    return {
      done: "",
      error:
        `Saved everything except ${missing.join(", ")}: the database has not got ` +
        "that column yet. Run supabase/update.sql in Supabase and save again.",
    };
  }
  return { done: "Saved.", error: "" };
}

/**
 * A photograph for one printing service.
 *
 * The catalogue is two hundred things and the pictures arrive one at a
 * time, taken as the shop actually prints them. So this is one upload at
 * one slug rather than an import: there is no file anybody could hand
 * over that would fill it in, because the photographs do not exist yet.
 *
 * The supplier's own pictures were deliberately left out of the
 * catalogue. They are theirs, and a shelf of somebody else's photographs
 * is a shelf that goes blank the day they take them down.
 */
export async function savePrintPhoto(
  _prev: { done: string; error: string },
  form: FormData
): Promise<{ done: string; error: string }> {
  await assertAdmin();

  const slug = String(form.get("slug") ?? "").trim();
  if (slug === "") return { done: "", error: "No item named." };

  let url = String(form.get("url") ?? "").trim();
  try {
    url = (await uploadImage(fileFrom(form, "photo"), "printing")) ?? url;
  } catch (problem) {
    return { done: "", error: (problem as Error).message };
  }
  if (url === "") return { done: "", error: "Choose a picture, or paste a link." };

  const { error } = await db()
    .from("print_photos")
    .upsert({ slug, url, updated_at: new Date().toISOString() }, { onConflict: "slug" });
  if (error) {
    return {
      done: "",
      error: `${error.message}. If it names a table, run supabase/update.sql in Supabase.`,
    };
  }

  updateTag("print-photos");
  revalidatePath("/admin/printing");
  revalidatePath("/pau-project-printing");
  return { done: "Saved.", error: "" };
}

/**
 * A catalogue into an ordinary restaurant.
 *
 * The same import the skincare shelf uses, pointed at a menu instead. Two
 * hundred products from a market is not something anybody types in either,
 * and the difference between a shelf and a menu is which restaurant row they
 * are filed under, not how they arrive.
 */
export async function importCatalogue(
  _prev: { done: string; error: string },
  form: FormData
): Promise<{ done: string; error: string }> {
  await assertAdmin();

  const shopId = String(form.get("restaurant_id") ?? "");
  if (shopId === "") return { done: "", error: "No restaurant to put it in." };

  const file = form.get("csv");
  const text =
    file instanceof File && file.size > 0
      ? await file.text()
      : String(form.get("pasted") ?? "");

  const { products, skipped } = parseCatalogue(text);
  if (products.length === 0) {
    return {
      done: "",
      error:
        "Nothing to import. It wants a name and a price on every row, and a " +
        "header naming the columns: category, name, price, image_url.",
    };
  }

  const { added, changed, sections, choices, error } = await putCatalogue(shopId, products);
  if (error !== "") return { done: `${added} in, then it stopped.`, error };

  revalidatePath("/admin", "layout");
  updateTag("menu");
  revalidatePath("/", "layout");

  return { done: said(added, changed, sections, skipped, choices), error: "" };
}

/**
 * Who a customer belongs to, set by hand.
 *
 * The order path writes this once, on a first order, and never touches it
 * again: that is what makes a promoter's commission lifetime, and it is why
 * nothing else in the shop is allowed to change it. This is the deliberate
 * exception, for the customers who ordered before the question was asked and
 * whose promoter everybody already knows.
 *
 * Moving somebody moves every order they have ever placed, so it is a
 * decision about money rather than a tidy-up.
 */
export async function setCustomerPromoter(form: FormData): Promise<void> {
  await assertAdmin();

  const phone = normalisePhone(String(form.get("phone") ?? ""));
  if (!phone) return;

  const code = String(form.get("promoter_code") ?? "").trim();

  /*
   * A person, or a channel, which are two different answers.
   *
   * A promoter is somebody who gets paid and the code is the key to that:
   * the customer carries it for life and a payout is filed under it. A
   * channel is where they were standing when they saw us, and ChatGPT is
   * one of those. Saying somebody came through ChatGPT must never put a
   * code on them, because a code is a claim on money.
   *
   * Channels carry a prefix a promoter's code cannot have, since codes are
   * letters and numbers and this one has a colon in it.
   */
  if (code.startsWith("c:")) {
    await db()
      .from("customers")
      .update({ came_from: tidyChannel(code.slice(2)), promoter_code: null })
      .eq("phone", phone);
    revalidatePath("/admin", "layout");
    return;
  }

  // Nobody is a real answer, and a code that is not a promoter is not.
  const belongs = code !== "" && (await realPromoter(code)) ? code : null;

  await db().from("customers").update({ promoter_code: belongs }).eq("phone", phone);

  revalidatePath("/admin", "layout");
}

/**
 * A promoter's code, changed without losing who they brought.
 *
 * The code is the key: a customer carries it for life, an order carries it,
 * a payout is filed under it. The database moves all of that itself, so this
 * is one update, but it is still the one thing on that page that can break
 * somebody's earnings, which is why it is its own form and says what it is
 * about to do.
 *
 * Their sign-in changes with it, so whoever renames them has to send them
 * their details again.
 */
export async function renamePromoter(
  _prev: { done: string; error: string },
  form: FormData
): Promise<{ done: string; error: string }> {
  await assertAdmin();

  const from = String(form.get("code") ?? "").trim();
  const to = String(form.get("new_code") ?? "").trim().toUpperCase();
  if (from === "" || to === "") return { done: "", error: "" };
  if (from === to) return { done: "", error: "That is the code they already have." };

  // Letters and numbers, because it is typed into a sign-in box by somebody
  // reading it off a WhatsApp message.
  if (!/^[A-Z0-9]{2,20}$/.test(to)) {
    return {
      done: "",
      error: "A code is 2 to 20 letters or numbers, with nothing else in it.",
    };
  }

  const { data: taken } = await db()
    .from("promoters")
    .select("code")
    .eq("code", to)
    .maybeSingle();
  if (taken) return { done: "", error: `${to} belongs to somebody else already.` };

  const { error } = await db().from("promoters").update({ code: to }).eq("code", from);
  if (error) {
    return {
      done: "",
      error:
        `Could not rename that: ${error.message}. If it mentions a constraint or a key, ` +
        "run supabase/update.sql in Supabase and try again.",
    };
  }

  revalidatePath("/admin", "layout");
  revalidatePath("/promoter");

  return {
    done: `${from} is now ${to}. Everyone they brought came with it. Send them their details again, because their sign-in changed.`,
    error: "",
  };
}

/**
 * A photograph of a parcel, taken at the counter or at the door.
 *
 * Five seconds each end kills the argument about whether it arrived damaged,
 * which is the one argument this service cannot win without evidence. Only
 * ever on a parcel: nobody photographs a bag of jollof, and offering it on
 * every order would bury the button that matters.
 */
export async function addParcelPhoto(
  _prev: { done: string; error: string },
  form: FormData
): Promise<{ done: string; error: string }> {
  await assertAdmin();

  const orderId = String(form.get("order_id") ?? "").trim();
  const kind = String(form.get("kind") ?? "");
  if (!orderId || (kind !== "collected" && kind !== "handed")) {
    return { done: "", error: "Could not tell which parcel that was for." };
  }

  // Only on a parcel, checked here rather than trusted from the form.
  const { data: order } = await db()
    .from("orders")
    .select("parcel_route")
    .eq("id", orderId)
    .maybeSingle();
  if (!order?.parcel_route) {
    return { done: "", error: "That order is not a parcel." };
  }

  let url: string | null = null;
  try {
    url = await uploadImage(fileFrom(form, "photo"), "parcels");
  } catch (problem) {
    return { done: "", error: (problem as Error).message };
  }
  if (!url) {
    return { done: "", error: "Pick a photograph. Under five megabytes, and an image." };
  }

  const { error } = await db().from("parcel_photos").insert({
    order_id: orderId,
    kind,
    url,
    note: String(form.get("note") ?? "").trim(),
  });
  if (error) return { done: "", error: `Could not save it: ${error.message}` };

  revalidatePath("/admin", "layout");
  revalidatePath(`/o/${orderId}`);
  return { done: "Saved ✓", error: "" };
}

/** Removes one photograph. The wrong bag photographed is worse than none. */
export async function removeParcelPhoto(form: FormData): Promise<void> {
  await assertAdmin();
  const id = String(form.get("photo_id") ?? "").trim();
  if (!id) return;

  const { data: photo } = await db()
    .from("parcel_photos")
    .select("order_id")
    .eq("id", id)
    .maybeSingle();

  await db().from("parcel_photos").delete().eq("id", id);

  revalidatePath("/admin", "layout");
  if (photo?.order_id) revalidatePath(`/o/${photo.order_id as string}`);
}

/**
 * The day a parcel actually goes, and when it has to be paid for by.
 *
 * A parcel is its own trip, so the sender asks for a day and the shop says
 * whether that day works. Until somebody agrees it here the order says the
 * day is not agreed yet, rather than promising the day it was placed.
 */
export async function agreeParcelDay(
  _prev: { done: string; error: string },
  form: FormData
): Promise<{ done: string; error: string }> {
  await assertAdmin();

  const orderId = String(form.get("order_id") ?? "").trim();
  const day = String(form.get("run_date") ?? "").trim();
  const time = String(form.get("cut_off_time") ?? "").trim();
  if (!orderId || !/^\d{4}-\d{2}-\d{2}$/.test(day)) {
    return { done: "", error: "Pick the day it goes." };
  }

  const { data: order } = await db()
    .from("orders")
    .select("batch_id, parcel_route")
    .eq("id", orderId)
    .maybeSingle();
  if (!order?.parcel_route) return { done: "", error: "That order is not a parcel." };

  const [hour, minute] = /^\d{2}:\d{2}$/.test(time)
    ? time.split(":").map(Number)
    : [23, 59];

  // Already going that day, on that route. One drive is one trip, so this
  // parcel joins it rather than standing up a second car to the same place on
  // the same day: agreeing three Saturday parcels used to make three trips,
  // three rows in the week and three stages to move for one journey.
  //
  // Only a trip nothing has happened to yet. Once a car has been out and
  // collected, putting another bag on it says it collected something it never
  // saw.
  const joined = await tripAlreadyGoing(
    day,
    String(order.parcel_route),
    String(order.batch_id)
  );

  if (joined) {
    const { error: moveError } = await db()
      .from("orders")
      .update({ batch_id: joined })
      .eq("id", orderId);
    if (moveError) {
      return { done: "", error: `Could not add it to that trip: ${moveError.message}` };
    }
    // The trip it came from was only ever for this one parcel.
    await db().from("batches").delete().eq("id", order.batch_id as string);

    revalidatePath("/admin", "layout");
    revalidatePath(`/o/${orderId}`);
    return { done: "Added to that day's trip ✓", error: "" };
  }

  const { error } = await db()
    .from("batches")
    .update({
      run_date: day,
      cut_off_at: lagosInstant(day, hour, minute),
      // Set is what says a day has been agreed. Empty is what the order page
      // reads as "waiting on a date".
      deliver_at: lagosInstant(day, 12, 0),
    })
    .eq("id", order.batch_id as string);
  if (error) return { done: "", error: `Could not set that: ${error.message}` };

  revalidatePath("/admin", "layout");
  revalidatePath(`/o/${orderId}`);
  return { done: "Agreed ✓", error: "" };
}

/**
 * A parcel trip already going that day on that route, if there is one.
 *
 * Matched on the route rather than on the window text, because the text is
 * only ever written from the route and one of them could be edited by hand.
 * Nothing that has already been out: a car that has collected cannot collect
 * something it was never shown.
 */
async function tripAlreadyGoing(
  day: string,
  route: string,
  notThisOne: string
): Promise<string | null> {
  const { data: trips } = await db()
    .from("batches")
    .select("id, stage")
    .eq("kind", "parcel")
    .eq("run_date", day)
    .not("deliver_at", "is", null)
    .in("stage", ["ordering", "closed"]);

  const candidates = ((trips ?? []) as { id: string; stage: string }[])
    .map((one) => one.id)
    .filter((id) => id !== notThisOne);
  if (candidates.length === 0) return null;

  const { data: onThem } = await db()
    .from("orders")
    .select("batch_id, parcel_route, status")
    .in("batch_id", candidates)
    .not("status", "in", NOT_ORDERS_SQL);

  const match = ((onThem ?? []) as { batch_id: string; parcel_route: string | null }[]).find(
    (one) => one.parcel_route === route
  );
  return match?.batch_id ?? null;
}

export type EmailState = {
  error: string | null;
  /** What was sent, and to how many people, for the line after a send. */
  sent: { to: number; cc: number; bcc: number; files: number } | null;
};

/**
 * One email, written in admin and sent to whoever it names.
 *
 * Every other email in this shop goes to us. This one goes out: a letter to a
 * parent, a quote to a hall, an invoice with the PDF attached. The HTML is
 * written in the box and sent as it stands, because anything cleverer would
 * mean a template language to learn and a preview that lies.
 *
 * The from address is picked from the shop's own, and checked against the
 * domain this deployment is verified for: hello@ most days, orders@ on an
 * invoice, privacy@ when somebody asks what we hold on them. Off that
 * domain it is refused rather than sent, because an unverified sender
 * bounces or lands in spam and the sender is the one part of an email that
 * cannot be guessed at.
 */
export async function sendEmail(
  _previous: EmailState,
  form: FormData
): Promise<EmailState> {
  await assertAdmin();

  const to = emailList(String(form.get("to") ?? ""));
  const cc = emailList(String(form.get("cc") ?? ""));
  // A copy nobody on the email can see. Ours, nearly always: a record of
  // what went out, filed without telling a parent who else read it.
  const bcc = emailList(String(form.get("bcc") ?? ""));
  const subject = String(form.get("subject") ?? "").trim();
  const html = String(form.get("html") ?? "").trim();
  const replyTo = emailList(String(form.get("reply_to") ?? ""))[0] ?? "";

  // Which of the shop's own addresses it goes out as. Most days hello@,
  // and now and then orders@ or privacy@, which is the difference between
  // an answer that looks like it came from the right desk and one that
  // does not. Only ever on the verified domain: anything else bounces.
  const from = fromAs(String(form.get("from_as") ?? ""));
  if (from === null) {
    return {
      error:
        `That is not one of our addresses. It has to be on ${fromParts().domain}, ` +
        "because that is the domain Resend has verified.",
      sent: null,
    };
  }

  if (to.length === 0) {
    return { error: "Put at least one address in To. One per line, or separated by commas.", sent: null };
  }
  if (subject === "") return { error: "An email with no subject is one nobody opens.", sent: null };
  if (html === "") return { error: "There is nothing in the message.", sent: null };

  // Resend takes fifty addresses in one go, and a list longer than that is a
  // mailing list rather than an email.
  if (to.length + cc.length + bcc.length > 50) {
    return {
      error: `That is ${to.length + cc.length + bcc.length} addresses. Fifty is the most one email can carry.`,
      sent: null,
    };
  }

  const attachments: Attachment[] = [];
  let weight = 0;
  for (const one of form.getAll("files")) {
    if (!(one instanceof File) || one.size === 0) continue;
    weight += one.size;
    if (weight > ATTACHMENT_LIMIT) {
      return {
        error: `Those attachments come to more than ${Math.round(
          ATTACHMENT_LIMIT / (1024 * 1024)
        )}MB together, which is more than an email will carry. Send the big one as a link.`,
        sent: null,
      };
    }
    attachments.push({
      filename: one.name || "attachment.pdf",
      content: Buffer.from(await one.arrayBuffer()).toString("base64"),
    });
  }

  const result = await sendOneEmail({
    to,
    cc,
    bcc,
    from,
    subject,
    html,
    text: wordsFrom(html),
    attachments,
    replyTo,
  });

  if (!result.ok) return { error: result.why, sent: null };

  return {
    error: null,
    sent: { to: to.length, cc: cc.length, bcc: bcc.length, files: attachments.length },
  };
}

export type BulkState = { error: string | null; done: string | null };

/**
 * The same thing to several orders at once.
 *
 * Marking eight orders paid one at a time is eight page loads, and on a
 * Saturday morning with the bank app open beside this it is the slowest
 * part of the job. The two that can honestly be done in bulk are done in
 * bulk: money that has landed, and food that is moving to another car.
 *
 * Messaging is not one of them. A WhatsApp message is opened by hand, one
 * person at a time, so a button here that claimed to have sent eight would
 * be a button that sent none. The page offers the links instead.
 */
export async function doManyOrders(
  _previous: BulkState,
  form: FormData
): Promise<BulkState> {
  await assertAdmin();

  const ids = form.getAll("id").map(String).filter(Boolean);
  const what = String(form.get("what") ?? "");
  if (ids.length === 0) return { error: "Nothing was ticked.", done: null };

  const many = `${ids.length} order${ids.length === 1 ? "" : "s"}`;

  if (what === "paid") {
    const { error } = await db()
      .from("orders")
      .update({ status: "paid", paid_at: new Date().toISOString() })
      .in("id", ids)
      .eq("status", "pending");
    if (error) return { error: error.message, done: null };
    await openCarsForPaid(ids);

    // What each one was actually charged, so an order edited afterwards can
    // still say who owes whom. One at a time because each total is its own
    // sum, and never allowed to fail the thing above it.
    for (const id of ids) {
      void db()
        .from("orders")
        .update({ charged: await orderTotal(id) })
        .eq("id", id)
        .then(() => undefined, () => undefined);
    }

    revalidatePath("/admin", "layout");
    return { error: null, done: `${many} marked paid.` };
  }

  /*
   * Several bags handed over at once.
   *
   * The same rule as one: only an order that was paid for can be delivered,
   * because an unpaid one never travelled, and the runs they were on follow
   * afterwards. Ticking every order on a run and pressing this finishes the
   * run, which is the point of being able to do it from here.
   */
  if (what === "delivered") {
    const { data, error } = await db()
      .from("orders")
      .update({ status: "delivered", done_at: handedOverAt(form) })
      .in("id", ids)
      .eq("status", "paid")
      .select("id, batch_id");
    if (error) return { error: error.message, done: null };

    const moved = (data ?? []) as { id: string; batch_id: string | null }[];
    if (moved.length === 0) {
      return {
        error: "None of those were paid for, so none of them could go out.",
        done: null,
      };
    }

    void tellDelivered(moved.map((one) => one.id));
    await followRuns(moved.map((one) => one.batch_id));

    revalidatePath("/admin", "layout");
    revalidatePath("/orders");
    revalidatePath("/o", "layout");
    // Said as what happened rather than as what was ticked: ticking eight
    // and delivering six is a thing somebody needs to know about.
    const went = `${moved.length} order${moved.length === 1 ? "" : "s"}`;
    return {
      error:
        moved.length < ids.length
          ? `${ids.length - moved.length} were not paid for and stayed put.`
          : null,
      done: `${went} marked delivered.`,
    };
  }

  if (what === "move") {
    const batchId = String(form.get("batch_id") ?? "");
    if (batchId === "") return { error: "Pick a run to move them to.", done: null };

    // One at a time, through the same door a single move goes through, so a
    // run that cannot carry one of them says so rather than silently taking
    // it. Whatever would not go is named.
    const stuck: string[] = [];
    for (const id of ids) {
      const moved = await moveOrder(id, batchId).catch(() => false);
      if (!moved) stuck.push(id);
    }

    revalidatePath("/admin", "layout");
    if (stuck.length === ids.length) {
      return { error: "None of them could move to that run.", done: null };
    }
    return {
      error: stuck.length > 0 ? `${stuck.length} could not move and stayed put.` : null,
      done: `${ids.length - stuck.length} moved.`,
    };
  }

  return { error: "That is not something this can do.", done: null };
}

/**
 * Answering somebody who asked to promote the shop.
 *
 * Approving writes a promoters row and marks the application approved; the
 * two are kept apart so an application is a record of what was asked and
 * decided, not a half-made promoter. Declining keeps the row too, so next
 * term somebody can see who was turned down and why they might say yes now.
 *
 * The PIN and the link are not sent from here. They go out on WhatsApp like
 * every other message this shop sends, from the promoters page, by hand.
 */
export async function decideApplication(form: FormData): Promise<void> {
  await assertAdmin();

  const id = String(form.get("id") ?? "");
  const yes = String(form.get("decision") ?? "") === "approve";
  if (id === "") return;

  const { data } = await db()
    .from("promoter_applications")
    .select("name, phone, status")
    .eq("id", id)
    .maybeSingle();
  const asked = data as { name: string; phone: string; status: string } | null;
  if (!asked || asked.status !== "new") return;

  let code = "";

  if (yes) {
    const { data: already } = await db().from("promoters").select("code");
    const taken = ((already ?? []) as { code: string }[]).map((one) =>
      one.code.toLowerCase()
    );
    code = codeFrom(asked.name, taken);

    const { error } = await db()
      .from("promoters")
      .insert({
        code: code.toUpperCase(),
        handle: code,
        name: asked.name,
        phone: asked.phone,
        rate: await typicalRate(),
        active: true,
        pin: String(Math.floor(1000 + Math.random() * 9000)),
        bank_name: "",
        bank_account_name: "",
        bank_account_number: "",
      });
    // A code that collided in the moment between reading and writing leaves
    // the application alone rather than marking it answered.
    if (error) return;
  }

  await db()
    .from("promoter_applications")
    .update({
      status: yes ? "approved" : "declined",
      code: code.toUpperCase(),
      decided_at: new Date().toISOString(),
    })
    .eq("id", id);

  revalidatePath("/admin", "layout");
}

/**
 * How somebody actually paid, corrected.
 *
 * This was read-only on the order, on the reasoning that it is what they
 * picked at checkout and that is a fact. It is a fact about what they
 * picked, which is not the same as what happened: somebody taps card link
 * by mistake, pays into the account like everybody else, and the receipt
 * goes out saying card. The money is in the bank either way and the only
 * wrong thing is the word on the order.
 *
 * It moves the customer's saved answer with it. That answer exists to fill
 * in their next checkout, so leaving it on the one they got wrong is
 * leaving the same mistake loaded for next time.
 */
export async function setOrderPayment(form: FormData): Promise<void> {
  await assertAdmin();

  const orderId = String(form.get("order_id") ?? "");
  const method = String(form.get("payment_method") ?? "") === "card" ? "card" : "transfer";
  if (orderId === "") return;

  const { data: row } = await db()
    .from("orders")
    .update({
      payment_method: method,
      // A transfer has no card link, and one left lying on the order is a
      // link somebody could still pay a second time.
      ...(method === "transfer" ? { payment_link: null, pay_currency: "" } : {}),
    })
    .eq("id", orderId)
    .select("customer_phone")
    .maybeSingle();

  const phone = String((row as { customer_phone?: string })?.customer_phone ?? "");
  if (phone !== "") {
    await db().from("customers").update({ payment_method: method }).eq("phone", phone);
  }

  revalidatePath("/admin", "layout");
  revalidatePath("/o", "layout");
  revalidatePath("/orders");
}

/**
 * When it actually happened, as against when it was typed in.
 *
 * Both times are stamped at the moment somebody presses something, which
 * is right nearly always and wrong exactly when it matters. An order taken
 * at the gate at twenty past, paid for by transfer two minutes later and
 * written up on the website at six, arrives in the books as a six o'clock
 * order paid at six: the receipt is wrong, the day's takings are an hour
 * out, and the one honest record of the evening is somebody's memory.
 *
 * A payment before the order is allowed on purpose, since that is an
 * ordinary evening here rather than a mistake, and the story panel says so
 * rather than hiding it.
 *
 * Neither box can change whether an order is paid. That is what marking it
 * paid and refunding it are for, and a time field must not be able to turn
 * an unpaid order into a paid one by accident.
 */
export async function setOrderTimes(form: FormData): Promise<void> {
  await assertAdmin();

  const id = String(form.get("order_id"));
  if (id === "") return;

  // "2026-10-17T17:22" off a datetime-local box. Nigeria is a fixed UTC+1
  // with no daylight saving, so the offset is written straight on.
  const read = (field: string): Date | null => {
    const said = String(form.get(field) ?? "").trim();
    if (said === "") return null;
    const when = new Date(`${said}:00+01:00`);
    if (Number.isNaN(when.getTime())) return null;
    // Something that happens tomorrow is a typo.
    return when.getTime() > Date.now() + 60_000 ? null : when;
  };

  const ordered = read("ordered_at");
  const paid = read("paid_at");

  const { data: row } = await db()
    .from("orders")
    .select("paid_at")
    .eq("id", id)
    .maybeSingle();
  if (!row) return;

  const patch: Record<string, unknown> = {};
  if (ordered !== null) patch.created_at = ordered.toISOString();
  // Only ever a time on an order that is already paid.
  if (paid !== null && (row as { paid_at?: string | null }).paid_at) {
    patch.paid_at = paid.toISOString();
  }
  if (Object.keys(patch).length === 0) return;

  await db().from("orders").update(patch).eq("id", id);

  revalidatePath("/admin", "layout");
  revalidatePath("/o", "layout");
  revalidatePath("/orders");
}

/**
 * A basket somebody left, turned into a real order.
 *
 * The carts page could do two things about a cart: send a message about it,
 * or close it. Everything between those, agreeing it on WhatsApp and then
 * putting it through, was typed in by hand, and typing it by hand means
 * reading a sentence like "1x Shawarma" and deciding which of two counters
 * sold it. Two do, at ₦4,750 and ₦11,300, and the sentence does not say.
 *
 * So this rebuilds it from what the basket actually held, through the same
 * two paths a customer's own checkout uses: the food one with its options,
 * a counter basket through its own. The price is today's, not the price on
 * the day they filled it, which is the honest way round when a markup has
 * moved underneath them.
 *
 * It lands unpaid on purpose. Nobody has transferred anything yet, so it
 * goes on the list of orders waiting for money like any other, and the
 * message asking for it is a tap away on the order.
 */
export async function cartToOrder(form: FormData): Promise<void> {
  await assertAdmin();

  const cartId = String(form.get("cart_id") ?? "");
  const going = String(form.get("going") ?? "");
  if (cartId === "" || going === "") return;

  const { data } = await db().from("carts").select("*").eq("id", cartId).maybeSingle();
  const cart = data as SavedCart | null;
  if (!cart) redirect("/admin/carts?made=Could+not+find+that+cart.");

  const whole = cart.lines;
  if (!whole || whole.lines.length === 0) {
    redirect("/admin/carts?made=That+cart+did+not+keep+what+was+in+it.");
  }

  /*
   * Only the lines still ticked.
   *
   * Dropping one is the commonest thing that happens between a basket and
   * an order: they changed their mind, or the thing they picked is at a
   * counter the car you are about to send cannot reach. A Lekki line on a
   * car of its own is the usual one, and taking it out is exactly what
   * makes the rest of the order possible.
   *
   * Positions rather than ids, because the same thing can be in a basket
   * twice with different options and dropping "the Shawarma" would have to
   * guess which.
   */
  const keeping = new Set(
    form.getAll("keep").map((one) => Number(String(one))).filter(Number.isFinite)
  );
  const basket = {
    ...whole,
    lines: whole.lines.filter((_: unknown, at: number) => keeping.has(at)),
  } as typeof whole;

  if (basket.lines.length === 0) {
    redirect("/admin/carts?made=Nothing+was+left+ticked.");
  }

  // Where it goes: a run still taking orders, or a car of its own, which is
  // made here the way the order page makes one.
  let batchId = going.startsWith("run:") ? going.slice(4) : "";
  const deliverAt = batchId === "" ? going : "";
  if (batchId === "") {
    const car = await createSameDayBatch({
      deliverAt: going,
      label: windowPhrase(going).replace(/^./, (one) => one.toUpperCase()),
    });
    if (!car) redirect("/admin/carts?made=Could+not+make+that+car.");
    batchId = car.id;
  }

  const hostel = cart.hostel.trim() || "Ask them";

  const made =
    basket.kind === "food"
      ? await placeOrder({
          batchId,
          name: cart.name || "No name given",
          phone: cart.phone,
          hostel,
          source: "web",
          paymentMethod: "transfer",
          lines: basket.lines.map((line) => ({
            menu_item_id: line.itemId,
            qty: line.qty,
            option_ids: line.optionIds,
            for_name: line.forName || null,
          })),
        })
      : await placeSkincareOrder({
          counter: basket.counter,
          deliverAt: deliverAt || undefined,
          lines: basket.lines,
          name: cart.name || "No name given",
          phone: cart.phone,
          hostel,
          note: "",
          paymentMethod: "transfer",
        });

  if (!made.ok) {
    redirect(`/admin/carts?made=${encodeURIComponent(made.error)}`);
  }

  // The cart is spent, and says what it became rather than simply going
  // quiet: a cart that vanishes and a cart lost to a bug look the same.
  await db()
    .from("carts")
    .update({
      converted_at: new Date().toISOString(),
      converted_order_id: made.orderId,
    })
    .eq("id", cartId);

  revalidatePath("/admin", "layout");
  redirect(`/admin/orders/${made.orderId}`);
}

/**
 * The difference on an edited order, collected or given back.
 *
 * An order can be changed after it is paid for: somebody adds a drink at
 * the counter, or the thing they wanted is off and a cheaper one goes in.
 * The order page has always said what that left owing, in either
 * direction, and had no way to say it was settled, so the line sat there
 * through delivery and into the books claiming money that had long since
 * changed hands.
 *
 * `charged` is what was actually taken, which is the only honest record of
 * it: moving it to today's total says the two agree again. Nothing else
 * moves, because nothing else is wrong.
 */
export async function settledUp(form: FormData): Promise<void> {
  await assertAdmin();
  const id = String(form.get("order_id") ?? "");
  if (id === "") return;

  await db()
    .from("orders")
    .update({ charged: await orderTotal(id) })
    .eq("id", id);

  revalidatePath("/admin", "layout");
  revalidatePath("/o", "layout");
}

/**
 * Hand the run to somebody, or take it back.
 *
 * The run sheet has always been behind this login, which means the only
 * person who can drive a run is a person trusted with the whole shop. That
 * is a staffing decision made by a piece of software, and it is the reason
 * expanding has always meant finding another relative.
 *
 * A token per run is the smallest thing that changes it. Making one is one
 * press, clearing it is one press, and clearing it works while the run is
 * still live, which is exactly when somebody would need it to.
 *
 * Making a new one on a run that already has a token replaces it, so a
 * link sent to the wrong person is cancelled by handing out the right one.
 */
export async function makeRunnerLink(form: FormData): Promise<void> {
  await assertAdmin();
  const id = String(form.get("batch_id") ?? "");
  if (!id) return;

  await db()
    .from("batches")
    .update({ runner_token: newRunnerToken() })
    .eq("id", id);

  revalidatePath("/admin", "layout");
}

export async function clearRunnerLink(form: FormData): Promise<void> {
  await assertAdmin();
  const id = String(form.get("batch_id") ?? "");
  if (!id) return;

  await db().from("batches").update({ runner_token: null }).eq("id", id);
  revalidatePath("/admin", "layout");
}

/**
 * A note from a counter, put right.
 *
 * The note is the handover between two people doing one job: whoever was
 * standing at the till wrote what happened, and this is the shop saying it
 * has done the part that needs a desk, which is swapping the line so the
 * brand figures count what actually sold.
 *
 * Marked rather than deleted. What was swapped and why is the explanation
 * for a receipt that does not match the menu, and throwing it away the
 * moment it is handled means the only record of a strange evening is gone
 * by the time anybody asks about it.
 */
/**
 * The counter did not have it: take it off the order and owe the money.
 *
 * The whole job in one press, because it was three screens. Find which
 * order bought the line somebody flagged at a till, open it, set that line
 * to nothing, then come back and tick the note off. Every one of those is
 * a place to stop, and a refund that takes three places to stop is a
 * refund somebody owes a customer a week later.
 *
 * It does nothing a hand could not: removing the line is the ordinary edit
 * and the money owed follows from it the ordinary way, through retotal.
 * What it adds is that all of it happens at once, from the line it is
 * about, with the sentence written at the counter carried through as the
 * reason the customer reads.
 */
export async function dropSoldOutLine(form: FormData): Promise<void> {
  await assertAdmin();
  const lineId = String(form.get("line_id") ?? "");
  if (lineId === "") return;

  const orderId = await orderOfLine(lineId);
  if (orderId === "") return;

  /*
   * What the customer is told, in words written for them.
   *
   * Not the note from the counter, which is the other way round from how
   * this started and is the correction. That note is written one-handed
   * at a till, for the shop: "Needs refund" is a fine thing to write there
   * and a terrible thing to send to somebody waiting for dinner, and it
   * went straight through as the shop's whole explanation of why her
   * order came up short.
   *
   * The note still reaches the desk on the run sheet, where it was always
   * meant to go. Whoever is at the desk can still rewrite this sentence on
   * the order if the real story was something else.
   */
  const why = soldOutSaid(
    String(form.get("what") ?? ""),
    String(form.get("counter") ?? "")
  );

  // Its options go with it, exactly as setting the quantity to nothing does.
  await db().from("order_item_options").delete().eq("order_item_id", lineId);
  await db().from("order_items").delete().eq("id", lineId);

  // The money owed back is worked out here, from the drop in the total.
  await retotal(orderId, why);

  // The note is answered by doing the thing it asked for, so it ticks
  // itself off. Leaving it open after the refund exists is how a list of
  // things to put right fills up with things already put right.
  const noteId = String(form.get("note_id") ?? "");
  if (noteId !== "") {
    await db()
      .from("run_notes")
      .update({ done_at: new Date().toISOString() })
      .eq("id", noteId);
  }

  revalidatePath("/admin", "layout");
  revalidatePath("/o", "layout");
}

export async function noteSorted(form: FormData): Promise<void> {
  await assertAdmin();
  const id = String(form.get("note_id") ?? "");
  if (!id) return;

  const done = form.get("done") === "true";
  await db()
    .from("run_notes")
    .update({ done_at: done ? new Date().toISOString() : null })
    .eq("id", id);

  revalidatePath("/admin", "layout");
}

/**
 * The shop taking an order for somebody, from the inside.
 *
 * Somebody orders on WhatsApp and it has to be put on a run. The first go
 * at this was a form in admin, and it was a second, poorer shop: half a
 * picker, no sizes, no offers, no "order again", and a second set of bugs
 * to keep in step with the real one. The real one already does all of
 * that, so the shop uses it as them: search, cart, choices, order again,
 * checkout, every rule exactly as she would meet it.
 *
 * Their PIN is not involved and is never read. A PIN only ever goes to the
 * number it belongs to, and this needs none: the admin password is what
 * was checked.
 */
export async function orderAs(form: FormData): Promise<void> {
  await assertAdmin();

  const phone = normalisePhone(String(form.get("phone") ?? "")) ?? "";
  if (phone === "") redirect("/admin/customers");

  await signInCustomer(phone);
  await actAs(phone);
  // The shop itself, at the top, because that is where somebody starts
  // when they are told what she wants.
  redirect("/");
}

/** Done taking it. Back to whoever it was for. */
export async function stopOrderingAs(form: FormData): Promise<void> {
  const phone = String(form.get("phone") ?? "").trim();
  await stopActing();
  await signOutCustomer();
  redirect(phone === "" ? "/admin/customers" : `/admin/customers/${phone}`);
}

/**
 * What has been moved onto the card for this run.
 *
 * The money goes across before the car leaves, once everybody has ordered.
 * An order that lands after that is not a second transfer of the whole
 * thing, it is a balance, and working the balance out by hand at nine at
 * night is how somebody arrives at a till short.
 *
 * A figure rather than a tick, because the run keeps growing: what was the
 * whole of it at six is a part of it at seven, and a tick cannot say which.
 */
export async function setCardSent(form: FormData): Promise<void> {
  await assertAdmin();

  const id = String(form.get("batch_id"));
  // The button says the whole figure and wins over the box, which is what
  // was in it before the button was pressed.
  const whole = form.get("card_sent_all");
  const said = Math.round(
    Number((whole !== null ? whole : form.get("card_sent")) ?? 0)
  );
  const sent = Number.isFinite(said) && said > 0 ? said : 0;

  // Naming a column the database has not been given yet fails the whole
  // update, so a shop that has not run the migration simply carries on
  // without this and works it out by hand as it always did.
  await db().from("batches").update({ card_sent: sent }).eq("id", id);

  revalidatePath(`/admin/batch/${id}`);
  revalidatePath("/admin", "layout");
}


/**
 * Saying yes to a referral, which is the moment the money becomes theirs.
 *
 * Nothing reaches a wallet without this. The reward is recorded when the
 * friend's food arrives and sits waiting until somebody has looked at the
 * two numbers and the two names, because two accounts on one phone is
 * easier to spot by eye than to write a rule against.
 */
export async function approveReferralMove(form: FormData): Promise<void> {
  await assertAdmin();
  const id = String(form.get("move_id") ?? "");
  if (id === "") return;

  const paid = await approveReferral(id);
  if (paid) {
    // Told, because a reward nobody hears about is a reward that does not
    // bring the next friend in.
    try {
      const { data } = await db()
        .from("credit_moves")
        .select("phone, amount")
        .eq("id", id)
        .maybeSingle();
      const row = data as { phone: string; amount: number } | null;
      if (row?.phone) {
        void pushToPhone(row.phone, {
          title: `₦${Number(row.amount ?? 0).toLocaleString()} for you`,
          body: "Your friend's order arrived. It comes off your next food.",
          path: "/orders",
        });
      }
    } catch {
      /* The money is theirs either way. */
    }
  }

  revalidatePath("/admin", "layout");
  revalidatePath("/orders");
}

/**
 * Saying no, with the reason kept.
 *
 * The row stays rather than being deleted: the index on the friend's
 * number is what stops one introduction being claimed twice, and somebody
 * will ask why.
 */
export async function rejectReferralMove(form: FormData): Promise<void> {
  await assertAdmin();
  const id = String(form.get("move_id") ?? "");
  if (id === "") return;
  await rejectReferral(id, String(form.get("said") ?? ""));
  revalidatePath("/admin", "layout");
  revalidatePath("/orders");
}

/**
 * Tell everyone with the app that this run is going, and where.
 *
 * "Going to Sangotedo, Ajah, Lekki and Ikoyi today. Order before 1pm." The
 * places come from what the run covers and the time from when it closes, so
 * nobody types them. Only phones that have left deals on are sent it, which
 * is how everything the shop starts on its own is handled.
 */
export async function tellEveryoneRun(form: FormData): Promise<void> {
  await assertAdmin();
  const id = String(form.get("batch_id") ?? "");
  const { data } = await db().from("batches").select("*").eq("id", id).maybeSingle();
  if (!data) return;
  const batch = data as {
    run_date: string;
    cut_off_at: string;
    areas: string | null;
    status: string;
    told_at?: string | null;
  };
  // Once only: a second send is the same message to the same people.
  if (batch.told_at) redirect(`/admin/batch/${id}?told=already`);
  const isTest = String(form.get("test") ?? "") === "1";
  if (batch.status !== "open" || new Date(batch.cut_off_at).getTime() < Date.now()) {
    redirect(`/admin/batch/${id}?told=closed`);
  }

  const { allAreas } = await import("@/lib/areas-server");
  const { areasOfRun } = await import("@/lib/areas");
  const { lagosClockWord, lagosToday: today } = await import("@/lib/time");
  const areas = await allAreas();
  const firstTown = (name: string) => name.split(/\s*[/,]\s*|\s+and\s+/i)[0].trim() || name.trim();
  const names = areasOfRun(batch.areas ?? "").map((one) =>
    one === "" ? "Sangotedo" : firstTown(areas.find((a) => a.id === one)?.name ?? one)
  );
  const places =
    names.length < 2
      ? (names[0] ?? "Sangotedo")
      : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  // Today and tomorrow are said as words: "on Tuesday" read as a date to
  // work out, and the evening before it is simply "tomorrow".
  const tomorrow = new Date(new Date(today() + "T12:00:00Z").getTime() + 86_400_000)
    .toISOString()
    .slice(0, 10);
  const day =
    batch.run_date === today()
      ? "today"
      : batch.run_date === tomorrow
        ? "tomorrow"
        : "on " + new Date(batch.run_date + "T12:00:00Z").toLocaleDateString("en-GB", { weekday: "long", timeZone: "UTC" });

  const body =
    names.length > 1
      ? `Going to ${places} ${day}. Order before ${lagosClockWord(batch.cut_off_at)}.`
      : `We are going out ${day}. Order before ${lagosClockWord(batch.cut_off_at)}.`;

  // A test goes to the shopkeeper's own phone only, with the exact words, and
  // changes nothing else: the real send is still to come.
  if (isTest) {
    const { tellAdmin } = await import("@/lib/admin-alerts");
    const got = await tellAdmin({ title: "TEST: We are going out", body, url: `/admin/batch/${id}` });
    await db().from("batches").update({ test_at: new Date().toISOString() }).eq("id", id);
    redirect(`/admin/batch/${id}?told=${got > 0 ? "test" : "testnone"}`);
  }

  // Claimed before sending, so two taps at once cannot both send.
  const { data: claimed } = await db()
    .from("batches")
    .update({ told_at: new Date().toISOString() })
    .eq("id", id)
    .is("told_at", null)
    .select("id");
  if ((claimed ?? []).length === 0) redirect(`/admin/batch/${id}?told=already`);

  // Not to the people already on this delivery: they know it is going.
  const onIt = await (await import("@/lib/push")).phonesWithOrders(id);
  const sent = await pushDeal(
    {
      title: "We are going out",
      body,
      path: "/",
    },
    onIt
  );
  redirect(`/admin/batch/${id}?told=${sent.sent}`);
}

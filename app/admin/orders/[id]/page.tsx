import CopyText from "@/components/CopyText";
import { setDeliveryFee } from "@/app/admin/fee-actions";
import PageHeader from "@/components/admin/PageHeader";
import Link from "next/link";
import { notFound } from "next/navigation";
import Figure from "@/components/admin/Figure";
import Panel from "@/components/admin/Panel";
import { howPaid, orderStory } from "@/lib/order-story";
import { StatusPill } from "@/components/admin/OrderCard";
import ConfirmButton from "@/components/admin/ConfirmButton";
import ActionButton from "@/components/ActionButton";
import SaveButton from "@/components/SaveButton";
import { owesSomething } from "@/lib/refunds";
import WhenHanded from "@/components/admin/WhenHanded";
import { orderFeed } from "@/lib/admin-data";
import { oneCustomer, reachFor, shareOfProfit, whoFor } from "@/lib/customer";
import { getOrder } from "@/lib/orders";
import { getBatch } from "@/lib/batches";
import { SLOT_LABEL, TZ } from "@/lib/config";
import { STAGE_LABEL } from "@/lib/stages";
import { doorSkin, doorTag } from "@/lib/doors";
import { planForOrder } from "@/lib/plans";
import { getSettings } from "@/lib/settings";
import { payableAccounts } from "@/lib/banks";
import { siteUrl, toCard } from "@/lib/admin-templates";
import ParcelPhotos from "@/components/admin/ParcelPhotos";
import ParcelDay from "@/components/admin/ParcelDay";
import StagePicker from "@/components/admin/StagePicker";
import { photosFor } from "@/lib/parcel-photos";
import { tripGoingOn } from "@/lib/parcel-jobs";
import { naira, shareRef } from "@/lib/money";
import { formatPhone } from "@/lib/phone";
import { whatsappTo } from "@/lib/messages";
import { correctPhone } from "../../phone-actions";
import {
  addParcelPhoto,
  setBatchStage,
  agreeParcelDay,
  markPaid,
  markDelivered,
  setDeliveredAt,
  moveOrderToAnother,
  settledUp,
  cancelOrder,
  deleteOrder,
  markRefundPaid,
  refundOrder,
  sayWhyRefund,
  savePaymentLink,
  setOrderPayment,
  setOrderTimes,
  removeParcelPhoto,
  saveOrderNote,
  setBoxDay,
  orderAgain,
  setLineQty,
  swapOrderLine,
  addOrderLine,
  addLineOption,
  removeLineOption,
  settleCustom,
  planFromOrder,
} from "../../actions";
import OrderEditor from "@/components/admin/OrderEditor";
import { linesToEdit } from "@/lib/order-edit";
import { repeatSaid } from "@/lib/box-day";
import { catalogueFor } from "@/lib/box-admin";
import { carsStillGoing, openBatches } from "@/lib/batches";
import { hoursByDay } from "@/lib/settings";
import { deliverySlots } from "@/lib/same-day";
import { carLabel, toBatchView } from "@/lib/view";
import { dayWord, lagosClock, runDateLabel, lagosBoxTime } from "@/lib/time";

export const dynamic = "force-dynamic";

export default async function AdminOrderPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  /** What the last move said, good or bad. It travels in the address so the
   *  page can be a server page and still report what happened. */
  searchParams: Promise<{ moved?: string }>;
}) {
  const { id } = await params;
  const said = (await searchParams).moved ?? "";

  // Production hides why a server render failed and shows a React number
  // instead, which names nothing and cannot be searched for. Admin is behind a
  // password, so the page says what actually went wrong to the one person who
  // can do something about it.
  try {
    return await orderPage(id, said);
  } catch (error) {
    // notFound() and redirect() travel as errors and must not be caught.
    const digest = (error as { digest?: unknown }).digest;
    if (typeof digest === "string" && digest.startsWith("NEXT_")) throw error;

    const detail = error instanceof Error ? error : new Error(String(error));
    return (
      /* In the palette's own red and on the admin's own button, rather than
         Tailwind's default red ramp and the shop's fifty-two pixel one:
         this is still an admin page, and a page that goes wrong is where
         looking like somewhere else is least welcome. */
      <div className="card space-y-2 border-brand-dark bg-brand-wash">
        <h1 className="font-extrabold text-brand-dark">This order would not open</h1>
        <p className="break-words text-sm text-brand-dark">{detail.message}</p>
        <pre className="overflow-x-auto whitespace-pre-wrap rounded-xl bg-paper p-3 text-xs text-brand-dark">
          {(detail.stack ?? "").split("\n").slice(0, 6).join("\n")}
        </pre>
        <Link href="/admin/orders" className="btn-admin w-fit">
          Back to orders
        </Link>
      </div>
    );
  }
}

async function orderPage(id: string, said: string) {

  const [order, settings, url, runs, editable] = await Promise.all([
    getOrder(id),
    getSettings(),
    siteUrl(),
    openBatches(),
    // What is actually in it, so it can be changed to whatever was agreed.
    linesToEdit(id),
  ]);

  /*
   * The dishes already in this order, and nothing else.
   *
   * This asked for everything sellable: two thousand dishes, ten paged
   * round trips for their choices, and the lot of it serialised into a
   * page somebody opened to read a phone number, all so a picker nobody
   * had typed into yet could be searched in the browser. That is the whole
   * of why opening an order felt like nothing had happened. The pickers
   * ask the server when somebody types; this is the handful of lines in
   * front of them, for the real choices each one offers.
   */
  const asking = catalogueFor(
    editable.map((line) => line.menu_item_id ?? "")
  ).catch(() => []);

  const boxDay = String((order as { wanted_on?: string | null }).wanted_on ?? "");
  const repeatEvery = String((order as { repeat_every?: string }).repeat_every ?? "");
  const repeatNote = String((order as { repeat_note?: string }).repeat_note ?? "");

  // Where this one could go instead, soonest first: a run still taking
  // orders, or a window of its own, which makes its car when it is picked.
  const slots =
    settings.same_day_on === "on"
      ? deliverySlots(new Date(), await hoursByDay())
      : [];
  if (!order) notFound();

  /*
   * Everything else this page draws, asked for at once.
   *
   * Seven round trips stood in a queue down this function and two more
   * inside the markup, each waiting on the one above it for no reason: the
   * bank account has nothing to do with which run it is on, which has
   * nothing to do with how many orders this person has placed. On the page
   * somebody opens from every order in the list, that was nine lots of
   * latency for one order.
   */
  const [catalogue, bank, run, standing, feed, reach, them, photos, parcelDay, cars] =
    await Promise.all([
      asking,
      // The account every payment message quotes: the first on the list.
      payableAccounts(settings).then((all) => all[0] ?? null),
      // Which run it is on, said rather than left behind a button. "Open its
      // run" told you there was one and nothing about which: knowing an
      // order is on Friday night is most of what anybody opens this page to
      // find out.
      getBatch(order.batch_id),
      /* Whether this is this month's of somebody's monthly box. An order a
         plan raised is an ordinary order and stays one, which is the whole
         point of raising one, but somebody opening it should be able to see
         where it came from and get back there. */
      planForOrder(order.id).catch(() => null),
      // The card wants the feed's shape, so this one order is read the same
      // way.
      orderFeed({ status: "all", search: order.customer_phone }),
      // Where to message them, which is not always the number on the order:
      // somebody can order with one number and have WhatsApp on another.
      reachFor([order.customer_phone]),
      // Who they are, for the two rows the board's person panel has that
      // ours never had: how many orders they have placed and what they have
      // spent.
      oneCustomer(order.customer_phone).catch(() => null),
      // A parcel's photographs, and the day its trip was agreed. Asked for
      // on every order and used on the parcels, which costs one trip rather
      // than the two this page used to make from inside its own markup.
      photosFor(order.id).catch(() => []),
      order.parcel_route
        ? tripGoingOn(order.parcel_route, order.batch.id).catch(() => null)
        : Promise.resolve(null),
      // The cars already going, which a customer never sees and the shop
      // nearly always wants: the car is going anyway.
      carsStillGoing().catch(() => []),
    ]);

  const runLabel = run
    ? run.kind === "same_day"
      ? `A car of its own · ${runDateLabel(run.run_date)}`
      : `${runDateLabel(run.run_date)} · ${SLOT_LABEL[run.slot]}`
    : "";

  // The restaurants this order is bought at, which both the figure row and
  // the story below are written from.
  const counters = [...new Set(order.lines.map((line) => line.restaurant))];

  const card = feed.find((row) => row.id === order.id);
  // Worked out once, because the header borrows two of the card's message
  // templates: the board opens an order with their PIN and the review ask,
  // and the card below then does not offer the same two links again.
  const shown = card
    ? toCard(card, settings, url, bank, whoFor(order, reach[order.customer_phone]))
    : null;
  const pin = shown?.templates.find((one) => one.kind === "pin") ?? null;
  const review = shown?.templates.find((one) => one.kind === "review") ?? null;
  // The rest of them, for the actions panel: the PIN and the review ask are
  // in the header and in the bar at the bottom, and the same WhatsApp link
  // handed over twice is a message sent twice.
  const offer = (shown?.templates ?? []).filter(
    (one) => one.kind !== "pin" && one.kind !== "review"
  );

  // Which of the three that cannot be taken back this order is up for.
  // Money that has moved is given back; money that never moved is only
  // cancelled; and an order is deleted outright only once it is cancelled.
  const canRefund = order.status === "paid" || order.status === "delivered";
  const canCancel = order.status === "pending";
  const canDelete = order.status === "cancelled";

  /*
   * What this order left, after its food, the commission on it and its share
   * of the car.
   *
   * The fourth tile used to be the status, which the chip beside the total
   * already says and which set a word in the display face at forty pixels:
   * the rule is that money is mono and the display face is never a word. The
   * split is the one the customer page uses, narrowed to this one order, so
   * the two pages cannot print different profits for the same food.
   */
  const earned = card
    ? await shareOfProfit([card], card.subtotal_food ?? 0, card.total).catch(() => null)
    : null;

  return (
    /* Room under the last card for the bar standing over it on a phone. */
    <div className="pb-[76px] lg:pb-0">
      <PageHeader
        backHref="/admin/orders"
        backLabel="All orders"
        /* The person on a phone, which is what the board heads an order
           with: whoever is holding it already knows what they tapped, and
           the name is what the next sentence out loud starts with. The
           desk board heads it with the reference, in the same wording as
           the transfer narration: #1001a, not #1001 on one screen and
           #1001a on the next. */
        title={
          <>
            <span className="lg:hidden">
              {order.deliver_to_name ?? order.customer_name}{" "}
              <span className="font-mono text-[13px] font-semibold normal-case text-muted">
                {shareRef(order, order.shares.length > 0 ? order.shares : [order])}
              </span>
            </span>
            <span className="hidden lg:inline">
              Order {shareRef(order, order.shares.length > 0 ? order.shares : [order])}
            </span>
            {/*
              Which door it came through, beside the order's own number.
              
              It was here already, fifteen rows down a list of details,
              which is nowhere at all on a phone: opening an order to find
              out whether the chat took it meant scrolling past the PIN,
              the payment method and the note. The one word that answers
              it belongs where the eye already is.
            */}
            {doorTag((order as { source?: string }).source ?? "") !== "" && (
              <span
                className={`tag ml-2 align-middle ${doorSkin(
                  (order as { source?: string }).source ?? ""
                )}`}
              >
                {doorTag((order as { source?: string }).source ?? "")}
              </span>
            )}
            {card?.promoter && (
              <span className="tag ml-2 bg-brand align-middle text-white">
                From {card.promoter.name}
              </span>
            )}
            {((order as { via?: string }).via ?? "") !== "" && (
              <span className="tag ml-2 align-middle">
                {(order as { via?: string }).via}
              </span>
            )}
          </>
        }
        /* Two people on a gift, and the driver needs the second one.
           Whoever paid stays first, because they are who is chased. */
        detail={
          <>
            {/* The block and the run on a phone, where the name is the
                heading above it and the number is one tap away in the
                Call button under it. */}
            <span className="lg:hidden">
              {[order.hostel, runLabel].filter(Boolean).join(" · ")}
            </span>
            <span className="hidden lg:inline">
              {order.deliver_to_name
                ? `Paid by ${order.customer_name} · ${formatPhone(order.customer_phone)}, ` +
                  `goes to ${order.deliver_to_name} · ${formatPhone(
                    order.deliver_to_phone ?? ""
                  )} · ${order.hostel}`
                : `${order.customer_name} · ${formatPhone(order.customer_phone)} · ${order.hostel}`}
              {runLabel === "" ? "" : ` · on ${runLabel}`}
            </span>
          </>
        }
        /* What the board puts at the top of an order: the run it is on,
           their PIN, and the one thing to do next. The two messages are
           not offered again on the card below, because the same WhatsApp
           link handed over twice is a message sent twice. */
        actions={
          <>
            <Link href={`/admin/batch/${order.batch_id}`} className="btn-admin">
              {runLabel === "" ? "Open its run" : `On ${runLabel}`}
            </Link>
            {/* Somebody asking for their receipt two days later comes here,
                by name or by number, which is the one page that can always
                be found again. Paid orders only: a receipt for money that
                has not arrived is a demand with the wrong word on it. */}
            {(order.status === "paid" || order.status === "delivered") && (
              <a
                href={`/receipt/${order.id}`}
                target="_blank"
                rel="noopener noreferrer"
                className="btn-admin"
              >
                Receipt
              </a>
            )}
            {/* These two stand in the bar at the bottom on a phone, which is
                where the board puts them and where the thumb is. Here from
                `lg`, where the mouse is already in the header. */}
            {pin && (
              <a
                href={pin.href}
                target="_blank"
                rel="noopener noreferrer"
                className="btn-admin hidden lg:inline-flex"
              >
                {pin.label}
              </a>
            )}
            {review && (
              <a
                href={review.href}
                target="_blank"
                rel="noopener noreferrer"
                className="btn-admin-go hidden lg:inline-flex"
              >
                {review.label}
              </a>
            )}
          </>
        }
      />

      {/* Ringing them, and the chat with no template in it.
          A phone is a phone: the board puts these two across the top of an
          order because half of what this page is opened for is a question
          that has to be asked out loud. On a desk they are a number to read
          off, which the header already prints. */}
      <div className="mb-3 flex gap-2 lg:hidden">
        <a href={`tel:${order.customer_phone}`} className="btn-admin min-h-[48px] flex-1">
          Call
        </a>
        <a
          href={whatsappTo(order.customer_phone, "")}
          target="_blank"
          rel="noopener noreferrer"
          className="btn-admin min-h-[48px] flex-1"
        >
          WhatsApp
        </a>
        {/* The number as plain digits, to paste to a rider or a driver. */}
        <CopyText
          value={order.customer_phone}
          label="Copy number"
          look="btn-admin min-h-[48px] flex-1"
        />
      </div>
      {/* Who and where, the way it is sent to a rider: number, name, hostel. */}
      <div className="mb-3 lg:hidden">
        <CopyText
          value={riderDetails(
            order.customer_phone,
            order.customer_name,
            order.hostel,
            order.lines.map((line) => {
              const choose = line.choices.length ? ` (${line.choices.join(", ")})` : "";
              const from = line.restaurant ? ` from ${line.restaurant}` : "";
              return `${line.qty}x ${line.name}${choose}${from}`;
            })
          )}
          label="Copy details for the rider"
          look="btn-admin min-h-[48px] w-full"
        />
      </div>

      {/* The delivery fee, put on by hand once the address is known. */}
      <details
        className="card mb-3 p-3.5"
        open={Boolean((order as { fee_pending?: boolean }).fee_pending)}
      >
        <summary className="cursor-pointer text-sm font-bold">
          Delivery fee ·{" "}
          {(order as { fee_pending?: boolean }).fee_pending ? "not set yet" : naira(order.fee)}
        </summary>
        <form action={setDeliveryFee} className="mt-3 flex items-end gap-2">
          <input type="hidden" name="order_id" value={order.id} />
          <input type="hidden" name="back" value={`/admin/orders/${order.id}`} />
          <div className="min-w-0 flex-1">
            <label className="label" htmlFor="delivery-fee">What delivery costs</label>
            <input
              id="delivery-fee"
              name="fee"
              inputMode="numeric"
              defaultValue={order.fee || ""}
              placeholder="4000"
              className="field"
            />
          </div>
          <button type="submit" className="btn-admin min-h-[48px]">
            Save
          </button>
        </form>
      </details>

      {/* Wrong number on the order: put the right one in and everything of
          theirs moves to it. */}
      <details className="card mb-3 p-3.5">
        <summary className="cursor-pointer text-sm font-bold">Wrong number? Fix it</summary>
        <form action={correctPhone} className="mt-3 flex items-end gap-2">
          <input type="hidden" name="from" value={order.customer_phone} />
          <input type="hidden" name="back" value={`/admin/orders/${order.id}`} />
          <div className="min-w-0 flex-1">
            <label className="label" htmlFor="right-number">
              Their right number
            </label>
            <input
              id="right-number"
              name="to"
              inputMode="tel"
              required
              placeholder="0913 465 5163"
              className="field py-2 text-sm"
            />
          </div>
          <ActionButton className="btn-primary px-4 py-2 text-sm" busy="Moving…" done="Moved ✓">
            Move it
          </ActionButton>
        </form>
      </details>

      {/*
       * The phone board's one card where the desk board has four tiles: the
       * total and the state of it on one line, then the three figures under
       * a rule in mono. Four cards of one number each is four fifths of the
       * screen gone before the food.
       */}
      <div className="card mb-3 px-[15px] py-[13px] lg:hidden">
        <div className="flex items-baseline justify-between gap-2.5">
          <div className="min-w-0">
            <p className="ticket text-muted">Total</p>
            <p className="font-display text-[36px] font-black leading-none">
              {naira(order.total)}
            </p>
          </div>
          <StatusPill status={order.status} />
        </div>
        <div className="mt-[9px] flex gap-4 border-t-[1.5px] border-rule pt-[9px]">
          <div>
            <p className="ticket text-muted">Food</p>
            <p className="font-mono text-[14.5px] font-semibold">{naira(order.subtotal_food)}</p>
          </div>
          <div>
            <p className="ticket text-muted">Delivery</p>
            <p className="font-mono text-[14.5px] font-semibold">{naira(order.fee)}</p>
          </div>
          {order.discount > 0 && (
            <div>
              <p className="ticket text-muted">Discount</p>
              <p className="font-mono text-[14.5px] font-semibold">
                −{naira(order.discount)}
              </p>
            </div>
          )}
          <div>
            <p className="ticket text-muted">Profit</p>
            <p className="font-mono text-[14.5px] font-semibold text-mint">
              {earned ? naira(earned.profit) : "—"}
            </p>
          </div>
        </div>
      </div>

      <div
        /* The desk's tiles, four across from lg, which is the width the
           boards describe. The phone has its one card above. */
        className={`mb-[18px] hidden lg:grid lg:gap-3.5 ${
          order.discount > 0 ? "lg:grid-cols-5" : "lg:grid-cols-4"
        }`}
      >
        <Figure label="Total" value={naira(order.total)} />
        {/* Who the food money is going to, and where the car is going,
            which is what the board writes under these two. A figure with
            nothing under it is a number nobody can act on. */}
        <Figure
          label="Food"
          value={naira(order.subtotal_food)}
          detail={
            counters.length === 0 ? "" : `Paid to ${counters.join(" · ")}`
          }
        />
        <Figure label="Delivery" value={naira(order.fee)} detail={runLabel} />
        {/* Only when there is one, so an ordinary order is not four fifths
            zeroes. The code is the hint, because the amount alone does not
            say which offer it came from. */}
        {order.discount > 0 && (
          <Figure
            label="Discount"
            value={`−${naira(order.discount)}`}
            detail={order.coupon_code ?? "No code, taken off by hand"}
          />
        )}
        {/* What it made, not what state it is in: the chip on the card and
            the story on the right both say the state, and a word set in the
            display face at forty pixels is money's own voice given to
            something that is not money. */}
        <Figure
          label="Profit"
          value={earned ? naira(earned.profit) : "—"}
          tone="mint"
          detail={
            earned === null
              ? "Worked out once this order is paid for"
              : earned.runShare > 0
                ? `After ${naira(earned.runShare)} of run costs`
                : "After the food and the commission on it"
          }
        />
      </div>

      {/* Two columns, as the board draws it: what the order is and what can
          be done to it on the left, and the things you only read on the
          right. One stacked column put the story of the order below four
          cards of controls, where nobody scrolled to it. */}
      <div className="grid items-start gap-[18px] lg:grid-cols-[1.5fr_1fr]">
        <div className="flex min-w-0 flex-col gap-4">
          {/* Not on a parcel: there are no lines in it to change. */}
          {!order.parcel_route && (
            <OrderEditor
              orderId={order.id}
              lines={editable}
              catalogue={catalogue}
              pending={Boolean((order as { custom_pending?: boolean }).custom_pending)}
              charged={(order as { charged?: number | null }).charged ?? null}
              total={order.total}
              note={order.customer_note ?? ""}
              status={order.status}
              setQty={setLineQty}
              swapLine={swapOrderLine}
              addLine={addOrderLine}
              addOption={addLineOption}
              removeOption={removeLineOption}
              settle={settleCustom}
              settleUp={settledUp}
            />
          )}

          {/* A parcel has no lines to edit and so no editor, and what it has
              instead is the sender's answers: where to go, what to ask for
              and what to hand over. They went with the card, and they are
              the whole of what the trip needs, so here they are in the
              editor's place. */}
          {shown?.parcel && (
            <Panel title="What is in it" detail={`Parcel · ${shown.parcel.route}`}>
              <dl className="border-t-[1.5px] border-rule pt-3">
                {shown.parcel.answers.map((one) => (
                  <div key={one.question} className="py-1.5">
                    <dt className="ticket text-muted">{one.question}</dt>
                    <dd className="text-[14.5px] font-semibold text-ink">{one.answer}</dd>
                  </div>
                ))}
              </dl>
              {order.customer_note && (
                <p className="rounded-r-lg border-l-4 border-volt bg-brand-tint px-[11px] py-2 text-[13.5px]">
                  <span className="font-bold text-brand-dark">They asked: </span>
                  {order.customer_note}
                </p>
              )}
            </Panel>
          )}

          {/*
           * What can be done to this order, as a row of actions and the two
           * fields rather than as a second copy of the order itself.
           *
           * The whole order card used to stand here, which said the name,
           * the money and the state of it for a third time on one screen.
           * Taking it away took the controls with it, and marking an order
           * paid then meant going back to the list to find the row for the
           * order already open in front of you. The boards are a sketch and
           * not an inventory: a control may move, and it may not disappear.
           */}
          <Panel
            title="What to do with it"
            detail="Everything that changes this order. The money and the state of it are in the figures above."
          >
            {/* The three the figures above cannot say: how they said they
                would pay, what to look for on the transfer, and the PIN
                itself. The header sends the PIN in a message; somebody at
                the gate reads it off the screen. */}
            <dl className="mt-1 text-[14.5px]">
              {/* Changeable, because what they picked at checkout and what
                  actually happened are two different facts. Somebody taps
                  card link by mistake, pays into the account like everybody
                  else, and the receipt and the story both go on saying
                  card over money that came in by transfer. */}
              <div className="flex flex-wrap items-baseline justify-between gap-2 border-b-[1.5px] border-rule py-1.5">
                <dt className="text-muted">Paid by</dt>
                <dd>
                  <form action={setOrderPayment} className="flex items-center gap-1.5">
                    <input type="hidden" name="order_id" value={order.id} />
                    <input
                      type="hidden"
                      name="payment_method"
                      value={order.payment_method === "card" ? "transfer" : "card"}
                    />
                    <span className="font-semibold">
                      {order.payment_method === "card" ? "Card link" : "Transfer"}
                    </span>
                    <ActionButton
                      busy="…"
                      done="Changed ✓"
                      className="btn-admin btn-admin-sm"
                    >
                      {order.payment_method === "card" ? "It was a transfer" : "It was the card"}
                    </ActionButton>
                  </form>
                </dd>
              </div>
              {shown && shown.narration !== "" && (
                <Detail label="Narration to look for" value={shown.narration} />
              )}
              {shown?.pin && (
                /* A PIN belongs to a phone number rather than to a group: in
                   a one-payer group this is the buyer's, and the friends
                   have none of their own until they order themselves. */
                <Detail
                  label={`PIN for ${formatPhone(order.customer_phone)}`}
                  value={shown.pin}
                />
              )}
            </dl>

            {/*
                The run, on the card rather than only in the header.

                It was up in the header actions all along, which on a phone
                is above the fold and then gone: the one page you reach for
                while a run is in the air is an order on it, and the way
                across to the run was a scroll back up to a bar you had
                already left behind. A run that has not finished says where
                it has got to, because that is the reason for going.
            */}
            {standing && (
              <Link
                href="/admin/plans"
                className="flex items-center justify-between gap-2.5 border-t-[1.5px] border-rule pt-3.5"
              >
                <span className="min-w-0">
                  <span className="label block">Standing order</span>
                  <span className="block truncate text-[14.5px] font-semibold">
                    {standing.plan.customerName || "A monthly box"}
                    {standing.plan.forName === ""
                      ? ""
                      : ` · for ${standing.plan.forName}`}
                  </span>
                  <span className="hint block">
                    {standing.plan.every === "monthly"
                      ? `Every month on the ${standing.plan.onDay}`
                      : standing.plan.every === "weekly"
                        ? "Every week"
                        : "Every two weeks"}
                    {" · this one lands "}
                    {runDateLabel(standing.cycle)}
                  </span>
                </span>
                <span className="btn-admin btn-admin-sm shrink-0">The plan</span>
              </Link>
            )}

            {/* Not one yet, and somebody keeps asking for it. The decision
                is usually made here, looking at the order they want again. */}
            {!standing &&
              String((order as { repeat_every?: string }).repeat_every ?? "") !== "" && (
                <form
                  action={planFromOrder}
                  className="flex flex-wrap items-center gap-2.5 border-t-[1.5px] border-rule pt-3.5"
                >
                  <input type="hidden" name="order_id" value={order.id} />
                  <span className="min-w-0 flex-1">
                    <span className="label block">Asked for it again</span>
                    <span className="hint block">
                      Give it a day of the month and it raises itself a few days
                      before, instead of waiting for somebody to remember.
                    </span>
                  </span>
                  <SaveButton look="btn-admin" className="btn-admin-sm shrink-0">
                    Make it a standing order
                  </SaveButton>
                </form>
              )}

            {run && run.stage !== "handed_out" && (
              <Link
                href={`/admin/batch/${order.batch_id}`}
                className="flex items-center justify-between gap-2.5 border-t-[1.5px] border-rule pt-3.5"
              >
                <span className="min-w-0">
                  <span className="label block">Its run</span>
                  <span className="block truncate text-[14.5px] font-semibold">
                    {runLabel || "Open its run"}
                  </span>
                  <span className="hint block">
                    {STAGE_LABEL[run.stage] ?? "On its way"}
                  </span>
                </span>
                <span className="btn-admin btn-admin-sm shrink-0">
                  Open the run
                </span>
              </Link>
            )}

            {order.status === "pending" && (
              /* The reference goes above the button, not beside it, because
                 it is typed before the button is pressed. The one red
                 button on the screen: a review ask is the other candidate
                 and an unpaid order has none to offer. */
              <form
                action={markPaid}
                className="space-y-2 border-t-[1.5px] border-rule pt-3.5"
              >
                <input type="hidden" name="order_id" value={order.id} />
                <label className="label" htmlFor={`ref-${order.id}`}>
                  The reference on the transfer
                </label>
                <input
                  id={`ref-${order.id}`}
                  name="payment_ref"
                  autoComplete="off"
                  placeholder={
                    shown && shown.narration !== ""
                      ? `Reference, or ${shown.narration}`
                      : "Reference on the transfer"
                  }
                  className="field field-admin border-[1.5px] border-line bg-paper px-3"
                />
                <ConfirmButton
                  tone="admin"
                  className="btn-admin-go min-h-[48px] w-full text-[15px] sm:min-h-[44px] sm:w-auto"
                  confirm={`Yes, ${naira(order.total)} received`}
                >
                  Mark paid
                </ConfirmButton>
              </form>
            )}

            {order.status === "paid" && (
              <form action={markDelivered} className="border-t-[1.5px] border-rule pt-3.5">
                <input type="hidden" name="order_id" value={order.id} />
                <WhenHanded runDate={order.batch.run_date} />
                <ConfirmButton
                  tone="admin"
                  className="btn-admin-go min-h-[48px] w-full text-[15px] sm:min-h-[44px] sm:w-auto"
                  confirm="Yes, delivered"
                >
                  Mark delivered
                </ConfirmButton>
              </form>
            )}

            {/*
             * When it actually reached them.
             *
             * A run handed out at five and ticked off at seven told
             * everybody on it that their food came at seven, on the page
             * they are reading. Nobody marks twenty bags as each one
             * changes hands, so the time has to be correctable rather than
             * only recorded.
             */}
            {order.status === "delivered" && (
              <form
                action={setDeliveredAt}
                className="space-y-2 border-t-[1.5px] border-rule pt-3.5"
              >
                <input type="hidden" name="order_id" value={order.id} />
                <label className="label" htmlFor="delivered_at">
                  Delivered at
                </label>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    id="delivered_at"
                    name="delivered_at"
                    type="datetime-local"
                    defaultValue={lagosBoxTime(order.done_at)}
                    className="field field-admin w-auto flex-1 border-[1.5px] border-line bg-paper px-3"
                  />
                  {/* The button underneath, not a second one on top of it. Handed
                      btn-admin as a class while the default base was still
                      btn-primary, this ended up wearing both: the board's
                      white fill from one and disabled:opacity-40 from the
                      other, so the moment it was pressed "Saving…" went to
                      forty per cent grey on white and read as nothing at
                      all. */}
                  <SaveButton look="btn-admin" className="btn-admin-sm shrink-0">
                    Save
                  </SaveButton>
                </div>
                <p className="hint">
                  What their own page shows. Put it right where this was ticked
                  off long after the bag changed hands. Empty takes the time off
                  and leaves the day.
                </p>
              </form>
            )}

            {/* The messages this order is actually waiting on, less the two
                the header and the phone bar already carry, and the page the
                customer themselves is reading. */}
            <div className="flex flex-wrap gap-1.5 border-t-[1.5px] border-rule pt-3.5">
              {offer.map((one) => (
                <a
                  key={one.kind}
                  href={one.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="btn-admin btn-admin-sm"
                >
                  {one.label}
                </a>
              ))}
              <Link
                href={`/o/${order.id}`}
                target="_blank"
                className="btn-admin btn-admin-sm"
              >
                Open customer page
              </Link>
            </div>

            {order.status === "pending" && (
              /* Saved against the order, which is what turns their own page
                 into a pay button and what "Send card link" then sends. */
              <form
                action={savePaymentLink}
                className="space-y-1.5 border-t-[1.5px] border-rule pt-3.5"
              >
                <label className="label" htmlFor={`link-${order.id}`}>
                  Card payment link
                </label>
                <div className="flex gap-2">
                  <input
                    id={`link-${order.id}`}
                    name="payment_link"
                    defaultValue={order.payment_link ?? ""}
                    placeholder="Paste the link you generated"
                    className="field field-admin grow border-[1.5px] border-line bg-paper px-3"
                  />
                  <input type="hidden" name="order_id" value={order.id} />
                  {/* An outline save, because the red button on this screen
                      is the one above it. */}
                  <SaveButton look="btn-admin" className="shrink-0">
                    Save
                  </SaveButton>
                </div>
                <p className="hint">
                  Their own page turns this into a pay button.
                  {order.payment_method !== "card" &&
                    " They asked to pay by transfer, so this is only needed if they change their mind."}
                </p>
              </form>
            )}

            <form
              action={saveOrderNote}
              className="space-y-1.5 border-t-[1.5px] border-rule pt-3.5"
            >
              <label className="label" htmlFor={`note-${order.id}`}>
                Your note on this order
              </label>
              <div className="flex gap-2">
                <input
                  id={`note-${order.id}`}
                  name="admin_note"
                  defaultValue={order.admin_note ?? ""}
                  placeholder="Paid in cash at the gate, wants it early"
                  className="field field-admin grow border-[1.5px] border-line bg-paper px-3"
                />
                <input type="hidden" name="order_id" value={order.id} />
                <SaveButton look="btn-admin" className="shrink-0">
                  Save
                </SaveButton>
              </div>
              <p className="hint">Only you see this.</p>
            </form>
          </Panel>

          {/* A collection on a day of its own. Two things the shop has to be
              able to do by hand: agree the day, and raise the next one. */}
          {order.batch.kind === "box" && (
            <Panel
              title="The day it goes"
              detail={
                <>
                  {boxDay
                    ? `They asked for ${dayWord(boxDay)}.`
                    : "They said any day is fine. Agree one and their page will say it."}
                  {repeatEvery
                    ? ` ${repeatSaid(repeatEvery)}${repeatNote ? `, ${repeatNote}` : ""}.`
                    : ""}
                </>
              }
            >
              <form action={setBoxDay} className="flex flex-wrap items-end gap-2.5">
                <input type="hidden" name="order_id" value={order.id} />
                <label className="flex flex-col gap-[5px] text-[13px] font-semibold">
                  Going on
                  <input
                    type="date"
                    name="run_date"
                    defaultValue={boxDay || order.batch.run_date}
                    className="field min-h-[42px] w-44 py-0 text-[14.5px]"
                  />
                </label>
                <ActionButton className="btn-admin" busy="Setting…" done="Set ✓">
                  Set the day
                </ActionButton>
              </form>

              {/* Not only the ones that repeat. Somebody rings up wanting the
                  same care package as last month, and remaking it by hand is
                  twenty lines to get wrong. */}
              <form
                action={orderAgain}
                className="mt-3.5 flex flex-wrap items-end gap-2.5 border-t-[1.5px] border-rule pt-3.5"
              >
                <input type="hidden" name="order_id" value={order.id} />
                <label className="flex flex-col gap-[5px] text-[13px] font-semibold">
                  {repeatEvery !== "" ? "Next one going on" : "Same again, going on"}
                  <input
                    type="date"
                    name="run_date"
                    className="field min-h-[42px] w-44 py-0 text-[14.5px]"
                  />
                </label>
                <ActionButton className="btn-admin" busy="Raising…" done="Raised ✓">
                  {repeatEvery !== "" ? "Raise the next one" : "Order this again"}
                </ActionButton>
                <span className="hint">
                  Copies what is in it now, unpaid, ready to send.
                </span>
              </form>
            </Panel>
          )}

          {/* Only on a parcel. Nobody photographs a bag of jollof, and a
              button offered on every order is a button nobody presses on the
              one that needs it. */}
          {/* A parcel has no run page to move it on from, because it is not a
              run. Where it has got to is set here, which is the only page it
              has. */}
          {order.parcel_route && (
            <Panel
              title="Where it has got to"
              detail="What the sender sees on their own page, and what the driver has done so far."
            >
              <StagePicker
                batchId={order.batch.id}
                stage={order.batch.stage}
                action={setBatchStage}
                parcel
              />
            </Panel>
          )}

          {order.parcel_route && (
            <ParcelDay
              orderId={order.id}
              wantedOn={order.parcel_wanted_on ?? ""}
              runDate={order.batch.run_date}
              cutOffTime={lagosClock(order.batch.cut_off_at)}
              agreed={Boolean(order.batch.deliver_at)}
              // Said as a day somebody reads, not as 2026-09-26. Fetched
              // with everything else at the top rather than from inside the
              // markup, where an await waits on every await above it.
              joining={!parcelDay ? "" : runDateLabel(parcelDay)}
              action={agreeParcelDay}
            />
          )}

          {order.parcel_route && (
            <ParcelPhotos
              orderId={order.id}
              photos={photos}
              add={addParcelPhoto}
              remove={removeParcelPhoto}
            />
          )}

          {/* Somebody paid after the cut off, so the car they were on has
              gone shopping without them. Moving them is a decision about a
              person, and telling them is a message written by hand, so both
              live here rather than in a rule that runs at night. */}
          <Panel
            title="Move it to another run"
            detail={
              <>
                On {order.batch.delivery_window_text.toLowerCase()},{" "}
                {dayWord(order.batch.run_date)}. A paid order carries its money
                across: nothing is charged again and nothing is refunded. A run
                that has already closed is here too, because moving an order by
                hand is usually about a car that has gone, and so is a car
                already going, because the sensible thing at half eleven is
                often the trip the driver is making at half two.
              </>
            }
          >
            {said !== "" && (
              <div className="soft mb-2.5 space-y-2 p-3.5">
                <p className="text-[14.5px] font-semibold">{said}</p>
                {/* Click to send, never sent for them. Somebody whose run was
                    changed under them is owed a message from a person, and the
                    wording here is only a head start on writing it. */}
                {said.startsWith("Moved") && (
                  <a
                    href={whatsappTo(
                      order.customer_phone,
                      `Hi ${order.customer_name}, your order ${shareRef(
                        order,
                        order.shares.length > 0 ? order.shares : [order]
                      )} could not make the run it was on, so I have moved it to the next one: ` +
                        `${order.batch.delivery_window_text.toLowerCase()}, ${dayWord(
                          order.batch.run_date
                        )}. There is nothing extra to pay.\n\nYour order: ${url}/o/${order.id}`
                    )}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn-admin btn-admin-sm"
                  >
                    Tell them on WhatsApp
                  </a>
                )}
              </div>
            )}
            <form action={moveOrderToAnother} className="flex flex-wrap gap-2.5">
              <input type="hidden" name="order_id" value={order.id} />
              <select
                name="going"
                className="field min-h-[42px] grow basis-60 py-0 text-[14.5px]"
                defaultValue=""
              >
                <option value="" disabled>
                  Where it goes now
                </option>
                {runs
                  .map(toBatchView)
                  .filter((one) => !one.closed && !one.full && one.id !== order.batch_id)
                  .map((one) => (
                    <option key={one.id} value={`run:${one.id}`}>
                      {one.deliveryWindow}, {one.label.split(" · ")[0]}
                    </option>
                  ))}

                {/* Closed ones too, because moving an order by hand is usually
                    about a car that has already gone. A customer cannot pick
                    these; the person who bought the food can. */}
                {runs
                  .map(toBatchView)
                  .some((one) => one.closed && one.id !== order.batch_id) && (
                  <optgroup label="Already closed">
                    {runs
                      .map(toBatchView)
                      .filter((one) => one.closed && one.id !== order.batch_id)
                      .map((one) => (
                        <option key={one.id} value={`run:${one.id}`}>
                          {one.deliveryWindow}, {one.label.split(" · ")[0]}
                        </option>
                      ))}
                  </optgroup>
                )}
                {/*
                  The cars that are already going.

                  A car of its own is one person's trip and so never
                  appears in a customer's list. The shop is not a customer:
                  an order comes in at half eleven, there is a car going at
                  half two, and the sensible thing is to put the food in
                  the car that is going. This list offered six new windows
                  and every run this week, and not the one trip the driver
                  is actually making.

                  A paid order carries its money across, and an unpaid one
                  keeps whatever it was charged where that is dearer, so
                  joining a car never hands money back.
                */}
                {cars.filter((car) => car.id !== order.batch_id).length > 0 && (
                  <optgroup label="Already going">
                    {cars
                      .filter((car) => car.id !== order.batch_id)
                      .map((car) => (
                      <option key={car.id} value={`run:${car.id}`}>
                        {carLabel(car)}
                      </option>
                      ))}
                  </optgroup>
                )}
                {slots.length > 0 && (
                  <optgroup label="A new car of its own">
                    {slots.map((slot) => (
                      <option key={slot.at} value={slot.at}>
                        {slot.label}
                      </option>
                    ))}
                  </optgroup>
                )}
              </select>
              <ActionButton className="btn-admin" busy="Moving…" done="Moved ✓">
                Move it
              </ActionButton>
            </form>
          </Panel>

          {/*
           * What the shop is holding that is not its own.
           *
           * Appears by itself the moment a paid order shrinks, because the
           * shrink is what creates the debt: take the sold out chicken pie
           * off the order and the money for it is owed, without anybody
           * having to think of it on the one evening they are busiest.
           *
           * Two things are asked for here and nothing else. Why, because a
           * customer reading "₦1,400" with no sentence beside it assumes
           * the worst, and whether it has gone, because the transfer is
           * made by hand in a banking app and no amount of software can
           * see it happen.
           */}
          {owesSomething(order.refund_owed) && (
            <Panel
              title="Owed back"
              detail={`${naira(order.refund_owed)} of this order was paid for and not supplied.`}
            >
              <form
                action={sayWhyRefund}
                className="border-t-[1.5px] border-rule py-3"
              >
                <input type="hidden" name="order_id" value={order.id} />
                <label className="ticket block text-muted" htmlFor="refund-said">
                  Why, in a line they will read
                </label>
                <input
                  id="refund-said"
                  name="said"
                  defaultValue={order.refund_said ?? ""}
                  maxLength={300}
                  placeholder="Chicken pie was sold out that evening"
                  className="input mt-1 w-full"
                />
                <p className="hint mt-1">
                  Shown on their own order page under the amount. Left empty
                  it says something could not be bought, which is true and
                  says less.
                </p>
                <SaveButton className="mt-2">Save the reason</SaveButton>
              </form>

              <form
                action={markRefundPaid}
                className="flex items-center gap-2.5 border-t-[1.5px] border-rule py-3"
              >
                <input type="hidden" name="order_id" value={order.id} />
                <input
                  type="hidden"
                  name="sent"
                  value={order.refund_paid_at ? "no" : "yes"}
                />
                <p className="hint flex-1">
                  {order.refund_paid_at
                    ? `Marked sent on ${runDateLabel(order.refund_paid_at)}. Press to put it back on the owed list.`
                    : "Send the transfer in your bank, then mark it here. Until then it stays on the run's owed list."}
                </p>
                <ActionButton
                  className="min-h-[44px] shrink-0"
                  done={order.refund_paid_at ? "Back on the list" : "Marked sent"}
                >
                  {order.refund_paid_at ? "Not sent after all" : "I have sent it"}
                </ActionButton>
              </form>
            </Panel>
          )}

          {/*
           * The three that cannot be taken back, in one place and away from
           * Mark paid: a destructive button sharing a row with the thing you
           * press every day is one mis-tap from an order nobody can account
           * for. Each says what is forever beside it rather than in a dialog
           * afterwards, which is the rule, and each is an outline and never
           * filled.
           *
           * Cancelling is for an order nobody paid for: a test, a duplicate,
           * somebody who changed their mind before any money moved. Once
           * money has moved it is a refund, which is a different thing, so
           * the two are never offered together.
           */}
          {(canRefund || canCancel || canDelete) && (
            <Panel
              title="Undoing it"
              detail="None of these can be taken back. What each one leaves behind is said beside it."
            >
              {canRefund && (
                <form
                  action={refundOrder}
                  className="flex items-center gap-2.5 border-t-[1.5px] border-rule py-3"
                >
                  <input type="hidden" name="order_id" value={order.id} />
                  <p className="hint flex-1">
                    Paid and changed their mind? This cancels it: it comes off
                    the run and is marked refunded. Send the money back from
                    your bank, this is the record of it.
                  </p>
                  <ConfirmButton
                    tone="bad"
                    className="min-h-[44px] shrink-0"
                    confirm={`Yes, cancel and refund ${naira(order.total)}`}
                  >
                    Cancel and refund
                  </ConfirmButton>
                </form>
              )}

              {canCancel && (
                <form
                  action={cancelOrder}
                  className="flex items-center gap-2.5 border-t-[1.5px] border-rule py-3"
                >
                  <input type="hidden" name="order_id" value={order.id} />
                  <p className="hint flex-1">
                    Cancelling keeps the order and what was in it, and their own
                    page will say it is cancelled. Nobody has paid, so there is
                    nothing to send back.
                  </p>
                  <ConfirmButton
                    tone="bad"
                    className="min-h-[44px] shrink-0"
                    confirm="Yes, cancel it"
                  >
                    Cancel this order
                  </ConfirmButton>
                </form>
              )}

              {/* Cancelled ones only. A live order is somebody waiting for
                  food, and going from waiting to gone in one press is how an
                  order disappeared overnight with nobody able to say what had
                  become of it. */}
              {canDelete && (
                <form
                  action={deleteOrder}
                  className="flex items-center gap-2.5 border-t-[1.5px] border-rule py-3"
                >
                  <input type="hidden" name="order_id" value={order.id} />
                  <p className="hint flex-1">
                    Deleting is forever. Cancelling leaves a row that says what
                    happened; this really is gone, and what was in it goes with
                    it.
                  </p>
                  <ConfirmButton
                    tone="bad"
                    className="min-h-[44px] shrink-0"
                    confirm="Yes, delete it for good"
                  >
                    Delete
                  </ConfirmButton>
                </form>
              )}
            </Panel>
          )}
        </div>

        <div className="flex min-w-0 flex-col gap-4">
          {/* How it went, which the page could never say before: it could
              tell you what an order is and never what had happened to it. */}
          <Panel size="sm" title="How it went">
            <ol className="mt-3">
              {orderStory(
                {
                  created_at: order.created_at,
                  paid_at: order.paid_at,
                  done_at: order.done_at,
                  rated_at: order.rated_at,
                  status: order.status,
                  payment_method: order.payment_method,
                  paid_into: (order as { paid_into?: string }).paid_into ?? "",
                  hostel: order.hostel,
                  batchStage: order.batch?.stage ?? "",
                  counters,
                  reviewed: them?.reviewed ?? false,
                  ratedBefore: them?.ratedAny ?? false,
                },
                (iso) => lagosClock(iso)
              ).map((step, at, all) => (
                <li key={step.label} className="flex gap-3">
                  <span className="flex flex-none flex-col items-center">
                    <span
                      className={`size-3.5 rounded-full border-2 border-ink ${
                        step.done ? "bg-mint" : "border-line bg-line"
                      }`}
                    />
                    {at < all.length - 1 && (
                      <span className="min-h-[26px] w-0.5 flex-1 bg-line" />
                    )}
                  </span>
                  <span className="pb-3.5">
                    <span className="block text-[14.5px] font-semibold">{step.label}</span>
                    <span className="hint block">
                      {step.label === "Paid" && step.done
                        ? `${step.when} · ${howPaid(order)}`
                        : step.when || (step.done ? "Done" : "Not yet")}
                    </span>
                    {step.note ? (
                      <span className="hint block italic">{step.note}</span>
                    ) : null}
                  </span>
                </li>
              ))}
            </ol>

            {/* Both times are stamped when somebody presses something, and
                an order taken at the gate and written up an hour later
                arrives in the books an hour late. The evening is the
                record, not the typing. */}
            <details className="mt-3 border-t-[1.5px] border-rule pt-3">
              <summary className="cursor-pointer text-sm font-semibold">
                Put the times right
              </summary>
              <form action={setOrderTimes} className="mt-3 space-y-2.5">
                <input type="hidden" name="order_id" value={order.id} />
                <div>
                  <label className="label" htmlFor="ordered_at">
                    When they ordered
                  </label>
                  <input
                    id="ordered_at"
                    type="datetime-local"
                    name="ordered_at"
                    defaultValue={localBox(order.created_at)}
                    className="field w-full py-2 text-sm"
                  />
                </div>
                {order.paid_at ? (
                  <div>
                    <label className="label" htmlFor="paid_at">
                      When the money came
                    </label>
                    <input
                      id="paid_at"
                      type="datetime-local"
                      name="paid_at"
                      defaultValue={localBox(order.paid_at)}
                      className="field w-full py-2 text-sm"
                    />
                  </div>
                ) : null}
                <p className="hint">
                  Paying before the order is fine: somebody sends the money
                  and it is written up afterwards. Neither of these changes
                  whether it is paid.
                </p>
                <SaveButton look="btn-admin btn-admin-sm">Save the times</SaveButton>
              </form>
            </details>
          </Panel>

          {/* Who this is, and one way through to everything else they have
              ever ordered. The board ends the right column with it, and the
              page used to have no way out to the person at all. */}
          <Panel size="sm" title={order.deliver_to_name ?? order.customer_name}>
            <dl className="mt-3 text-[14.5px]">
              {/* How many and how much, which is the whole of what the board
                  asks this panel: a name and a phone number say nothing
                  about whether this is somebody worth ringing back. */}
              {them && them.paidOrders > 0 && (
                <Detail
                  label="Orders"
                  value={
                    `${them.paidOrders}` +
                    (them.since ? ` · since ${monthWord(them.since)}` : "")
                  }
                />
              )}
              {them && them.spend > 0 && (
                <Detail label="Spent" value={naira(them.spend)} />
              )}
              <Detail label="Rings on" value={formatPhone(order.customer_phone)} />
              {order.deliver_to_name && (
                <Detail
                  label="Paid by"
                  value={`${order.customer_name} · ${formatPhone(order.customer_phone)}`}
                />
              )}
              <Detail label="Block" value={order.hostel} />
              <Detail
                label="Left a review"
                // On this order, or on Google for an earlier one: the
                // customer's own page already says so, and the two should
                // not disagree about the same person.
                value={order.rated_at || them?.reviewed || them?.ratedAny ? "Yes" : "Not yet"}
              />
            </dl>
            <Link
              href={`/admin/customers/${encodeURIComponent(order.customer_phone)}`}
              className="btn-admin btn-admin-sm mt-3 w-full"
            >
              Open customer →
            </Link>
          </Panel>

          {order.shares.length > 1 && (
            <Panel size="sm" title="The rest of this group">
              <ul className="mt-3 text-[14.5px]">
                {order.shares.map((share) => (
                  <li
                    key={share.id}
                    className="flex items-center justify-between gap-3 border-t-[1.5px] border-rule py-2.5 first:border-t-0 first:pt-0"
                  >
                    <span className="min-w-0">
                      <span className="block truncate font-semibold">
                        {share.for_name ?? share.customer_name}
                      </span>
                      <span className="hint block">
                        {formatPhone(share.customer_phone)}
                      </span>
                    </span>
                    <span className="flex shrink-0 items-center gap-2.5">
                      <span className="font-mono font-semibold">{naira(share.total)}</span>
                      {share.id === order.id ? (
                        <span className="hint">this one</span>
                      ) : (
                        <Link
                          href={`/admin/orders/${share.id}`}
                          className="btn-admin btn-admin-sm"
                        >
                          Open
                        </Link>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            </Panel>
          )}
        </div>
      </div>

      {/* The board's bar: the one or two messages this order is actually
          waiting on, standing over the page where the thumb is. The same two
          links are in the header from `lg`, so neither width is short of
          them and neither has them twice. */}
      {(pin || review) && (
        <div className="phone-bar flex gap-2">
          {pin && (
            <a
              href={pin.href}
              target="_blank"
              rel="noopener noreferrer"
              className="btn-admin min-h-[50px] flex-1"
            >
              {pin.label}
            </a>
          )}
          {review && (
            <a
              href={review.href}
              target="_blank"
              rel="noopener noreferrer"
              className="btn-admin-go min-h-[50px] flex-[1.3]"
            >
              {review.label}
            </a>
          )}
        </div>
      )}
    </div>
  );
}

/** "Feb", for the month somebody's first order landed in. The board says
 *  "6 · since Feb": the year is noise next to the count, and a person who
 *  started last February is a regular either way. */
function monthWord(iso: string): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "";
  return new Intl.DateTimeFormat("en-NG", { timeZone: TZ, month: "short" }).format(at);
}

/** One line of the person's card: the board's `.k` label on the left, what
 *  it says on the right, with the hairline rule between rows. */
function Detail({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3 border-t-[1.5px] border-rule py-2 first:border-t-0 first:pt-0">
      <dt className="ticket shrink-0 text-muted">{label}</dt>
      <dd className="min-w-0 text-right font-semibold">{value}</dd>
    </div>
  );
}

/**
 * An instant as a datetime-local box wants it, on the shop's clock.
 *
 * Built out of parts rather than by slicing an ISO string, because that
 * string is UTC and this box is read in Lagos: slicing it puts an evening
 * order an hour earlier and the fix would read as the bug.
 */
function localBox(iso: string | null): string {
  if (!iso) return "";
  const when = new Date(iso);
  if (Number.isNaN(when.getTime())) return "";

  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(when);

  const of = (type: string) => parts.find((one) => one.type === type)?.value ?? "";
  return `${of("year")}-${of("month")}-${of("day")}T${of("hour")}:${of("minute")}`;
}


/** "+234 808 034 3904", the name in capitals, the hostel, then what to pick up. */
function riderDetails(phone: string, name: string, hostel: string, items: string[] = []): string {
  const digits = String(phone ?? "").replace(/\D/g, "");
  const local = /^0\d{10}$/.test(digits) ? digits.slice(1) : /^234\d{10}$/.test(digits) ? digits.slice(3) : "";
  const number = local
    ? `+234 ${local.slice(0, 3)} ${local.slice(3, 6)} ${local.slice(6)}`
    : String(phone ?? "").trim();
  const place = String(hostel ?? "").trim();
  return [
    number,
    String(name ?? "").trim().toUpperCase(),
    /hostel/i.test(place) || place === "" ? place : `${place} hostel`,
    items.join("\n"),
  ]
    .filter(Boolean)
    .join("\n\n");
}

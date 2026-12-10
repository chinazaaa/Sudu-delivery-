import type { Metadata } from "next";
import { aisleTiles, moreTiles, featuredTiles } from "@/lib/aisle-tiles";
import { lagosToday } from "@/lib/time";
import { boxesAcross, liveOccasions, onShelf } from "@/lib/boxes";
import { readDoors, type DoorKey } from "@/lib/home-doors";
import type { Bucket } from "@/components/Home";
import { cheapestBoxes } from "@/lib/box-view";
import { naira } from "@/lib/money";
import { shelfPhotos } from "@/lib/shelf-photo";
import Home from "@/components/Home";
import LiveOrderStrip from "@/components/LiveOrderStrip";
import { currentCustomer } from "@/lib/customer-auth";
import { liveOrderFor } from "@/lib/live-order";
import { openBatches, carsOnOffer } from "@/lib/batches";
import { menuView } from "@/lib/menu";
import { listSlides } from "@/lib/slides";
import { shownSays } from "@/lib/says";
import {
  activeBands,
  googleLinks,
  safeSettings,
  whatsappLink,
  hoursByDay,
  sameDayPricing,
} from "@/lib/settings";
import { toBatchView } from "@/lib/view";
import { bandTable } from "@/lib/fees";
import { nextDeliveryDay, offerNudge, openOffers } from "@/lib/coupons";
import { floorFee } from "@/lib/offers";
import { collectedFrom, everywhere, parseAreas } from "@/lib/areas";
import { deliverySlots, slotsWorthOffering } from "@/lib/same-day";
import { nextArrival, otherWorthSaying, runArrival } from "@/lib/arrival";
import { dropLabel, nextDrop, skincareOn, skincareShop } from "@/lib/skincare";
import {
  nextDrop as nextPharmacyDrop,
  pharmacyOn,
  pharmacyShop,
} from "@/lib/pharmacy";
import { isCustom, liveRoutes, placesSaid, parcelsFrom } from "@/lib/parcels";
import { sweepGroups } from "@/lib/groups";

export const dynamic = "force-dynamic";

/** The front page is its own canonical, now that the layout says nothing. */
export const metadata: Metadata = { alternates: { canonical: "/" } };

/**
 * How many collections and occasions the front page names before it stops
 * naming them. Six is three rows on a phone, which is as much as anybody
 * scrolls past the food.
 */
const MOST_SHELVES = 6;

export default async function HomePage() {
  // Somebody opening the site is enough to close a group whose time is up, so
  // a car does not sit open because everybody in it put their phone away.
  sweepGroups();

  /*
   * Whether this browser has food on the way.
   *
   * Two small reads, and only for somebody signed in: placing an order
   * signs this browser in, so the people who have something to follow are
   * exactly the people this asks about. Everybody else is one cookie
   * check, and anything that goes wrong reads as nothing in flight.
   */
  const live = await currentCustomer()
    .then((phone) => (phone ? liveOrderFor(phone) : null))
    .catch(() => null);

  const [menu, batches, slides, settings, bands] = await Promise.all([
    menuView(),
    openBatches(),
    listSlides(),
    safeSettings(),
    activeBands(),
  ]);
  const sameDayOn = settings.same_day_on === "on";

  /*
   * The windows and the shelves, together.
   *
   * Both only want the settings and the runs, which the wave above has
   * already fetched, and neither wants anything from the other. Asked one
   * after the next they were two lots of latency on the page every single
   * visitor waits for.
   *
   * Today's times go while somebody is out driving tonight's run: one
   * driver cannot do both. Tomorrow's stay. See lib/one-driver.ts.
   */
  const [slots, packed, skincareShelf, pharmacyShelf, quotes, openers, nudge] =
    await Promise.all([
    sameDayOn
      ? hoursByDay().then((hours) =>
          carsOnOffer(
            slotsWorthOffering(
              deliverySlots(new Date(), hours, settings.order_horizon_days || 7),
              batches.map((one) => ({
                run_date: one.run_date,
                window: one.delivery_window_text,
              }))
            )
          )
        )
      : Promise.resolve([]),
    liveOccasions(),
    skincareOn(settings) ? skincareShop() : Promise.resolve(null),
    pharmacyOn(settings) ? pharmacyShop() : Promise.resolve(null),
    shownSays(settings.google_quotes),
    openOffers().catch(() => []),
    /* The promotion that is on today, for the card above the button. A
       flyer promising two thousand delivery on a Friday lands somebody on
       this page, and until now the page said nothing about it. */
    nextDeliveryDay()
      .then((day) => offerNudge(day))
      .catch(() => null),
  ]);

  /*
   * The menu without its choices.
   *
   * The front page hands the whole menu to the browser so its search box can
   * read it, and until now that meant every size, flavour and extra under
   * every dish went with it: about four thousand rows, the larger half of a
   * megabyte, downloaded by everybody who opened the shop and read by almost
   * nobody. The search reads names and descriptions; the choices are only
   * wanted the moment somebody taps a dish, and one dish's worth is fetched
   * then, in the time the sheet takes to slide up.
   *
   * The count stays, because a dish with nothing to pick still has to add in
   * one tap.
   */
  const lightMenu = menu.map((place) => ({
    ...place,
    items: place.items.map((item) => ({
      ...item,
      groups: [],
      choices: item.groups.length,
    })),
  }));

  // Read once: the tile names the routes, so it needs the whole set up.
  const parcelSetup = parcelsFrom(settings);

  const runViews = batches
    .map(toBatchView)
    .filter((one) => !one.closed && !one.full)
    .map(runArrival);
  // The one rule, asked once: a run going today, a car of its own today, a
  // run tomorrow, tomorrow's first window. Worked out here so the clock is
  // the shop's rather than the phone's.
  const decided = nextArrival(runViews, slots, lagosToday());
  // The run the sentence above actually names, where it names one. Two
  // things on the ticket read off it: the deadline, and whether this is a
  // last minute order at a car's price rather than a run's.
  const decidedRun = decided?.onARun
    ? (batches.map(toBatchView).find((one) => one.id === decided.runId) ?? null)
    : null;

  // What is packed, said as the thing itself rather than as a category.
  // Two shelves, named separately: an occasion has a date on it and a
  // collection stands there all term, and one door holding both was a door
  // that could only be called something like "boxes and gifts".
  // Every shelf as its own card, by name, rather than one door saying
  // "Collections". Nobody opens a filing cabinet: a front page is where you
  // advertise, and somebody who never knew we do a care package will only
  // find out if the words "Care package" are on the page they landed on.
  //
  // With a price, because a name is a category and a name with a price is an
  // offer. Two more queries to say "from ₦20,000, delivery in it", which is
  // sentence that gets the tap.
  /*
   * The shelves, the two counters, and what Google says, asked for at once.
   *
   * These stood in a queue down the length of the function: the shelves
   * here, the counters a hundred lines below, the quotes inside the markup
   * at the very bottom. None of them needs any of the others, so a visitor
   * was waiting four lots of latency for four things that could have been
   * fetched together. Where they are used has nothing to do with when they
   * have to be asked for.
   */
  const packedBoxes = await boxesAcross(packed.map((one) => one.id));
  // Together, because neither needs the other and this page is the one
  // thing every visitor waits for. A photograph of the best thing on each
  // shelf, because a line drawing beside a card carrying an actual pizza
  // reads as unfinished.
  const [from, photo] = await Promise.all([
    cheapestBoxes(packedBoxes).catch(() => new Map<string, number>()),
    shelfPhotos(packedBoxes).catch(() => ({}) as Record<string, string>),
  ]);

  const boxCount = new Map<string, number>();
  for (const box of packedBoxes) {
    if (box.is_extra) continue;
    boxCount.set(box.occasion_id, (boxCount.get(box.occasion_id) ?? 0) + 1);
  }

  const doorsFor = (kind: "collection" | "occasion") =>
    onShelf(packed, kind)
      // A shelf with nothing on it is not a door. It would be a card that
      // opens on an apology.
      .filter((one) => (boxCount.get(one.id) ?? 0) > 0)
      .map((one) => {
        const price = from.get(one.id);
        // The price and nothing else. The name says what it is and the card
        // is not the place to explain it: two lines of blurb made every card
        // a paragraph and the grid twice as tall.
        const said =
          price !== undefined ? `From ${naira(price)}, delivery in it` : one.blurb;
        return {
          href: `/collections/${one.slug}`,
          title: one.name,
          line: said,
          // The food on it, then its own drawing, then its shelf's. A
          // photograph of the pepperoni beats a drawing of a bucket.
          image:
            photo[one.id] ||
            one.image_url ||
            `/covers/${kind === "occasion" ? "occasions" : "collections"}.svg`,
        };
      });

  // Collections stand all term, so they lead. An occasion is the urgent one
  // and there is rarely more than one at a time.
  const shelves = [...doorsFor("collection"), ...doorsFor("occasion")];

  // Everything packed, by name, so the search can find it. Somebody typing
  // "care" means the care package, and a search that only reads the menu
  // tells them the shop has never heard of it.
  const byId = new Map(packed.map((one) => [one.id, one]));
  const packs = packedBoxes
    .filter((box) => !box.is_extra)
    .flatMap((box) => {
      const shelf = byId.get(box.occasion_id);
      if (!shelf) return [];
      return [
        {
          title: box.name,
          line: `${shelf.name}${box.serves ? ` · ${box.serves}` : ""}`,
          href: `/collections/${shelf.slug}`,
        },
      ];
    });

  // The parcel line names where it goes rather than calling itself a parcel
  // service, because nobody is looking for a parcel service: they have a
  // dress sitting in a shop in Lekki.
  // The places, not the first two routes. Listing routes read "Sangotedo to
  // PAU, PAU to Sangotedo and more", which names one town twice and makes a
  // service covering Lekki to Ikorodu look like a Sangotedo errand.
  // And anywhere else, where there is a route that asks rather than
  // charges. Four towns and a full stop reads as the whole of what we
  // carry, which sends away the parent in Epe and the box over three kilos.
  const anywhereElse = liveRoutes(parcelSetup.routes).some(isCustom)
    ? ", and anywhere else on a quote"
    : "";
  const parcelLine = parcelSetup.on
    ? `${placesSaid(parcelSetup.routes)}, to PAU and back${anywhereElse}. Its own trip, on a day we agree.`
    : "";

  // The hours, off the settings already read rather than a trip of its own.
  const dayHours = sameDayOn ? await hoursByDay() : null;

  // One car a week, on a Saturday. Empty when that shelf is off, and then the
  // page does not mention it at all.
  const skincareLine = skincareShelf
    ? `Order any day. It comes ${dropLabel(nextDrop(settings).date)}.`
    : "";

  // What a trip today would start at, where one can still be made. Medicine
  // is the counter somebody opens because they are ill now, so the card has
  // to answer "can I have it today" rather than only "which Saturday".
  const counterSlots =
    dayHours === null
      ? []
      : await carsOnOffer(
          deliverySlots(new Date(), dayHours).filter(
            (one) => one.day === "today" || one.day === "tomorrow"
          )
        );
  // Read once, for both the counter cards and the ticket at the top.
  const sameDayLadder = sameDayOn ? await sameDayPricing() : null;
  const sameDayFirst = sameDayLadder?.bands[0]?.fee ?? 0;
  const sameDayFrom = counterSlots.length > 0 ? sameDayFirst : 0;

  // The floor on the day the ticket names, and the ladder behind it.
  const arrival = floorFee(
    openers,
    decided?.onARun === false || decidedRun?.lastMinute === true
      ? sameDayFirst
      : (bands[0]?.fee ?? 0),
    decidedRun?.runDate ?? null,
    { sameDay: decided?.onARun === false, runId: decidedRun?.id }
  );
  const soonest = counterSlots.some((one) => one.day === "today") ? "today" : "tomorrow";

  // The other counter, on the same terms: a line only while it is on and
  // there is a shop with something on it.
  const pharmacyLine =
    pharmacyShelf
      ? `Saturday's car, ${dropLabel(nextPharmacyDrop(settings).date)}.` +
        (sameDayFrom > 0
          ? ` Or ${soonest}, a car of its own, from ${naira(sameDayFrom)}.`
          : "")
      : "";

  // Every door there is, keyed, so the order can be a setting rather than the
  // order somebody typed them in. A door with nothing behind it is not a
  // door: it would be a card that opens on an apology.
  const door: Record<DoorKey, Bucket[]> = {
    food: [
      {
        href: "/products",
        image: "/covers/food.svg",
        title: "Food",
        line: "Every restaurant in one list",
      },
    ],
    // Capped, because this list only grows and a front page that is forty
    // cards is a catalogue again. The rest are one door.
    shelves: [
      ...shelves.slice(0, MOST_SHELVES),
      ...(shelves.length > MOST_SHELVES
        ? [
            {
              href: "/collections",
              image: "/covers/collections.svg",
              title: "Everything else packed",
              line: `${shelves.length - MOST_SHELVES} more, all at one price with delivery in it`,
            },
          ]
        : []),
    ],
    parcel:
      parcelLine === ""
        ? []
        : [
            {
              href: "/parcel",
              image: "/covers/parcel.svg",
              title: "Send a parcel",
              line: parcelLine,
            },
          ],
    skincare:
      skincareLine === ""
        ? []
        : [
            {
              href: "/skincare",
              image: "/covers/skincare.svg",
              title: "Skincare",
              line: skincareLine,
            },
          ],
    pharmacy:
      pharmacyLine === ""
        ? []
        : [
            {
              href: "/pharmacy",
              image: "/covers/pharmacy.svg",
              title: "Pharmacy",
              line: pharmacyLine,
            },
          ],
    custom: [
      {
        href: "/custom-order",
        image: "/covers/custom.svg",
        title: "Can't find it?",
        line: "Tell us what you are looking for and we will get it for you",
      },
    ],
    group: [
      {
        href: "/group",
        image: "/covers/group.svg",
        title: "Ordering together?",
        line: "Everybody adds their own, one delivery between you",
      },
    ],
  };

  // The order, and what is switched off, both come from admin. Promoting
  // parcels for a week should not be a deploy.
  const buckets = readDoors(settings.home_order)
    .filter((row) => row.on)
    .flatMap((row) => door[row.key]);

  return (
    <>
      {/* Above the shop rather than inside it: a line of news, and
          everything that was on this page is where it was, one row down. */}
      <LiveOrderStrip order={live} />
      <Home
        starters={await aisleTiles()}
        more={await moreTiles()}
        featured={await featuredTiles()}
        pickupBanner={settings.pickup_on === "off" ? "" : settings.pickup_banner}
        askUs={whatsappLink(settings.whatsapp_number, "Hi Sudu, I'd like to order: ") ?? ""}
      // What the shop's own Google profile says, as the shop typed it in.
      // Nothing is fetched: every part of this hides itself when it is not
      // set, so the page can never show a rating nobody gave.
      google={{
        ...googleLinks(settings),
        rating: Number(settings.google_rating) || 0,
        count: Number(settings.google_reviews) || 0,
        quotes,
      }}
      iosAppId={settings.ios_app_id}
      androidPackage={settings.android_package}
      menu={lightMenu}
      slides={slides}
      // The bag of ice, so the most-bought row can leave it out. The shop
      // puts it in the cart itself whenever something needs it, so it
      // climbs that list without anybody ever having chosen it.
      iceItemId={settings.ice_item_id ?? ""}
      // When something ordered right now would land, by the one rule every
      // other way of ordering uses: a run going today while it is taking
      // orders, a car of its own today, a run tomorrow, tomorrow's first
      // window. Worked out here so the clock is the shop's.
      arriving={decided?.said ?? ""}
      // The deadline behind that sentence, where there is one. Only a run
      // has a queue to make: a car of its own is three hours from whenever
      // somebody asks for it, so there is nothing to be late for. Read off
      // the run the sentence actually names rather than the soonest one,
      // or the clock counts down to a car that is not the one being
      // offered.
      // A run that has closed and is still being shopped has no deadline
      // left to count down to, and the hurry it does have is a different
      // one: see lib/last-minute.ts.
      closesAt={decidedRun !== null && !decidedRun.lastMinute ? decidedRun.cutOffISO : ""}
      lastMinute={decidedRun?.lastMinute === true}
      // The other way, for whoever the headline does not suit. Somebody who
      // wants dinner tonight and somebody who wants it cheap both open this
      // page, and one sentence naming a run five days out sends the first of
      // them away. Worked out by asking the same rule twice, once with only
      // runs and once with only cars, so the wording cannot drift from it.
      alsoArriving={
        (() => {
          if (!decided) return null;
          const other = otherWorthSaying(
            decided,
            decided.onARun
              ? nextArrival([], slots, lagosToday())
              : nextArrival(runViews, [], lagosToday())
          );
          return other ? { said: other.said, sooner: decided.onARun } : null;
        })()
      }
      buckets={buckets}
      // Empty until somebody writes one, and then it is theirs to change
      // without a deploy. The shipped words are the two facts worth saying:
      // how long this has been running and who said it was any good.
      pitch={settings.pitch_line.trim()}
      // The hero's one sticker, and where the food comes from. Both read
      // from the shop rather than written into the headline, so an area
      // the shop stops serving stops being promised.
      award="PAU Entrepreneurship Award 2021"
      /* Where the run in the headline actually collects from, not where
         every run collects from. A car going to Lekki on Thursday is a
         different offer, and the only place that was said was inside the
         checkout, after somebody had decided we do not sell what they
         want. Two names at most: this is a ticket, not a route sheet. */
      runFrom={collectedFrom(
        decided?.onARun
          ? batches.find((one) => one.id === decided.runId)?.areas ?? ""
          : "",
        parseAreas(settings.delivery_areas)
      )}
      where={everywhere(parseAreas(settings.delivery_areas))}
      // The ladder as it is set, rather than a table written on the page.
      // A home page quoting four thousand over a checkout about to charge
      // six is worse than one that says nothing about the fee at all.
      /*
       * The fee the ticket quotes is the fee the checkout will charge.
       *
       * It always quoted the run ladder's first band, whatever the headline
       * above it said. On a day with no run the headline is a car of its
       * own, which is priced off its own ladder, so the ticket read
       * "around 4pm today" over four thousand and the checkout then asked
       * for six and a half. The comment two lines down had the right rule
       * written on it the whole time and the code underneath did not
       * follow it.
       */
      /*
       * And the promotion on the day it names, where one beats the ladder.
       *
       * The ticket's own label is "fee from", and from is a floor: on a
       * day delivery starts at two thousand, four is the shop quoting its
       * own offer four thousand too dear on the first thing anybody sees.
       * A promotion reachable by choosing a counter counts here for that
       * reason, where it would not in a figure claiming to be the price.
       *
       * The ladder goes with it, struck through, so somebody arriving
       * today reads two thousand as today rather than as normal.
       */
      todayOffer={
        nudge
          ? {
              badge: nudge.badge,
              where: nudge.where,
              said: nudge.said,
              headline: nudge.headline,
              standing: nudge.standing,
            }
          : null
      }
      arrivalFee={arrival.fee}
      arrivalWas={arrival.was ?? 0}
      fees={bandTable(null, bands).map((row, at, all) => ({
        label: row.label,
        fee: row.fee,
        each: at === all.length - 1 ? (bands[bands.length - 1]?.perItem ?? 0) : 0,
      }))}
      areaExtras={parseAreas(settings.delivery_areas)
        .filter((one) => one.id !== "" && one.runExtra > 0)
        .map((one) => ({ name: one.name, extra: one.runExtra }))}
      // The boxes by name, so a search for "care" finds the care package
      // rather than reporting that nothing matches.
      packs={packs}
      />
    </>
  );
}

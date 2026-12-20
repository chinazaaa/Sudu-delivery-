import { notFound, permanentRedirect, redirect } from "next/navigation";
import Link from "next/link";

import { boxesOf, isTimed, occasionBySlug, type Shelf } from "@/lib/boxes";
import { furthest, soonestStandard } from "@/lib/box-day";
import { SYMBOL, moniesOn, rateFor } from "@/lib/abroad";
import { boxViews, whenOptions, type BoxView, type WhenOption } from "@/lib/box-view";
import { hostelNames } from "@/lib/hostels";
import { currentCustomer, customerDetails } from "@/lib/customer-auth";
import { safeSettings } from "@/lib/settings";
import { namedPromoters } from "@/lib/promoters";
import { WHO_COOKIE } from "@/lib/came-from";
import { cookies } from "next/headers";
import { lagosToday, whenLabel } from "@/lib/time";
import { ESTIMATE_NOTE } from "@/lib/arrival";
import OccasionBoxes from "@/components/OccasionBoxes";
import HelpLine from "@/components/HelpLine";
import AskParents from "@/components/AskParents";
import CurateBox from "@/components/CurateBox";
import NoSeasonDecor from "@/components/NoSeasonDecor";
import PriceHolds from "@/components/PriceHolds";

/**
 * One collection or occasion, and the boxes packed for it.
 *
 * Everything worked out on the server: what is in each box, what it costs
 * off today's menu, and every way it could get there. The page that follows
 * only has to let somebody point at one.
 *
 * It answers on both words. A thing shows at its own word and sends anybody
 * who arrived by the other one there, so every link ever sent still works
 * and Google is never told the same boxes live at two addresses.
 */
/** Where the site lives. A message going into somebody else's phone cannot
 *  carry a relative link. */
const SITE = process.env.NEXT_PUBLIC_SITE_URL || "https://sudu.store";

const cars = async (
  occasion: Parameters<typeof whenOptions>[0],
  boxes: Parameters<typeof whenOptions>[1][]
): Promise<WhenOption[]> => {
  if (boxes.length === 0) return [];
  try {
    return await whenOptions(occasion, boxes[0]);
  } catch {
    return [];
  }
};

export default async function BoxDetail({
  slug,
  kind,
  base,
  elsewhere,
  back,
}: {
  slug: string;
  /** The shelf this route is for. Anything else here belongs at `elsewhere`. */
  kind: Shelf | "all";
  base: string;
  /** Where the other shelf keeps its things. */
  elsewhere: string;
  /** What the way back up is called. */
  back: string;
}) {
  const occasion = await occasionBySlug(slug);
  if (!occasion || !occasion.active) notFound();

  /*
   * A day that has been.
   *
   * The home page and the shelf list already drop a timed occasion the
   * moment its day passes, which is the whole reason they are timed. Its
   * own address did not: Halloween stayed open at /collections/halloween
   * into November, showing boxes nothing could deliver, for anybody holding
   * a link somebody sent them in October.
   *
   * Sent up to the shelf list rather than refused, because the person
   * following that link still wants a box, and a temporary redirect because
   * the shelf comes back next year at the same address.
   *
   * Carrying which shelf it was, so the list can say so in a line. Landing
   * on every box in the shop with no explanation reads as a broken link.
   */
  if (occasion.happens_at && new Date(occasion.happens_at).getTime() < Date.now()) {
    redirect(`${base}?gone=${encodeURIComponent(occasion.slug)}`);
  }
  // One address for both kinds now, so there is nothing to send anybody to.
  if (kind !== "all" && occasion.kind !== kind) {
    permanentRedirect(`${elsewhere}/${occasion.slug}`);
  }

  const boxes = await boxesOf(occasion.id);
  const signedIn = await currentCustomer();

  // Everything the page needs, asked for at once. Each of these is a trip
  // to a database in London, and done one after another they were what made
  // opening a box feel like waiting.
  //
  // Pricing reads the menu and the cars read the runs, and both throw if the
  // database so much as blinks. A throw here is the error boundary, which is
  // a stranger's page where an offer should be, so the worst any of this may
  // do is show fewer boxes or no times.
  const [views, when, hostels, promoters, me, settings] = await Promise.all([
    boxViews(boxes).catch((): BoxView[] => []),
    cars(occasion, boxes),
    hostelNames().catch((): string[] => []),
    namedPromoters().catch(() => [] as { code: string; name: string }[]),
    signedIn ? customerDetails(signedIn).catch(() => null) : Promise.resolve(null),
    safeSettings(),
  ]);

  // Who sent them, off a promoter's own link. Checked against the live list:
  // it arrives in a cookie, and a cookie is whatever somebody typed into it.
  const fromLink = (await cookies()).get(WHO_COOKIE)?.value ?? "";
  const sentBy = promoters.find((one) => one.code === fromLink)?.code ?? "";

  return (
    <div className="-mt-4">
      {/* The board's head for a shelf: Ink with the speed stripes, the trail
          back in ticket type, the name of the thing as big as the page
          allows, and the three things that are true of every box on it. */}
      <header className="bleed relative overflow-hidden bg-ink text-shell">
        <span
          aria-hidden
          className="absolute inset-y-0 -right-10 w-[34%] opacity-85"
          style={{
            background:
              "repeating-linear-gradient(-60deg,#e5321d 0 7px,transparent 7px 16px)",
          }}
        />
        <div className="shell relative flex flex-col gap-4 pb-9 pt-6 sm:gap-5 sm:pb-12 sm:pt-7">
          <nav aria-label="Breadcrumb" className="ticket flex gap-2 text-[#b9b0a5]">
            <Link href="/" className="text-[#b9b0a5] hover:text-volt">
              Home
            </Link>
            <span aria-hidden>/</span>
            <Link href={base} className="text-[#b9b0a5] hover:text-volt">
              {back}
            </Link>
            <span aria-hidden>/</span>
            <span className="text-volt">{occasion.name}</span>
          </nav>

          <h1 className="break-words font-display text-[min(10vw,2.75rem)] font-black uppercase leading-[0.84] sm:text-[clamp(2.5rem,5vw,4rem)]">
            {occasion.name}
          </h1>

          {occasion.blurb !== "" && (
            <p className="max-w-[560px] text-[17px] leading-snug text-rail-text sm:text-xl">
              {occasion.blurb}
            </p>
          )}

          {/* What is true of every box on this shelf, said once at the top
              rather than repeated on each of them. */}
          <div className="flex flex-wrap gap-2">
            {isTimed(occasion) && occasion.happens_at && (
              <span className="ticket bg-brand px-2.5 py-1.5 text-white">
                {occasion.when_word} {whenLabel(occasion.happens_at)}
              </span>
            )}
            <span className="ticket bg-volt px-2.5 py-1.5 text-ink">
              {views.some((one) => one.contents.length > 0)
                ? "Delivery by location"
                : "Delivery in every box"}
            </span>
            <span className="ticket border-2 border-shell px-2.5 py-1.5">
              Fully customisable
            </span>
            {views.length > 0 && (
              <span className="ticket border-2 border-shell px-2.5 py-1.5">
                {views.length} box{views.length === 1 ? "" : "es"}
              </span>
            )}
          </div>
        </div>
      </header>

      {/* A shelf dressed for its own season keeps the shop's decoration
          while the shop is wearing that season, and drops it while the shop
          is wearing another one. Bats over a hamper read as a page nobody
          looked at; trees over one read as a shop dressed for what it is
          selling. */}
      {wrongSeason(occasion.season, settings.season) && <NoSeasonDecor />}

      <div className="flex flex-col gap-8 py-8 lg:flex-row lg:items-start lg:gap-8 lg:py-10">
        <div className="min-w-0 flex-1 space-y-4">
      {/* Said once at the top of the shelf, where somebody is deciding
          whether to buy now or think about it next month. */}
      <PriceHolds until={occasion.price_holds_until} today={lagosToday()} />
      {views.length === 0 ? (
        <p className="card text-sm text-muted">
          Nothing is packed for this one yet.{" "}
          <Link href="/products" className="font-semibold text-brand">
            Order off the menu
          </Link>{" "}
          in the meantime.
        </p>
      ) : (
        <OccasionBoxes
          slug={occasion.slug}
          boxes={views}
          when={when}
          /* A thing with a whistle picks a real car. Everything else picks a
             date, because a care package is found, bought and packed before
             anybody drives it anywhere. */
          /* A shelf with a season of its own picks a plain date inside it,
             not one of this week's runs. See Occasion.starts_at. */
          timed={isTimed(occasion) && occasion.starts_at === null}
          hint={occasion.custom_hint}
          monies={moniesOn(settings).map((code) => ({
            code,
            label: code === "GBP" ? "Pounds" : "Dollars",
            symbol: SYMBOL[code],
            rate: rateFor(settings, code),
          }))}
          today={lagosToday()}
          /* Inside the shelf's own season where it has one: a hamper
             ordered in October is wanted in December, and the picker was
             offering tomorrow because tomorrow is what the runs know
             about. Never sooner than the shop can pack either way. */
          soonest={
            occasion.starts_at
              ? (occasion.starts_at.slice(0, 10) > soonestStandard()
                  ? occasion.starts_at.slice(0, 10)
                  : soonestStandard())
              : soonestStandard()
          }
          latest={
            occasion.starts_at && occasion.happens_at
              ? occasion.happens_at.slice(0, 10)
              : furthest()
          }
          hostels={hostels}
          promoters={promoters.map((one) => ({ code: one.code, name: one.name }))}
          sentBy={sentBy}
          me={me}
          note={ESTIMATE_NOTE}
          /* Only a thing with a whistle can run out of ways to arrive. A
             collection always has one: pick a day, or let us agree one. */
          shut={isTimed(occasion) && when.length === 0}
          /* A shelf with a season has no standing order on it: nobody wants
             a Christmas hamper again every month. */
          seasonal={occasion.starts_at !== null}
          whatsapp={settings.whatsapp_number}
        />
      )}

      {/* Under the boxes, where somebody has just read all of them and not
          found the one they wanted. A shelf holds what the shop decided to
          pack, which is most of what anybody wants and never all of it. */}
      <CurateBox
        shelf={occasion.name}
        /* Not the shelf's change-hint: that is an example of changing a box
           that exists, and nothing exists yet at this point. */
        hint=""
        thing={occasion.item_word}
        whatsapp={settings.whatsapp_number}
      />

        </div>

        {/* The board's right column: the way to get somebody else to pay for
            it, and the way to reach us about it. */}
        <aside className="flex shrink-0 flex-col gap-4 lg:w-[320px]">
          {/* On every shelf, not only the collections. It was held back from
              the occasions on the grounds that nobody asks their mother to
              pay for the girls' night, which is true of some of them and
              not of others, and the ones it is not true of were the ones
              being denied the message. Somebody who does not want to send
              it does not send it. */}
          {views.length > 0 && (
            <AskParents
              what={occasion.name}
              href={`${SITE}${base}/${occasion.slug}?utm_source=whatsapp`}
            />
          )}
          <HelpLine
            number={settings.whatsapp_number}
            about="a box"
            card
            heading="Something wrong with a box?"
          />
          <Link href={elsewhere} className="btn-quiet w-full">
            All the boxes
          </Link>
        </aside>
      </div>
    </div>
  );
}

/**
 * Whether the decoration drifting over the shop belongs on this shelf.
 *
 * Only a shelf with a season of its own asks: everything else takes
 * whatever the shop is wearing, because a pumpkin over a care package is
 * the shop being dressed up and not a mistake. A shelf that is itself an
 * occasion is a different case, and the only wrong answer is somebody
 * else's season on top of it.
 */
function wrongSeason(shelfSeason: string, shopSeason: string): boolean {
  const mine = shelfSeason.trim().toLowerCase();
  if (mine === "") return false;
  const shop = shopSeason.trim().toLowerCase();
  return shop !== "" && shop !== mine;
}

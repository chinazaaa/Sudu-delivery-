import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import Empty from "@/components/Empty";
import ProductGrid from "@/components/ProductGrid";
import { optionGroupsFor } from "@/lib/menu";
import { browseProducts, productFacets } from "@/lib/products";
import { safeSettings } from "@/lib/settings";
import { deliveryOffers } from "@/lib/coupons";
import DeliveryOffers from "@/components/DeliveryOffers";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Deals on at the counters",
  description:
    "What the restaurants around Sangotedo have cut this week, delivered to " +
    "Pan-Atlantic University. Their sale price, ours too, for as long as it " +
    "runs.",
  alternates: { canonical: "/deals" },
};

type Asked = {
  /** A restaurant id. */
  place?: string;
  sort?: string;
};

/**
 * What the counters have cut.
 *
 * Black Friday belongs to the restaurants: one does a third off a bucket,
 * the next halves a pizza. When their price falls ours falls with it, and
 * this is the one page where all of that is in a list rather than scattered
 * across eleven menus nobody is going to open one by one.
 *
 * Biggest saving first, because that is the order somebody reads a sale in.
 * Everything here has an end date on it, so the day a counter goes back to
 * its usual price this page empties itself with nothing to switch off.
 */
export default async function DealsPage({
  searchParams,
}: {
  searchParams: Promise<Asked>;
}) {
  const asked = await searchParams;
  const sort =
    asked.sort === "cheap" || asked.sort === "dear" || asked.sort === "az"
      ? asked.sort
      : "";

  // A link to one kitchen's deals that has none left, with deals elsewhere:
  // send them to the deals that are there rather than to an empty page.
  if (asked.place) {
    const here = await browseProducts({ deals: true, place: asked.place, page: 1, upTo: true });
    if (here.total === 0) {
      const elsewhere = await browseProducts({ deals: true, page: 1, upTo: true });
      if (elsewhere.total > 0) redirect("/deals");
    }
  }

  const [{ products, total }, facets, settings, fares] = await Promise.all([
    browseProducts({
      deals: true,
      place: asked.place,
      sort,
      page: 1,
      upTo: true,
    }),
    productFacets(asked.place),
    safeSettings(),
    /* The other half of the bill. A sale page that only knows about the
       counters' own price cuts answers half the question somebody came
       here with. */
    deliveryOffers().catch(() => []),
  ]);

  /*
   * A word for the week it is, where there is one.
   *
   * Black Friday is a fortnight of the year and this page is not: counters
   * cut prices in March too, and a page headed Black Friday in March is a
   * page nobody believes. So the headline is typed in admin and emptying
   * the box takes it off, leaving the page exactly as it is the rest of
   * the time.
   */
  const headline = (settings.deals_headline ?? "").trim();

  const groups = await optionGroupsFor(products.map((one) => one.id));
  const cards = products.map((one) => ({
    category: one.category,
    item: {
      id: one.id,
      href: one.href,
      name: one.name,
      price: one.price,
      wasPrice: one.wasPrice ?? 0,
      dealLeft: one.dealLeft ?? "",
      available: true,
      imageUrl: one.imageUrl,
      description: one.description,
      categoryId: one.categoryId,
      containerPct: one.containerPct,
      onlyDays: one.onlyDays ?? "",
      onlyOn: one.onlyOn ?? "",
      orderedCount: 0,
      groups: groups.get(one.id) ?? [],
    },
    restaurant: {
      id: one.restaurantId,
      href: one.slug || one.restaurantId,
      name: one.restaurant,
      logoUrl: "",
      bannerUrl: "",
      brandHex: "",
      drawing: "",
      closedDays: "",
      areaId: "",
    },
  }));

  /** Only the kitchens that actually have a deal on, so the row of
   *  filters is not mostly dead ends. Worked out from every deal, not from
   *  the ones left after choosing a kitchen: it was read off the narrowed
   *  list, so picking a kitchen left one chip, and one chip is no row at
   *  all, and the row vanished the moment somebody used it. */
  const everyDeal = asked.place
    ? (await browseProducts({ deals: true, page: 1, upTo: true })).products
    : products;
  const places = facets.places.filter((one) =>
    everyDeal.some((item) => item.restaurantId === one.id)
  );

  /* Narrowed by the kitchen chip like everything else on the page: an
     offer that does not reach the counter being looked at is not an
     answer to the question being asked. An offer on every kitchen always
     stands. */
  const onOffer = asked.place
    ? fares.filter(
        (one) =>
          one.places.length === 0 ||
          one.places.some((place) => place.id === asked.place)
      )
    : fares;

  const link = (change: Partial<Asked>) => {
    const now = new URLSearchParams();
    for (const [key, value] of Object.entries({ ...asked, ...change })) {
      if (!value || value === "") continue;
      now.set(key, String(value));
    }
    const query = now.toString();
    return query === "" ? "/deals" : `/deals?${query}`;
  };

  return (
    <div className="space-y-4 pb-10">
      <header className="space-y-2">
        {headline !== "" && (
          <span className="ticket text-brand-dark">{headline}</span>
        )}
        <h1 className="font-display text-[min(11vw,3rem)] font-black uppercase leading-[0.95] sm:text-[clamp(3rem,6vw,4.5rem)]">
          Deals
        </h1>
        <p className="text-[15px] leading-relaxed text-muted">
          Sales, day deals, combos and offers from the kitchens.
        </p>
      </header>

      <DeliveryOffers offers={onOffer} />

      {total === 0 ? (
        <Empty icon="bag" title="No deals right now" href="/products" action="Browse the menu">
          The kitchens run these, so some weeks there are none.
        </Empty>
      ) : (
        <>
          {/* Filter by kitchen and by price. Nothing else: a sale list is
              short, and a row of chips longer than the list it filters is
              a page about its own controls. */}
          <div className="space-y-2">
            {(places.length > 1 || asked.place) && (
              <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1">
                <Link
                  href={link({ place: "" })}
                  className={`chip shrink-0 ${
                    asked.place ? "border-black/10 bg-white" : "border-ink bg-ink text-white"
                  }`}
                >
                  Everything
                </Link>
                {places.map((one) => (
                  <Link
                    key={one.id}
                    href={link({ place: one.id })}
                    className={`chip shrink-0 ${
                      asked.place === one.id
                        ? "border-ink bg-ink text-white"
                        : "border-black/10 bg-white"
                    }`}
                  >
                    {one.name}
                  </Link>
                ))}
              </div>
            )}

            <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1">
              {(
                [
                  ["", "Biggest saving"],
                  ["cheap", "Cheapest"],
                  ["dear", "Dearest"],
                  ["az", "A to Z"],
                ] as const
              ).map(([value, said]) => (
                <Link
                  key={value || "off"}
                  href={link({ sort: value })}
                  className={`chip shrink-0 ${
                    sort === value
                      ? "border-ink bg-ink text-white"
                      : "border-black/10 bg-white"
                  }`}
                >
                  {said}
                </Link>
              ))}
            </div>
          </div>

          <p className="ticket text-muted">
            {total} {total === 1 ? "deal" : "deals"}
          </p>

          <ProductGrid items={cards} />

          {/* Somewhere to go from here, so the list is never a dead end. */}
          <div className="flex flex-wrap gap-2 pt-2">
            <Link href="/" className="btn-primary px-5 py-3 text-sm">
              See all restaurants
            </Link>
            <Link href="/products" className="btn-quiet px-5 py-3 text-sm">
              Browse every dish
            </Link>
          </div>
        </>
      )}
    </div>
  );
}

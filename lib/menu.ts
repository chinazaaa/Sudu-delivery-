import { cache } from "react";
import { dealLeft, sellingNow, wasPrice, type DealRow } from "./deals";

import { unstable_cache } from "next/cache";
import { onlyDaysSaid } from "./only-days";
import { blockedByOff, offNamesFor, restaurantsOf } from "./off-items";
import { onTheMenu } from "./shelf";
import { closedWord } from "./open-days";
import { db } from "./supabase";
import { pctOf } from "./containers";
import { key as priceKey } from "./pricing";
import type { ItemView, MenuView, OptionGroupView } from "./view";
import type {
  ItemOption,
  MenuCategory,
  MenuItem,
  OptionGroup,
  Restaurant,
} from "./types";

/** The customer menu: active restaurants, their categories, items and choices. */
async function readMenu(): Promise<MenuView[]> {
  const { data: restaurants, error } = await db()
    .from("restaurants")
    .select("*")
    .eq("active", true)
    .order("sort_order")
    .order("name");
  if (error) throw new Error(error.message);

  // Skincare is the same shop on a different day, and two thousand products
  // under the restaurants would bury the food. Filtered here rather than in
  // the query, because a database that has not had the migration yet has no
  // kind column and naming one errors the whole statement.
  const places = ((restaurants ?? []) as Restaurant[]).filter((one) =>
    onTheMenu(one.kind)
  );
  if (places.length === 0) return [];

  const ids = places.map((r) => r.id);
  const [categoryRows, menuItems] = await Promise.all([
    everyRow<MenuCategory>((from, to) =>
      db()
        .from("menu_categories")
        .select("*")
        .in("restaurant_id", ids)
        .order("sort_order")
        .order("id")
        .range(from, to)
    ),
    everyRow<MenuItem>((from, to) =>
      db()
        .from("menu_items")
        .select("*")
        .in("restaurant_id", ids)
        .order("sort_order")
        .order("id")
        .range(from, to)
    ),
  ]);

  const groupsByItem = await optionGroupsFor(
    menuItems.map((i) => i.id),
    Object.fromEntries(menuItems.map((i) => [i.id, sellingNow(i)])),
    Object.fromEntries(menuItems.map((i) => [i.id, i.name]))
  );

  return places.map((restaurant) => ({
    restaurant: {
      id: restaurant.id,
      href: restaurant.slug || restaurant.id,
      name: restaurant.name,
      logoUrl: restaurant.logo_url ?? "",
      bannerUrl: restaurant.banner_url ?? "",
      brandHex: restaurant.brand_hex ?? "",
      drawing: (restaurant.drawing as string | null) ?? "",
      closedDays: closedWord(restaurant.open_days),
      areaId: (restaurant.area ?? "").trim(),
    },
    categories: categoryRows
      .filter((c) => c.restaurant_id === restaurant.id)
      .map((c) => ({ id: c.id, name: c.name, aisle: c.aisle ?? "" })),
    items: menuItems
      .filter((i) => i.restaurant_id === restaurant.id)
      .map(
        (i): ItemView => ({
          id: i.id,
          href: i.slug || i.id,
          name: i.name,
          price: sellingNow(i),
          wasPrice: wasPrice(i),
          dealLeft: dealLeft(i),
          available: i.available,
          onlyDays: onlyDaysSaid(i.only_days),
          onlyOn: i.only_days ?? "",
          imageUrl: i.image_url ?? "",
          description: i.description ?? "",
          categoryId: i.category_id ?? null,
          containerPct: pctOf(i),
          orderedCount: i.ordered_count ?? 0,
          groups: groupsByItem.get(i.id) ?? [],
        })
      ),
  }));
}

/** The most rows one request comes back with, whatever it was asked for. */
const PAGE = 1000;

/**
 * Every row a query has, rather than the first thousand of them.
 *
 * The database answers with at most a thousand rows and says nothing about
 * the rest, so a menu that grew past that came back short and silent: two
 * hundred and thirty seven dishes were simply not on the shop, and opening
 * one by its link was a 404 on a dish that plainly exists in admin.
 *
 * Ordered by id as well as by whatever the caller asked for, because rows
 * that tie have no order of their own, and pages taken out of an order that
 * is not total can repeat one row and lose another.
 */
async function everyRow<T>(
  page: (from: number, to: number) => PromiseLike<{
    data: unknown[] | null;
    error: { message: string } | null;
  }>
): Promise<T[]> {
  const rows: T[] = [];
  for (let at = 0; ; at += PAGE) {
    const { data, error } = await page(at, at + PAGE - 1);
    if (error) throw new Error(error.message);
    const batch = (data ?? []) as T[];
    rows.push(...batch);
    if (batch.length < PAGE) return rows;
  }
}

/**
 * Ids in mouthfuls a query string can hold. A hundred uuids is about four
 * kilobytes, which every layer between here and the database accepts, and it
 * also keeps each answer well under the thousand rows one request returns.
 */
function inBatches(ids: string[], size = 100): string[][] {
  const batches: string[][] = [];
  for (let at = 0; at < ids.length; at += size) batches.push(ids.slice(at, at + size));
  return batches;
}

/** Option groups with their options, keyed by item. */
export async function optionGroupsFor(
  itemIds: string[],
  /** What each item costs before its choices, so a halves choice standing
   *  for a whole pizza can be priced off that pizza rather than off a
   *  number typed beside it. Without it a link reads as nothing and the
   *  choice is worth what it says, which is the old behaviour. */
  priceOf: Record<string, number> = {},
  /** Those items' names, so admin can say which one a choice is tied to. */
  nameOf: Record<string, string> = {}
): Promise<Map<string, OptionGroupView[]>> {
  const byItem = new Map<string, OptionGroupView[]>();
  if (itemIds.length === 0) return byItem;

  // One `in()` holding every id on the shop is tens of kilobytes of query
  // string, and the database refuses it. Asking for a whole menu then quietly
  // returned no options at all, so a combo that must ask which drink came
  // through as a plain item at the wrong price. Ask in batches, and let a
  // real failure be a failure rather than an empty answer.
  //
  // Paged as well as batched. A hundred items can ask more than a thousand
  // questions between them, and a hundred groups can hold two thousand
  // choices, and the answer stops at a thousand without saying so: the dish
  // arrives asking which sauce with half the sauces missing.
  const groupRows: OptionGroup[] = [];
  for (const batch of inBatches(itemIds)) {
    groupRows.push(
      ...(await everyRow<OptionGroup>((from, to) =>
        db()
          .from("item_option_groups")
          .select("*")
          .in("menu_item_id", batch)
          .order("sort_order")
          .order("id")
          .range(from, to)
      ))
    );
  }
  if (groupRows.length === 0) return byItem;

  const optionRows: ItemOption[] = [];
  for (const batch of inBatches(groupRows.map((g) => g.id))) {
    optionRows.push(
      ...(await everyRow<ItemOption>((from, to) =>
        db()
          .from("item_options")
          .select("*")
          .in("group_id", batch)
          .order("sort_order")
          .order("id")
          .range(from, to)
      ))
    );
  }

  // Every item that a halves choice stands for, with what each of its own
  // choices adds. Built off the rows already in hand: the pizza behind half
  // a half and half is on the same menu as the half and half.
  const stands = new Map<string, { base: number; delta: Record<string, number> }>();
  const linked = [
    ...new Set(
      optionRows
        .map((o) => (o as { as_item_id?: string | null }).as_item_id)
        .filter((id): id is string => Boolean(id))
    ),
  ];
  // Asked for rather than assumed. A page that looks up the groups for
  // twenty-four products without handing over their prices would otherwise
  // read every half as nothing, and the screen would offer a pizza at ₦0,
  // which is exactly the shape of mistake this whole rule exists to stop.
  const unknown = linked.filter((id) => priceOf[id] === undefined);
  if (unknown.length > 0) {
    try {
      const { data } = await db()
        .from("menu_items")
        .select("id, name, price_food")
        .in("id", unknown);
      for (const row of (data ?? []) as { id: string; name: string; price_food: number }[]) {
        priceOf = { ...priceOf, [row.id]: Number(row.price_food ?? 0) };
        nameOf = { ...nameOf, [row.id]: row.name ?? "" };
      }
    } catch {
      // Nothing to be done here, and the loop below leaves the price out
      // rather than inventing one.
    }
  }

  // The same for their own choices, which carry the size step: the linked
  // pizza is only in the rows above when the page happened to ask for its
  // whole shop, and a half priced without its size is a large sold as a
  // medium.
  const missing = linked.filter((id) => !groupRows.some((g) => g.menu_item_id === id));
  const extraGroups: OptionGroup[] = [];
  const extraOptions: ItemOption[] = [];
  if (missing.length > 0) {
    try {
      const { data: gs } = await db()
        .from("item_option_groups")
        .select("*")
        .in("menu_item_id", missing);
      extraGroups.push(...((gs ?? []) as OptionGroup[]));
      if (extraGroups.length > 0) {
        const { data: os } = await db()
          .from("item_options")
          .select("*")
          .in("group_id", extraGroups.map((g) => g.id));
        extraOptions.push(...((os ?? []) as ItemOption[]));
      }
    } catch {
      /* Left out rather than guessed at. */
    }
  }

  const everyGroup = [...groupRows, ...extraGroups];
  const everyOption = [...optionRows, ...extraOptions];

  for (const id of linked) {
    const delta: Record<string, number> = {};
    for (const group of everyGroup.filter((g) => g.menu_item_id === id)) {
      for (const option of everyOption.filter((o) => o.group_id === group.id)) {
        delta[priceKey(group.name, option.name)] = Number(option.price_delta ?? 0);
      }
    }
    stands.set(id, { base: Number(priceOf[id] ?? 0), delta });
  }

  // A choice that is the name of an item switched off is off too.
  const shopOf = await restaurantsOf(groupRows.map((g) => g.menu_item_id));
  const offIn = await offNamesFor([...shopOf.values()]);

  for (const group of groupRows) {
    const dearest = (group as { pricing?: string }).pricing === "dearest";
    const offHere = offIn.get(shopOf.get(group.menu_item_id) ?? "") ?? [];
    const view: OptionGroupView = {
      id: group.id,
      name: group.name,
      required: group.required,
      maxSelect: group.max_select,
      dearest,
      options: optionRows
        .filter((o) => o.group_id === group.id)
        .map((o) => {
          const stood = (o as { as_item_id?: string | null }).as_item_id;
          return {
            id: o.id,
            name: o.name,
            priceDelta: o.price_delta,
            /* What it adds at the till, for the admin screen. Nought is
               nobody having said, and the run sheet works it out from the
               markup instead. */
            priceCost: Number((o as { price_cost?: number | null }).price_cost ?? 0),
            available: o.available && !blockedByOff(o.name, offHere),
            asItem: stood ? stands.get(stood) ?? null : null,
            asItemName: stood ? nameOf[stood] ?? "" : "",
          };
        }),
    };
    byItem.set(group.menu_item_id, [...(byItem.get(group.menu_item_id) ?? []), view]);
  }
  return byItem;
}

/**
 * One restaurant's menu. The restaurant page used to load every restaurant,
 * every item and every option in the system to show one of them, which is why
 * it felt slow to open.
 */
/** A uuid, as opposed to a name somebody can read. */
const looksLikeId = (value: string) =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

async function readMenuFor(ref: string): Promise<MenuView | null> {
  // By name first, because that is what links say now, and by id as well,
  // because every link ever sent says that and none of them may break.
  const find = (byId: boolean) =>
    db()
      .from("restaurants")
      .select("*")
      .eq(byId ? "id" : "slug", ref)
      .eq("active", true)
      .maybeSingle();

  let { data, error } = looksLikeId(ref) ? await find(true) : await find(false);
  // A database without the column yet answers with an error rather than
  // nothing, and a shop that cannot show a menu because a migration has not
  // been run is worse than one with ugly links.
  if (error && !looksLikeId(ref)) ({ data } = await find(true));

  const restaurant = data as Restaurant | null;
  if (!restaurant) return null;
  // The skincare shelf is not a restaurant page. Two thousand products with
  // a food cart under them is how a cleanser ends up on the afternoon run,
  // priced by the food ladder, arriving on a day nobody said.
  // Our own shelf is not a restaurant page either: it is the cupboard the
  // boxes are packed out of, and it has no front door.
  if (!onTheMenu(restaurant.kind)) return null;
  const restaurantId = restaurant.id;

  const [categoryRows, menuItems] = await Promise.all([
    everyRow<MenuCategory>((from, to) =>
      db()
        .from("menu_categories")
        .select("*")
        .eq("restaurant_id", restaurantId)
        .order("sort_order")
        .order("id")
        .range(from, to)
    ),
    everyRow<MenuItem>((from, to) =>
      db()
        .from("menu_items")
        .select("*")
        .eq("restaurant_id", restaurantId)
        .order("sort_order")
        .order("id")
        .range(from, to)
    ),
  ]);

  const groupsByItem = await optionGroupsFor(
    menuItems.map((i) => i.id),
    Object.fromEntries(menuItems.map((i) => [i.id, sellingNow(i)])),
    Object.fromEntries(menuItems.map((i) => [i.id, i.name]))
  );

  return {
    restaurant: {
      id: restaurant.id,
      href: restaurant.slug || restaurant.id,
      name: restaurant.name,
      logoUrl: restaurant.logo_url ?? "",
      bannerUrl: restaurant.banner_url ?? "",
      brandHex: restaurant.brand_hex ?? "",
      drawing: (restaurant.drawing as string | null) ?? "",
      closedDays: closedWord(restaurant.open_days),
      areaId: (restaurant.area ?? "").trim(),
    },
    categories: categoryRows.map((c) => ({ id: c.id, name: c.name, aisle: c.aisle ?? "" })),
    items: menuItems.map(
      (i): ItemView => ({
        id: i.id,
        href: i.slug || i.id,
        name: i.name,
        price: sellingNow(i),
        wasPrice: wasPrice(i),
        dealLeft: dealLeft(i),
        available: i.available,
        onlyDays: onlyDaysSaid(i.only_days),
        onlyOn: i.only_days ?? "",
        imageUrl: i.image_url ?? "",
        description: i.description ?? "",
        categoryId: i.category_id ?? null,
          containerPct: pctOf(i),
          orderedCount: i.ordered_count ?? 0,
        groups: groupsByItem.get(i.id) ?? [],
      })
    ),
  };
}

/**
 * Just the names, for the navigation bar. Never throws during a build.
 *
 * Read once per request. The bar is on every page and so is the footer, and
 * nine rows fetched nine times is nine waits for one unchanging list.
 */
/**
 * What each counter sells, as admin typed it: "pizza, ice cream".
 *
 * Its own read rather than a column on `openRestaurants`, because that
 * list is on every page in the shop and this is wanted in one place. Empty
 * where the column has not been added yet, which leaves everything
 * reading it falling back to the counter's name.
 */
export const kitchenTags = cache(async function kitchenTags(): Promise<
  Record<string, string>
> {
  const { data, error } = await db().from("restaurants").select("id, tags");
  if (error) return {};
  return Object.fromEntries(
    ((data ?? []) as { id: string; tags?: string | null }[]).map((one) => [
      one.id,
      String(one.tags ?? ""),
    ])
  );
});

export const openRestaurants = cache(async function openRestaurants(): Promise<
  { id: string; name: string; href: string }[]
> {
  // The column list is decided at run time, so the query builder cannot know
  // the shape and neither can the types. The rows are read defensively below.
  const read = (columns: string) =>
    db()
      .from("restaurants")
      .select(columns)
      .eq("active", true)
      .order("sort_order")
      .order("name")
      .overrideTypes<{ id: string; name: string; slug?: string | null; kind?: string }[]>();

  try {
    // Every column this wants, then fewer, then fewest. A database that has
    // not had a migration run does not have the column, and naming one it
    // does not have errors the whole statement rather than that one field.
    let { data, error } = await read("id, name, slug, kind");
    if (error) ({ data, error } = await read("id, name, slug"));
    if (error) ({ data } = await read("id, name"));

    return (data ?? [])
      // The skincare shelf is not a restaurant somebody forgot the drinks
      // from. It has its own page, its own basket and its own day.
      .filter((one) => onTheMenu(one.kind))
      .map((one) => ({
        id: one.id,
        name: one.name,
        href: one.slug || one.id,
      }));
  } catch {
    return [];
  }
});


/**
 * The menu, read once a minute rather than once a visitor.
 *
 * Nine restaurants and getting on for eight hundred items is a lot to fetch
 * and a lot to send, and it is the same for everybody. Admin clears this the
 * moment anything changes, so the minute only ever covers a stretch where
 * nothing has.
 */
export const menuView = unstable_cache(readMenu, ["menu-view"], {
  revalidate: 60,
  tags: ["menu"],
});

export const menuViewFor = unstable_cache(readMenuFor, ["menu-view-for"], {
  revalidate: 60,
  tags: ["menu"],
});

/**
 * What everything costs right now, by id.
 *
 * A cart keeps the price a thing had when it went in, which is the right
 * way round for an order already placed and the wrong way round for a
 * basket somebody left open for a week. A cart saved while a menu was
 * half imported still showed nothing at all, and the first honest number
 * anybody saw was at the checkout, where the server prices it properly.
 *
 * Two small maps rather than the whole menu: ids and numbers, a few
 * kilobytes, enough to put a stale basket right before anybody is
 * surprised by it.
 */
async function readPrices(): Promise<{
  item: Record<string, number>;
  option: Record<string, number>;
  /** Options that are a half of something rather than an extra on it. A
   *  line holding one of these cannot be added back up from a base and a
   *  list of deltas, so the basket leaves it exactly as it was priced when
   *  it went in and the checkout has the last word, as it always does. */
  half: Record<string, true>;
  /** How much of the car each takes, so a basket saved when a drink counted
   *  as a whole container follows the menu once that is corrected. */
  pct: Record<string, number>;
}> {
  const pct: Record<string, number> = {};
  const item: Record<string, number> = {};
  const option: Record<string, number> = {};
  const half: Record<string, true> = {};

  try {
    // Repricing a basket left open uses the same rule the checkout charges
    // by, so a sale starting or ending while somebody was away moves the
    // cart with it rather than leaving a price nobody will honour.
    const items = await everyRow<DealRow & { id: string; container_pct?: number | null }>((from, to) =>
      db()
        .from("menu_items")
        .select("id, price_food, deal_price, deal_until, container_pct")
        .order("id")
        .range(from, to)
    );
    for (const one of items) {
      item[one.id] = sellingNow(one);
      if (one.container_pct !== null && one.container_pct !== undefined) pct[one.id] = one.container_pct;
    }

    const options = await everyRow<{ id: string; price_delta: number }>((from, to) =>
      db().from("item_options").select("id, price_delta").order("id").range(from, to)
    );
    for (const one of options) option[one.id] = one.price_delta ?? 0;

    const halfGroups = await everyRow<{ id: string }>((from, to) =>
      db()
        .from("item_option_groups")
        .select("id")
        .eq("pricing", "dearest")
        .order("id")
        .range(from, to)
    );
    if (halfGroups.length > 0) {
      const ids = new Set(halfGroups.map((one) => one.id));
      const halves = await everyRow<{ id: string; group_id: string }>((from, to) =>
        db()
          .from("item_options")
          .select("id, group_id")
          .in("group_id", [...ids])
          .order("id")
          .range(from, to)
      );
      for (const one of halves) half[one.id] = true;
    }
  } catch {
    // A cart that cannot be checked is left exactly as it is. The server
    // prices the order either way, so nobody is charged the wrong thing.
    return { item: {}, option: {}, half: {}, pct: {} };
  }

  return { item, option, half, pct };
}

export const livePrices = unstable_cache(readPrices, ["live-prices"], {
  revalidate: 60,
  tags: ["menu"],
});

import { db } from "./supabase";

/**
 * An item that is switched off is off everywhere it appears, including as a
 * choice inside a combo or a meal.
 *
 * Choices are their own rows with their own switch, tied to nothing, so
 * switching coleslaw off on the menu left "Coleslaw" offered as a side on
 * every meal that has one, and the kitchen had none. The link between the
 * two is the name: a choice called the same as an item that is off in the
 * same restaurant is treated as off too, with no second switch to forget.
 */
export const plain = (text: string): string =>
  String(text ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/**
 * Whether a choice is one of the items that are off. The same name, or a
 * longer name that contains it: "Smoky Jollof" off takes "Smoky Jollof rice"
 * with it, while a short name like "Water" only matches exactly, so it cannot
 * take out half the menu.
 */
export function blockedByOff(choice: string, off: string[]): boolean {
  const name = plain(choice);
  if (name === "") return false;
  return off.some((one) => one !== "" && (name === one || (one.length >= 6 && name.includes(one))));
}

/** The names of the items switched off, by restaurant. */
export async function offNamesFor(restaurantIds: string[]): Promise<Map<string, string[]>> {
  const found = new Map<string, string[]>();
  const wanted = [...new Set(restaurantIds.filter(Boolean))];
  if (wanted.length === 0) return found;
  try {
    const { data } = await db()
      .from("menu_items")
      .select("name, restaurant_id")
      .in("restaurant_id", wanted)
      .eq("available", false)
      .limit(5000);
    for (const row of (data ?? []) as { name: string; restaurant_id: string }[]) {
      found.set(row.restaurant_id, [...(found.get(row.restaurant_id) ?? []), plain(row.name)]);
    }
  } catch {
    /* Without the list nothing extra is switched off, which is how it was. */
  }
  return found;
}

/** Which restaurant each of these items belongs to. */
export async function restaurantsOf(itemIds: string[]): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  const wanted = [...new Set(itemIds.filter(Boolean))];
  for (let at = 0; at < wanted.length; at += 100) {
    try {
      const { data } = await db()
        .from("menu_items")
        .select("id, restaurant_id")
        .in("id", wanted.slice(at, at + 100));
      for (const row of (data ?? []) as { id: string; restaurant_id: string }[]) {
        found.set(row.id, row.restaurant_id);
      }
    } catch {
      /* Same as above. */
    }
  }
  return found;
}

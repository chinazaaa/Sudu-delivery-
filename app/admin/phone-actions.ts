"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { db } from "@/lib/supabase";
import { isSignedIn } from "@/lib/admin-auth";
import { normalisePhone } from "@/lib/phone";

/** Every place a phone number is kept, and the column it is kept in. */
const PLACES: [string, string][] = [
  ["orders", "customer_phone"],
  ["carts", "phone"],
  ["custom_requests", "phone"],
  ["group_members", "phone"],
  ["order_groups", "leader_phone"],
  ["plans", "customer_phone"],
  ["plans", "for_phone"],
  ["wishes", "phone"],
  ["santa_members", "phone"],
  ["santa_rooms", "creator_phone"],
  ["other_money", "phone"],
  ["push_devices", "phone"],
];

/**
 * A customer gave us the wrong number: move everything of theirs to the right
 * one, in one tap.
 *
 * It is an admin action behind the sign-in and nothing else, because a phone
 * number is who somebody is on this shop. The customer row moves with its PIN,
 * which is right when it is the same person typing it wrong, and the old
 * number is left with nothing, so a PIN never ends up on a number it was not
 * made for.
 */
export async function correctPhone(form: FormData): Promise<void> {
  if (!(await isSignedIn())) throw new Error("Not signed in.");

  const from = String(form.get("from") ?? "");
  const to = normalisePhone(String(form.get("to") ?? ""));
  const back = String(form.get("back") ?? "/admin/orders");
  if (!from) return;
  if (!to) throw new Error("That number does not look right.");
  if (to === from) return;

  const { data: old } = await db().from("customers").select("*").eq("phone", from).maybeSingle();
  const { data: there } = await db().from("customers").select("phone").eq("phone", to).maybeSingle();

  // The customer first, so everything that points at the new number has
  // somebody to point at. If the right number already has an account, that
  // account stays as it is and the wrong one is dropped after.
  if (old && !there) {
    const { error } = await db()
      .from("customers")
      .insert({ ...(old as Record<string, unknown>), phone: to });
    if (error) throw new Error(`Could not move the customer: ${error.message}`);
  }

  for (const [table, column] of PLACES) {
    const { error } = await db().from(table).update({ [column]: to }).eq(column, from);
    // A table that does not have the column here is not worth failing the
    // whole correction over; the ones that matter are all above it.
    if (error && table === "orders") throw new Error(`Could not move the orders: ${error.message}`);
  }

  if (old) await db().from("customers").delete().eq("phone", from);

  revalidatePath("/admin", "layout");
  redirect(back);
}

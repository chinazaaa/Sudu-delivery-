"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { db } from "@/lib/supabase";
import { isSignedIn } from "@/lib/admin-auth";
import { retotal } from "@/lib/order-edit";

/**
 * The delivery fee on one order, typed by hand.
 *
 * Hampers are sold without one, because what delivery costs depends on where
 * it is going and that is only known once the order says so. The fee is put
 * on here, the total follows from it, and nothing else about the order moves.
 */
export async function setDeliveryFee(form: FormData): Promise<void> {
  if (!(await isSignedIn())) throw new Error("Not signed in.");

  const id = String(form.get("order_id") ?? "");
  const back = String(form.get("back") ?? "/admin/orders");
  const fee = Math.round(Number(String(form.get("fee") ?? "").replace(/[^\d.]/g, "")));
  if (!id || !Number.isFinite(fee) || fee < 0) redirect(back);

  const { error } = await db().from("orders").update({ fee, fee_pending: false }).eq("id", id);
  if (error) throw new Error(`Could not set the fee: ${error.message}`);

  await retotal(id, "Delivery fee set");
  revalidatePath("/admin", "layout");
  revalidatePath(`/o/${id}`);
  redirect(back);
}

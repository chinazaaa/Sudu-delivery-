"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

/**
 * Keeps a page that is waiting on the shop up to date.
 *
 * A hamper order is not payable until the delivery fee is put on by hand,
 * and somebody who has left the page open should see the amount appear
 * without having to know to refresh it. Quiet: it asks the server again and
 * the page redraws only if something changed.
 */
export default function FeeWatch() {
  const router = useRouter();
  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") router.refresh();
    }, 20000);
    return () => clearInterval(timer);
  }, [router]);
  return null;
}

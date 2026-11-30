"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

const OFFLINE = [
  "load failed",
  "failed to fetch",
  "networkerror",
  "network request failed",
  "the network connection was lost",
  "the internet connection appears to be offline",
  "cancelled",
  "aborted",
];

/**
 * When something in admin throws.
 *
 * The page every customer sees says "nothing of yours has changed", which is
 * true on a shop page and wrong here: a button in admin does its job on the
 * server and then asks for the next page, and it is that second request a
 * weak signal drops. The test notification had gone, the page after it had
 * not loaded, and the screen said nothing had happened.
 *
 * So this says the truth: the tap may well have gone through, look before
 * pressing it again, and the page comes back by itself when there is signal.
 */
export default function AdminError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const offline = OFFLINE.some((phrase) => (error.message ?? "").toLowerCase().includes(phrase));
  const [waiting, setWaiting] = useState(false);

  useEffect(() => {
    if (!offline) return;
    const back = () => {
      setWaiting(true);
      reset();
    };
    window.addEventListener("online", back);
    // Also once a few seconds have passed: a phone that only blinked is back
    // already and never fires "online".
    const timer = window.setTimeout(back, 4000);
    return () => {
      window.removeEventListener("online", back);
      window.clearTimeout(timer);
    };
  }, [offline, reset]);

  return (
    <div className="card mx-auto mt-6 max-w-md space-y-3 p-4">
      <p className="text-lg font-bold">
        {offline ? "The connection dropped" : "That did not load"}
      </p>
      <p className="text-sm text-muted">
        {offline
          ? "Your tap may have gone through. Look at the page before pressing it again."
          : "Your tap may have gone through. Look before trying again."}
      </p>
      <div className="flex gap-2">
        <button type="button" onClick={reset} className="btn-admin-go min-h-[46px] flex-1 px-3">
          {waiting ? "Trying again…" : "Reload this page"}
        </button>
        <Link href="/admin" className="btn-admin min-h-[46px] flex-1 px-3">
          Dashboard
        </Link>
      </div>
      {!offline && error.digest && <p className="text-xs text-muted">Reference {error.digest}</p>}
    </div>
  );
}

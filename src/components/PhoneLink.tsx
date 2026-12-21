"use client";

import Link from "next/link";
import type { ComponentProps, MouseEvent } from "react";
import { autoSync } from "@/lib/connection";
import { OFFLINE_PAGES } from "@/lib/service-worker";

/**
 * A link that does not wait for a weak signal.
 *  - Within the same page (all Exercises screens): switches on the phone, no network.
 *  - To a page kept on the phone, when not on Wi-Fi: opens the kept copy.
 *  - Otherwise: a normal link.
 */
export function PhoneLink({ href, ...props }: Omit<ComponentProps<typeof Link>, "href" | "onClick"> & { href: string }) {
  function open(event: MouseEvent<HTMLAnchorElement>) {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const target = new URL(href, window.location.href);
    if (target.pathname === window.location.pathname) {
      event.preventDefault();
      if (target.href === window.location.href) return;
      window.history.pushState(null, "", href);
      window.scrollTo(0, 0);
    } else if (!autoSync() && OFFLINE_PAGES.includes(target.pathname)) {
      event.preventDefault();
      window.location.assign(href);
    }
  }
  // Screens inside a page need nothing fetched ahead of time.
  return <Link href={href} prefetch={href.includes("?") ? false : undefined} {...props} onClick={open} />;
}

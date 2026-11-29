"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { BrandMark } from "./brand";
import {
  SIGNING_OUT_STORAGE_KEY,
  WELCOME_DURATION_MS,
  WELCOME_STORAGE_KEY,
  getSessionFlag,
  markWelcomeSeenCookie,
  removeSessionFlag,
  setSessionFlag,
} from "@/lib/welcome";

export function WelcomeTransition({
  firstName,
  loginId,
  destination,
}: {
  firstName: string;
  loginId: string;
  destination: string;
}) {
  const router = useRouter();
  const routerRef = useRef(router);
  const destinationRef = useRef(destination);
  const loginIdRef = useRef(loginId);
  routerRef.current = router;
  destinationRef.current = destination;
  loginIdRef.current = loginId;

  const activeLoginRef = useRef<string | null>(null);
  const startedAtRef = useRef<number>(0);
  const prefetchedRef = useRef(false);
  const navigatedRef = useRef(false);

  const [navigating, setNavigating] = useState(false);
  const [stalled, setStalled] = useState(false);

  const navigateAway = useCallback(() => {
    if (navigatedRef.current) return;
    navigatedRef.current = true;
    const currentLoginId = loginIdRef.current;
    markWelcomeSeenCookie(currentLoginId);
    setSessionFlag(WELCOME_STORAGE_KEY, currentLoginId);
    removeSessionFlag(SIGNING_OUT_STORAGE_KEY);
    setNavigating(true);
    routerRef.current.replace(destinationRef.current);
  }, []);

  useEffect(() => {
    const seenPreviously = getSessionFlag(WELCOME_STORAGE_KEY) === loginId;

    if (activeLoginRef.current !== loginId) {
      if (seenPreviously) {
        navigateAway();
        return;
      }
      activeLoginRef.current = loginId;
      startedAtRef.current = Date.now();
      markWelcomeSeenCookie(loginId);
      setSessionFlag(WELCOME_STORAGE_KEY, loginId);
      removeSessionFlag(SIGNING_OUT_STORAGE_KEY);
    }

    if (navigatedRef.current) return;

    if (!prefetchedRef.current) {
      prefetchedRef.current = true;
      routerRef.current.prefetch(destinationRef.current);
    }

    const reducedMotion =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const targetDuration = reducedMotion ? 0 : WELCOME_DURATION_MS;
    const elapsed = Date.now() - startedAtRef.current;
    const remaining = Math.max(0, targetDuration - elapsed);

    const timer = window.setTimeout(navigateAway, remaining);
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) navigateAway();
    };
    window.addEventListener("pageshow", onPageShow);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("pageshow", onPageShow);
    };
  }, [loginId, navigateAway]);

  useEffect(() => {
    if (!navigating) return;
    const stallTimer = window.setTimeout(() => setStalled(true), 12000);
    return () => window.clearTimeout(stallTimer);
  }, [navigating]);

  return (
    <main
      className="welcome-screen"
      tabIndex={0}
      aria-label="DevCollab welcome screen. Click or press Enter to continue to your workspace."
      onClick={navigateAway}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          navigateAway();
        }
      }}
    >
      <div className="welcome-copy" data-state={navigating ? "navigating" : "idle"}>
        <BrandMark />
        <h1>
          Welcome, <em>{firstName}</em>
        </h1>
        <p className="lead">Entering your workspace.</p>
      </div>

      {navigating ? (
        <div
          className="welcome-status"
          role="status"
          aria-live="polite"
          onClick={(event) => event.stopPropagation()}
        >
          {!stalled ? (
            <span className="pending-status">
              <span className="pending-dot" data-pending="true" aria-hidden="true" />
              Opening your workspace…
            </span>
          ) : (
            <div className="welcome-recovery" role="alert">
              <p>Taking longer than expected to open your workspace.</p>
              <div className="inline-actions">
                <button
                  type="button"
                  className="welcome-retry-btn"
                  onClick={() => window.location.assign(destination)}
                >
                  Continue to workspace
                </button>
                <Link href="/auth/sign-in" className="welcome-signin-link">
                  Sign in again
                </Link>
              </div>
            </div>
          )}
        </div>
      ) : null}
    </main>
  );
}

"use client";

import { useEffect, useRef, useState } from "react";
import { useFormStatus } from "react-dom";
import { ChevronDown, LogOut, Plus, SunMoon, UserRound } from "lucide-react";
import { logout } from "@/app/auth/actions";
import {
  SIGNING_OUT_STORAGE_KEY,
  WELCOME_STORAGE_KEY,
  removeSessionFlag,
  setSessionFlag,
} from "@/lib/welcome";
import { FormPendingDot, PendingLink } from "./ui/pending-link";
import { useWorkspaceTheme } from "./workspace-theme/workspace-theme";

function SignOutMenuButton() {
  const { pending } = useFormStatus();
  return (
    <button type="submit" disabled={pending} aria-busy={pending}>
      <LogOut size={16} />
      {pending ? "Signing out…" : "Sign out"}
      <FormPendingDot />
    </button>
  );
}

export function AccountMenu({
  name,
  email,
  image,
}: {
  name: string;
  email: string;
  image: string | null;
}) {
  const menu = useRef<HTMLDetailsElement>(null);
  const [failed, setFailed] = useState(false);
  const { theme, toggleTheme } = useWorkspaceTheme();

  useEffect(() => {
    function handleOutside(event: MouseEvent) {
      if (menu.current?.open && !menu.current.contains(event.target as Node)) {
        menu.current.open = false;
      }
    }
    document.addEventListener("mousedown", handleOutside);
    return () => document.removeEventListener("mousedown", handleOutside);
  }, []);

  function closeMenu() {
    if (menu.current) menu.current.open = false;
  }

  return (
    <details
      className="account-menu"
      ref={menu}
      onKeyDown={(event) => {
        if (event.key === "Escape" && menu.current) {
          menu.current.open = false;
          menu.current.querySelector("summary")?.focus();
        }
      }}
    >
      <summary aria-label="Account options">
        <span className="avatar">
          {image && !failed ? (
            // Provider avatars can come from multiple external origins.
            // eslint-disable-next-line @next/next/no-img-element
            <img src={image} alt="" referrerPolicy="no-referrer" onError={() => setFailed(true)} />
          ) : (
            name.slice(0, 1).toUpperCase()
          )}
        </span>
        <span>{name}</span>
        <ChevronDown size={15} aria-hidden="true" />
      </summary>
      <div className="account-options">
        <div className="account-options-head">
          <strong>{name}</strong>
          <p>{email}</p>
        </div>
        <PendingLink href="/app/profile" onClick={closeMenu}>
          <UserRound size={16} />
          Profile &amp; organizations
        </PendingLink>
        <PendingLink href="/app/organizations/new" onClick={closeMenu}>
          <Plus size={16} />
          Create organization
        </PendingLink>
        <button
          type="button"
          onClick={() => {
            toggleTheme();
            closeMenu();
          }}
        >
          <SunMoon size={16} />
          Use {theme === "dark" ? "warm light" : "dark"} theme
        </button>
        <form
          action={logout}
          onSubmit={() => {
            setSessionFlag(SIGNING_OUT_STORAGE_KEY, "1");
            removeSessionFlag(WELCOME_STORAGE_KEY);
          }}
        >
          <SignOutMenuButton />
        </form>
      </div>
    </details>
  );
}

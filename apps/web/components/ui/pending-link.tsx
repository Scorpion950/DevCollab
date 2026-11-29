"use client";

import Link, { type LinkProps, useLinkStatus } from "next/link";
import type { AnchorHTMLAttributes, ReactNode } from "react";
import { useFormStatus } from "react-dom";

function LinkPendingIndicator({ pendingText }: { pendingText?: string }) {
  const { pending } = useLinkStatus();
  if (!pending) return null;
  return (
    <>
      <span className="pending-dot" data-pending="true" aria-hidden="true" />
      <span className="sr-only" role="status">
        {pendingText ?? "Loading page"}
      </span>
    </>
  );
}

export type PendingLinkProps = LinkProps &
  Omit<AnchorHTMLAttributes<HTMLAnchorElement>, keyof LinkProps> & {
    children: ReactNode;
    pendingText?: string;
  };

export function PendingLink({
  children,
  pendingText,
  className,
  ...props
}: PendingLinkProps) {
  const classes = className ? `pending-link ${className}` : "pending-link";
  return (
    <Link className={classes} {...props}>
      {children}
      <LinkPendingIndicator pendingText={pendingText} />
    </Link>
  );
}

export function FormPendingDot({ active }: { active?: boolean }) {
  const { pending } = useFormStatus();
  if (!active && !pending) return null;
  return <span className="pending-dot" data-pending="true" aria-hidden="true" />;
}

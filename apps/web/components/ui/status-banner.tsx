"use client";

import type { ReactNode } from "react";
import { AlertTriangle, CheckCircle2, CircleAlert, Info, X } from "lucide-react";

export type StatusBannerTone = "success" | "info" | "warning" | "error";

const TONE_CLASS: Record<StatusBannerTone, string> = {
  success: "banner banner-success",
  info: "banner banner-neutral",
  warning: "banner banner-warn",
  error: "banner banner-error",
};

export function StatusBanner({
  tone,
  variant,
  title,
  message,
  children,
  action,
  onDismiss,
  className = "",
}: {
  tone?: StatusBannerTone;
  variant?: StatusBannerTone;
  title?: string;
  message?: string | null;
  children?: ReactNode;
  action?: ReactNode;
  onDismiss?: () => void;
  className?: string;
}) {
  const resolvedTone: StatusBannerTone = tone ?? variant ?? "info";
  const Icon =
    resolvedTone === "success"
      ? CheckCircle2
      : resolvedTone === "error"
        ? CircleAlert
        : resolvedTone === "warning"
          ? AlertTriangle
          : Info;

  return (
    <div
      className={`${TONE_CLASS[resolvedTone]} ${className}`.trim()}
      role={resolvedTone === "error" ? "alert" : "status"}
    >
      <div className="banner-content">
        <Icon size={16} className="banner-icon" aria-hidden="true" />
        <div className="banner-body">
          {title && <strong className="banner-title">{title}</strong>}
          {message && <span>{message}</span>}
          {children}
        </div>
      </div>
      {(action || onDismiss) && (
        <div className="banner-actions">
          {action}
          {onDismiss && (
            <button
              type="button"
              className="banner-dismiss-btn"
              onClick={onDismiss}
              aria-label="Dismiss message"
            >
              <X size={14} aria-hidden="true" />
            </button>
          )}
        </div>
      )}
    </div>
  );
}

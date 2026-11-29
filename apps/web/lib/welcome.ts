export const WELCOME_SEEN_COOKIE = "devcollab.welcome.seen";
export const WELCOME_STORAGE_KEY = "devcollab.welcome";
export const SIGNING_OUT_STORAGE_KEY = "devcollab.signingOut";
export const WELCOME_DURATION_MS = 2250;

export function markWelcomeSeenCookie(loginId: string): void {
  if (typeof document === "undefined" || !loginId) return;
  const secure = window.location.protocol === "https:" ? "; Secure" : "";
  document.cookie = `${WELCOME_SEEN_COOKIE}=${encodeURIComponent(loginId)}; Path=/; Max-Age=28800; SameSite=Lax${secure}`;
}

export function getSessionFlag(key: string): string | null {
  try {
    return typeof sessionStorage !== "undefined" ? sessionStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

export function setSessionFlag(key: string, value: string): void {
  try {
    if (typeof sessionStorage !== "undefined") sessionStorage.setItem(key, value);
  } catch {
    // Ignore restricted sessionStorage access in sandboxed browsers.
  }
}

export function removeSessionFlag(key: string): void {
  try {
    if (typeof sessionStorage !== "undefined") sessionStorage.removeItem(key);
  } catch {
    // Ignore restricted sessionStorage access in sandboxed browsers.
  }
}

import assert from "node:assert/strict";
import { spawn, execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { createRequire } from "node:module";
import { after, test } from "node:test";

const { AbortSignal, FormData, Headers, URLSearchParams, WebSocket, console, fetch, setTimeout } = globalThis;

const require = createRequire(import.meta.url);
const { getDatabase } = require("@devcollab/database");

if (!process.env.E2E_DATABASE_URL || process.env.DATABASE_URL !== process.env.E2E_DATABASE_URL) {
  throw new Error("Run scripts/run-e2e.mjs with a dedicated E2E_DATABASE_URL.");
}

const web = (process.env.E2E_WEB_URL || "http://localhost:3000").replace(/\/$/, "");
const api = (process.env.E2E_API_URL || "http://localhost:4000/api").replace(/\/$/, "");
const fixtureEmails = [];
const fixtureOrgNames = [];

class CookieJar {
  constructor() {
    this.cookies = new Map();
  }
  capture(response) {
    const setCookies = response.headers.getSetCookie ? response.headers.getSetCookie() : [];
    for (const raw of setCookies) {
      const [pair] = raw.split(";");
      const eq = pair.indexOf("=");
      if (eq <= 0) continue;
      const name = pair.slice(0, eq).trim();
      const val = pair.slice(eq + 1).trim();
      if (!val) this.cookies.delete(name);
      else this.cookies.set(name, val);
    }
  }
  set(name, value) {
    if (!value) this.cookies.delete(name);
    else this.cookies.set(name, value);
  }
  get(name) {
    return this.cookies.get(name) || null;
  }
  header() {
    return [...this.cookies.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
  }
}

async function fetchWithJar(jar, url, init = {}) {
  const headers = new Headers(init.headers || {});
  const cookieHeader = jar.header();
  if (cookieHeader) headers.set("Cookie", cookieHeader);
  const res = await fetch(url, {
    ...init,
    headers,
    redirect: "manual",
    signal: AbortSignal.timeout(25_000),
  });
  jar.capture(res);
  return res;
}

async function extractActionForm(html, matchField) {
  for (const [form] of html.matchAll(/<form\b[^>]*>[\s\S]*?<\/form>/g)) {
    if (!form.includes(matchField)) continue;
    const body = new FormData();
    for (const [input] of form.matchAll(/<input\b[^>]*type="hidden"[^>]*>/g)) {
      const name = input.match(/name="([^"]+)"/)?.[1];
      const value = input.match(/value="([^"]*)"/)?.[1] ?? "";
      if (name) body.append(name, value.replaceAll("&quot;", '"').replaceAll("&amp;", "&"));
    }
    return body;
  }
  throw new Error(`Could not locate form containing ${matchField}`);
}

async function registerUserHttp(jar, { name, email, password }) {
  const pageRes = await fetchWithJar(jar, `${web}/auth/sign-up`);
  assert.equal(pageRes.status, 200);
  const html = await pageRes.text();
  const body = await extractActionForm(html, 'name="confirm"');
  body.set("name", name);
  body.set("email", email);
  body.set("password", password);
  body.set("confirm", password);

  const postRes = await fetchWithJar(jar, `${web}/auth/sign-up`, {
    method: "POST",
    headers: { Origin: web },
    body,
  });
  assert.ok([200, 303, 307].includes(postRes.status), `Expected redirect or OK, got ${postRes.status}`);
  if ([...jar.cookies.keys()].some((k) => k.includes("session-token"))) {
    return postRes;
  }

  const csrfRes = await fetchWithJar(jar, `${web}/api/auth/csrf`);
  const { csrfToken } = await csrfRes.json();
  const params = new URLSearchParams({ csrfToken, email, password, callbackUrl: "/welcome" });
  const cbRes = await fetchWithJar(jar, `${web}/api/auth/callback/credentials`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: web },
    body: params.toString(),
  });
  assert.ok([200, 302, 303].includes(cbRes.status));
  return cbRes;
}

function findBrowserExecutable() {
  const candidates = [
    process.env.E2E_BROWSER_PATH,
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ].filter(Boolean);
  return candidates.find((p) => fs.existsSync(p)) || null;
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(port));
    });
    server.on("error", reject);
  });
}

function killProcessTree(pid) {
  if (!pid) return;
  try {
    if (process.platform === "win32") {
      execSync(`taskkill /PID ${pid} /T /F`, { stdio: "ignore" });
    } else {
      process.kill(pid, "SIGTERM");
    }
  } catch {
    // Process already exited.
  }
}

class CdpSession {
  constructor(wsUrl, webOrigin) {
    this.ws = new WebSocket(wsUrl);
    this.webOrigin = webOrigin;
    this.nextId = 1;
    this.pending = new Map();
    this.requests = [];
    this.responses = [];
    this.failedRequests = [];
    this.exceptions = [];
    this.consoleErrors = [];
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener("open", resolve, { once: true });
      this.ws.addEventListener("error", reject, { once: true });
    });
    this.ws.addEventListener("message", (event) => {
      const msg = JSON.parse(String(event.data));
      if (msg.id) {
        const entry = this.pending.get(msg.id);
        if (entry) {
          this.pending.delete(msg.id);
          if (msg.error) entry.reject(new Error(msg.error.message));
          else entry.resolve(msg.result);
        }
        return;
      }
      if (msg.method === "Network.requestWillBeSent") {
        const url = msg.params.request?.url || "";
        if (url.startsWith(this.webOrigin) && !url.includes("/_next/static")) {
          this.requests.push({
            at: Date.now(),
            method: msg.params.request.method,
            url,
            type: msg.params.type,
          });
        }
      } else if (msg.method === "Network.responseReceived") {
        const url = msg.params.response?.url || "";
        if (url.startsWith(this.webOrigin) && !url.includes("/_next/static")) {
          this.responses.push({
            at: Date.now(),
            status: msg.params.response.status,
            url,
          });
        }
      } else if (msg.method === "Network.loadingFailed") {
        this.failedRequests.push({
          at: Date.now(),
          requestId: msg.params.requestId,
          errorText: msg.params.errorText,
          canceled: msg.params.canceled,
        });
      } else if (msg.method === "Runtime.exceptionThrown") {
        this.exceptions.push(
          msg.params.exceptionDetails?.exception?.description ||
            msg.params.exceptionDetails?.text ||
            "Unknown exception",
        );
      } else if (msg.method === "Runtime.consoleAPICalled" && msg.params.type === "error") {
        const text = (msg.params.args || []).map((a) => a.value ?? a.description ?? "").join(" ");
        if (text) this.consoleErrors.push(text);
      }
    });
  }

  async send(method, params = {}) {
    await this.ready;
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evalJson(expression) {
    const res = await this.send("Runtime.evaluate", {
      expression: `JSON.stringify((${expression}) ?? null)`,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(
        res.exceptionDetails.exception?.description || res.exceptionDetails.text || "Evaluation failed",
      );
    }
    return JSON.parse(res.result.value);
  }

  async evalVoid(expression) {
    const res = await this.send("Runtime.evaluate", {
      expression,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(
        res.exceptionDetails.exception?.description || res.exceptionDetails.text || "Evaluation failed",
      );
    }
    return res.result?.value;
  }

  async waitFor(predicateFn, timeoutMs = 20_000, intervalMs = 150, label = "condition") {
    const start = Date.now();
    let lastValue = null;
    let lastError = null;
    while (Date.now() - start < timeoutMs) {
      try {
        lastError = null;
        lastValue = await predicateFn();
        if (lastValue) return lastValue;
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
      }
      await new Promise((r) => setTimeout(r, intervalMs));
    }
    throw new Error(
      `Timed out waiting for ${label} (${timeoutMs}ms); last=${JSON.stringify(lastValue)}${lastError ? `; lastErr=${lastError}` : ""}`,
    );
  }

  async typeHydrated(selector, text) {
    await this.waitFor(
      () =>
        this.evalJson(
          `(() => { const el = document.querySelector(${JSON.stringify(selector)}); return Boolean(el && Object.keys(el).some(k => k.startsWith('__reactProps'))); })()`,
        ),
      15_000,
      80,
      `hydrated ${selector}`,
    );
    await this.evalVoid(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el?.focus(); if (el && 'select' in el) el.select(); })()`);
    await this.send("Input.insertText", { text });
  }

  async clickHydrated(selector) {
    await this.waitFor(
      () =>
        this.evalJson(
          `(() => { const el = document.querySelector(${JSON.stringify(selector)}); return Boolean(el && Object.keys(el).some(k => k.startsWith('__reactProps'))); })()`,
        ),
      15_000,
      80,
      `hydrated click target ${selector}`,
    );
    await this.evalVoid(
      `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) throw new Error('Missing element'); el.click(); })()`,
    );
  }

  close() {
    try {
      this.ws.close();
    } catch {
      // Socket already closed.
    }
  }
}

async function launchBrowser() {
  const exe = findBrowserExecutable();
  if (!exe) return null;
  const port = await getFreePort();
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), "devcollab-cdp-"));
  const proc = spawn(
    exe,
    [
      "--headless=new",
      "--disable-gpu",
      "--disable-extensions",
      "--no-first-run",
      "--no-default-browser-check",
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profileDir}`,
      "about:blank",
    ],
    { stdio: "ignore" },
  );

  let pageTarget = null;
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      const targets = await res.json();
      pageTarget = targets.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
      if (pageTarget) break;
    } catch {
      // Browser debugger port still warming up.
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  if (!pageTarget) {
    killProcessTree(proc.pid);
    fs.rmSync(profileDir, { recursive: true, force: true });
    throw new Error("Could not connect to headless browser CDP target");
  }

  const cdp = new CdpSession(pageTarget.webSocketDebuggerUrl, web);
  await cdp.send("Page.enable");
  await cdp.send("Network.enable");
  await cdp.send("Runtime.enable");
  await cdp.send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value: "no-preference" }],
  });

  return {
    cdp,
    cleanup() {
      cdp.close();
      killProcessTree(proc.pid);
      try {
        fs.rmSync(profileDir, { recursive: true, force: true });
      } catch {
        // Temp folder cleanup best effort on Windows file locks.
      }
    },
  };
}

after(async () => {
  const db = getDatabase();
  try {
    const email = { in: fixtureEmails };
    await db.$transaction([
      db.organization.deleteMany({ where: { name: { in: fixtureOrgNames }, memberships: { some: { role: "OWNER", user: { email } } } } }),
      db.user.deleteMany({ where: { email } }),
    ]);
  } finally {
    await db.$disconnect();
  }
});

test("Real browser navigation, zero blank welcome, click/reload recovery, and 30s /app stability", async () => {
  const browser = await launchBrowser();
  assert.ok(browser, "Set E2E_BROWSER_PATH to a Chromium or Edge executable for browser verification.");

  const db = getDatabase();
  const tag = randomUUID();
  const email = `nav-cdp-${tag}@example.com`;
  fixtureEmails.push(email);
  const password = `NavCdp1!${tag}#2026`;
  const { cdp } = browser;
  const metrics = {};

  try {
    // 1. Landing -> Get Started -> Sign In
    const tLandingStart = Date.now();
    await cdp.send("Page.navigate", { url: `${web}/` });
    await cdp.waitFor(
      () => cdp.evalJson(`({ ready: Boolean(document.body?.innerText?.includes('Get Started')) })`).then((s) => (s.ready ? s : null)),
      20_000,
      150,
      "landing page Get Started",
    );
    metrics.landingMs = Date.now() - tLandingStart;

    const tGetStarted = Date.now();
    await cdp.evalVoid(`(() => {
      const link = document.querySelector('a[href="/auth/sign-in"]');
      link.addEventListener('click', () => {
        const start = performance.now();
        const observer = new MutationObserver(() => {
          if (link.querySelector('[data-pending="true"]')) {
            sessionStorage.setItem('e2e.feedbackMs', String(Math.round(performance.now() - start)));
            observer.disconnect();
          }
        });
        observer.observe(link, { childList: true, subtree: true });
      }, { once: true });
    })()`);
    await cdp.clickHydrated('a[href="/auth/sign-in"]');
    await cdp.waitFor(
      () =>
        cdp.evalJson(
          `location.pathname === '/auth/sign-in' && Boolean(document.querySelector('input[name="password"]'))`,
        ),
      20_000,
      100,
      "Get Started -> /auth/sign-in",
    );
    metrics.getStartedMs = Date.now() - tGetStarted;
    metrics.getStartedFeedbackMs = await cdp.evalJson(`JSON.parse(sessionStorage.getItem('e2e.feedbackMs'))`);
    if (metrics.getStartedMs > 1000) {
      assert.ok(metrics.getStartedFeedbackMs !== null && metrics.getStartedFeedbackMs < 500,
        "Get Started gave no immediate pending feedback during a slow transition");
    }

    // 2. Switch to Sign Up & Register -> /welcome (no blank fadeout, no Skip button) -> /app
    await cdp.clickHydrated('a[href*="/auth/sign-up"]');
    await cdp.waitFor(
      () =>
        cdp.evalJson(
          `location.pathname === '/auth/sign-up' && (() => { const el = document.querySelector('input[name="confirm"]'); return Boolean(el && Object.keys(el).some(k => k.startsWith('__reactProps'))); })()`,
        ),
      25_000,
      100,
      "/auth/sign-up form",
    );

    const tSignup = Date.now();
    await cdp.evalVoid(`(() => {
      const fill = (sel, val) => {
        const el = document.querySelector(sel);
        const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        set.call(el, val);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      };
      fill('input[name="name"]', 'Maya Lin');
      fill('input[name="email"]', ${JSON.stringify(email)});
      fill('input[name="password"]', ${JSON.stringify(password)});
      fill('input[name="confirm"]', ${JSON.stringify(password)});
      document.querySelector('input[name="confirm"]')?.closest('form')?.querySelector('button[data-slot="button"]')?.click();
    })()`);

    let minWelcomeOpacity = 1;
    let sawWelcomeText = false;
    let hasVisibleSkipButton = false;
    let enteredWelcomeAt = 0;
    let animationStartedAt = 0;
    let animationEndedAt = 0;

    await cdp.waitFor(async () => {
      const state = await cdp.evalJson(`({
        path: location.pathname,
        text: document.body?.innerText || '',
        mounted: Boolean(sessionStorage.getItem('devcollab.welcome')),
        leaving: document.querySelector('.welcome-copy')?.dataset.state === 'navigating',
        opacity: (() => {
          const el = document.querySelector('.welcome-copy');
          return el ? Number(getComputedStyle(el).opacity) : null;
        })(),
        skipButtons: [...document.querySelectorAll('button')].filter(b => /skip/i.test(b.textContent || '')).length
      })`);
      if (state.path === "/welcome") {
        if (!enteredWelcomeAt) enteredWelcomeAt = Date.now();
        if (state.mounted && !animationStartedAt) animationStartedAt = Date.now();
        if (state.leaving && !animationEndedAt) animationEndedAt = Date.now();
        if (state.text.includes("Welcome") && state.text.includes("Maya")) sawWelcomeText = true;
        if (state.opacity !== null) minWelcomeOpacity = Math.min(minWelcomeOpacity, state.opacity);
        if (state.skipButtons > 0) hasVisibleSkipButton = true;
        return null;
      }
      if (state.path === "/app" && state.text.includes("Create your first organization")) {
        if (!animationEndedAt) animationEndedAt = Date.now();
        return state;
      }
      return null;
    }, 75_000, 80, "welcome -> /app onboarding");

    metrics.signUpToAppMs = Date.now() - tSignup;
    metrics.welcomeDwellMs = enteredWelcomeAt ? Date.now() - enteredWelcomeAt : 0;
    metrics.animationMs = animationEndedAt - animationStartedAt;
    assert.ok(metrics.animationMs >= 1900 && metrics.animationMs <= 3100,
      `Unexpected welcome animation duration (${metrics.animationMs}ms)`);

    assert.equal(sawWelcomeText, true, "Welcome greeting never rendered");
    assert.equal(hasVisibleSkipButton, false, "Unexpected Skip button rendered on /welcome");
    assert.ok(minWelcomeOpacity >= 0.5, `Welcome opacity dropped too low (${minWelcomeOpacity})`);

    const userRow = await db.user.findUnique({ where: { email }, select: { id: true } });
    assert.ok(userRow?.id);


    // 3. Re-entering /, /auth/sign-in, or /welcome while authenticated must bypass to /app directly.
    for (const bypassRoute of ["/", "/auth/sign-in", "/welcome"]) {
      const previousPage = await cdp.evalJson("performance.timeOrigin");
      await cdp.send("Page.navigate", { url: `${web}${bypassRoute}` });
      await cdp.waitFor(
        () => cdp.evalJson(`performance.timeOrigin !== ${previousPage} && location.pathname === '/app' && Boolean(document.body?.innerText?.includes('Create your first organization'))`),
        15_000,
        150,
        `authenticated bypass for ${bypassRoute}`,
      );
    }

    // 4. Clean sign out -> verify NO ?error=SessionRequired flash and auth guard blocks /app.
    await cdp.clickHydrated('.account-menu summary');
    await cdp.clickHydrated('.account-options button[type="submit"]');

    await cdp.waitFor(
      () =>
        cdp.evalJson(
          `location.pathname === '/auth/sign-in' && (() => { const el = document.querySelector('input[name="password"]'); return Boolean(el && Object.keys(el).some(k => k.startsWith('__reactProps'))); })() ? location.href : null`,
        ),
      20_000,
      150,
      "sign out redirect to /auth/sign-in",
    );
    const postLogoutHref = await cdp.evalJson(`location.href`);
    assert.ok(!postLogoutHref.includes("SessionRequired"), `Unexpected SessionRequired after clean sign out: ${postLogoutHref}`);

    // 5. Sign back in and test repeated click-to-skip (never duplicates navigation).
    const tSignInStart = Date.now();
    await cdp.evalVoid(`(() => {
      const fill = (sel, val) => {
        const el = document.querySelector(sel);
        const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        set.call(el, val);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      };
      fill('input[name="email"]', ${JSON.stringify(email)});
      fill('input[name="password"]', ${JSON.stringify(password)});
      document.querySelector('input[name="password"]')?.closest('form')?.querySelector('button[data-slot="button"]')?.click();
    })()`);

    await cdp.waitFor(
      () => cdp.evalJson(`location.pathname === '/welcome' && Boolean(document.body?.innerText?.includes('Maya'))`),
      20_000,
      100,
      "sign-in -> /welcome for skip test",
    );
    metrics.signInToWelcomeMs = Date.now() - tSignInStart;
    const skipStart = Date.now();
    await cdp.evalVoid(`(() => {
      const el = document.querySelector('.welcome-screen');
      el.click();
      el.click();
    })()`);
    await cdp.waitFor(
      () => cdp.evalJson(`location.pathname === '/app' || document.querySelector('.welcome-copy')?.dataset.state === 'navigating'`),
      1000, 25, "click immediately starts the workspace transition",
    );
    await cdp.waitFor(
      () => cdp.evalJson(`location.pathname === '/app' && Boolean(document.body?.innerText?.includes('Create your first organization'))`),
      20_000,
      100,
      "click-to-skip -> /app",
    );
    metrics.clickToAppMs = Date.now() - skipStart;

    // 6. Sign out and sign back in, then test Page.reload() mid-welcome recovers directly to /app.
    await cdp.clickHydrated('.account-menu summary');
    await cdp.clickHydrated('.account-options button[type="submit"]');
    await cdp.waitFor(
      () =>
        cdp.evalJson(
          `location.pathname === '/auth/sign-in' && (() => { const el = document.querySelector('input[name="password"]'); return Boolean(el && Object.keys(el).some(k => k.startsWith('__reactProps'))); })()`,
        ),
      20_000,
      150,
      "sign out before reload test",
    );

    await cdp.evalVoid(`(() => {
      const fill = (sel, val) => {
        const el = document.querySelector(sel);
        const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        set.call(el, val);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      };
      fill('input[name="email"]', ${JSON.stringify(email)});
      fill('input[name="password"]', ${JSON.stringify(password)});
      document.querySelector('input[name="password"]')?.closest('form')?.querySelector('button[data-slot="button"]')?.click();
    })()`);
    await cdp.waitFor(
      () => cdp.evalJson(`location.pathname === '/welcome' && Boolean(document.body?.innerText?.includes('Maya'))`),
      20_000,
      100,
      "enter welcome before reload",
    );
    await cdp.send("Page.reload");
    await cdp.waitFor(
      () => cdp.evalJson(`location.pathname === '/app' && Boolean(document.body?.innerText?.includes('Create your first organization'))`),
      20_000,
      150,
      "mid-welcome reload -> /app",
    );

    // 7. Create org, create project, open project, create & switch to 2nd org.
    const primaryOrgName = `Stability Org ${tag}`;
    const secondaryOrgName = `Secondary Org ${tag}`;
    fixtureOrgNames.push(primaryOrgName, secondaryOrgName);
    await cdp.typeHydrated('input[name="name"]', primaryOrgName);
    await cdp.waitFor(
      () => cdp.evalJson(`Boolean(document.querySelector('input[name="slug"]')?.value)`),
      5_000,
      50,
      "primary org slug populated",
    );
    await cdp.evalVoid(`document.querySelector('input[name="name"]')?.closest('form')?.querySelector('button[type="submit"]')?.click()`);

    await cdp.waitFor(
      () => cdp.evalJson(`location.pathname === '/app' && Boolean(document.querySelector('h1')?.textContent?.includes(${JSON.stringify(primaryOrgName)}))`),
      20_000,
      150,
      "org creation -> dashboard",
    );

    const tProjNav = Date.now();
    await cdp.clickHydrated('a[href="/app/projects"]');
    await cdp.waitFor(
      () =>
        cdp.evalJson(
          `location.pathname === '/app/projects' && Boolean([...document.querySelectorAll('button')].find(b => /New project/i.test(b.textContent || '')))`,
        ),
      20_000,
      150,
      "sidebar navigation -> /app/projects",
    );
    metrics.projectsNavMs = Date.now() - tProjNav;

    // Create a project and open its board cleanly.
    await cdp.waitFor(
      async () => {
        if (await cdp.evalJson(`Boolean(document.querySelector('input[name="key"]'))`)) return true;
        await cdp.evalVoid(`(() => {
          const createBtn = [...document.querySelectorAll('button')].find(b => /New project/i.test(b.textContent || ''));
          if (createBtn) createBtn.click();
        })()`);
        await new Promise((r) => setTimeout(r, 100));
        return cdp.evalJson(`Boolean(document.querySelector('input[name="key"]'))`);
      },
      10_000,
      200,
      "new project modal/form",
    );
    await cdp.evalVoid(`(() => {
      const fill = (sel, val) => {
        const el = document.querySelector(sel);
        if (!el) return;
        const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        set.call(el, val);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      };
      fill('input[name="name"]', 'Core Platform');
      fill('input[name="key"]', 'CORE');
      const submitBtn = document.querySelector('input[name="key"]')?.closest('form')?.querySelector('button[type="submit"]');
      submitBtn?.click();
    })()`);
    await cdp.waitFor(
      async () => {
        const progressed = await cdp.evalJson(`(() => {
          const btn = [...document.querySelectorAll('button')].find(b => /Continue without repository/i.test(b.textContent || ''));
          if (btn) { btn.click(); return true; }
          return false;
        })()`);
        return progressed;
      },
      15_000,
      150,
      "project wizard step 2 (GitHub)",
    );
    await cdp.waitFor(
      async () => {
        const finished = await cdp.evalJson(`(() => {
          const btn = [...document.querySelectorAll('button')].find(b => /Open Overview/i.test(b.textContent || ''));
          if (btn) { btn.click(); return true; }
          return false;
        })()`);
        return finished;
      },
      15_000,
      150,
      "project wizard step 3 (Team & Roles)",
    );
    await cdp.waitFor(
      () => cdp.evalJson(`/^\\/app\\/projects\\/[^/]+$/.test(location.pathname) && Boolean(document.querySelector('.project-subnav')) && Boolean(document.body?.innerText?.includes('Core Platform'))`),
      20_000,
      100,
      "project created and redirected to overview",
    );

    const tBoardNav = Date.now();
    await cdp.clickHydrated('.project-subnav a[href$="/tasks"]');
    await cdp.waitFor(
      () => cdp.evalJson(`/^\\/app\\/projects\\/[^/]+\\/tasks$/.test(location.pathname)`),
      20_000,
      100,
      "project board open",
    );
    metrics.projectBoardNavMs = Date.now() - tBoardNav;

    await cdp.clickHydrated('a[href="/app/projects"]');
    await cdp.waitFor(
      () => cdp.evalJson(`location.pathname === '/app/projects' && Boolean([...document.querySelectorAll('.project-card a')].find(a => a.textContent?.includes('Core Platform')))`),
      20_000,
      100,
      "back to projects list",
    );
    const tProjectOpen = Date.now();
    await cdp.evalVoid(`(() => {
      const link = [...document.querySelectorAll('.project-card a')].find(a => a.textContent?.includes('Core Platform'));
      link?.click();
    })()`);
    await cdp.waitFor(
      () => cdp.evalJson(`/^\\/app\\/projects\\/[^/]+$/.test(location.pathname) && Boolean(document.querySelector('.project-subnav'))`),
      20_000,
      100,
      "project overview open",
    );
    metrics.projectOpenMs = Date.now() - tProjectOpen;

    // Create a second org via switcher link and switch back to Stability Org cleanly.
    await cdp.clickHydrated('.org-switcher-trigger');
    await cdp.clickHydrated('a[href="/app/organizations/new"]');
    await cdp.waitFor(
      () =>
        cdp.evalJson(
          `location.pathname === '/app/organizations/new' && (() => { const el = document.querySelector('input[name="name"]'); return Boolean(el && Object.keys(el).some(k => k.startsWith('__reactProps'))); })()`,
        ),
      15_000,
      100,
      "/app/organizations/new hydrated",
    );
    await cdp.typeHydrated('input[name="name"]', secondaryOrgName);
    await cdp.waitFor(
      () => cdp.evalJson(`Boolean(document.querySelector('input[name="slug"]')?.value)`),
      5_000,
      50,
      "secondary org slug populated",
    );
    await cdp.evalVoid(`document.querySelector('input[name="name"]')?.closest('form')?.querySelector('button[type="submit"]')?.click()`);
    await cdp.waitFor(
      () => cdp.evalJson(`location.pathname === '/app' && Boolean(document.querySelector('h1')?.textContent?.includes(${JSON.stringify(secondaryOrgName)}))`),
      20_000,
      150,
      "second org dashboard",
    );

    await cdp.clickHydrated('.org-switcher-trigger');
    await cdp.waitFor(
      () => cdp.evalJson(`Boolean([...document.querySelectorAll('.org-switcher-item')].find(b => b.textContent?.includes(${JSON.stringify(primaryOrgName)})))`),
      5_000,
      100,
      "org switcher menu",
    );
    const switchStart = Date.now();
    await cdp.evalVoid(`[...document.querySelectorAll('.org-switcher-item')].find(b => b.textContent?.includes(${JSON.stringify(primaryOrgName)}))?.click()`);
    await cdp.waitFor(
      () => cdp.evalJson(`Boolean(document.querySelector('h1')?.textContent?.includes(${JSON.stringify(primaryOrgName)}))`),
      20_000,
      150,
      "switched back to Stability Org",
    );
    metrics.orgSwitchMs = Date.now() - switchStart;

    // 7b. Existing-org user signs out -> signs back in -> welcome -> lands on existing-org dashboard.
    await cdp.clickHydrated('.account-menu summary');
    await cdp.clickHydrated('.account-options button[type="submit"]');
    await cdp.waitFor(() => cdp.evalJson(`location.pathname === '/auth/sign-in'`), 20_000, 150, "signed out before existing-org relogin");

    await cdp.evalVoid(`(() => {
      const fill = (sel, val) => {
        const el = document.querySelector(sel);
        const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        set.call(el, val);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      };
      fill('input[name="email"]', ${JSON.stringify(email)});
      fill('input[name="password"]', ${JSON.stringify(password)});
      document.querySelector('input[name="password"]')?.closest('form')?.querySelector('button[data-slot="button"]')?.click();
    })()`);
    await cdp.waitFor(
      () => cdp.evalJson(`location.pathname === '/welcome' && Boolean(document.body?.innerText?.includes('Maya'))`),
      20_000,
      100,
      "existing-org user sees welcome once",
    );
    await cdp.waitFor(
      () => cdp.evalJson(`location.pathname === '/app' && Boolean(document.querySelector('h1')?.textContent?.includes(${JSON.stringify(primaryOrgName)}))`),
      30_000,
      120,
      "existing-org user reaches dashboard",
    );

    const loadedAt = await cdp.evalJson("performance.timeOrigin");
    await cdp.send("Page.reload");
    await cdp.waitFor(
      () => cdp.evalJson(`performance.timeOrigin !== ${loadedAt} && location.pathname === '/app' && document.querySelector('h1')?.textContent?.includes(${JSON.stringify(primaryOrgName)})`),
      20_000, 100, "refresh preserves the authenticated dashboard",
    );

    // 8. 30-second sustained /app stability check (zero /welcome loops, zero auth drops, zero blank screens, zero 500s).
    const stayStart = Date.now();
    const requestCountBeforeStay = cdp.requests.length;
    const responseCountBeforeStay = cdp.responses.length;

    while (Date.now() - stayStart < 30_000) {
      const snapshot = await cdp.evalJson(`({
        path: location.pathname,
        href: location.href,
        textLen: (document.body?.innerText || '').trim().length,
        hasHeading: Boolean(document.querySelector('h1'))
      })`);
      assert.ok(snapshot.path.startsWith("/app"), `Left /app during 30s stability check: ${snapshot.href}`);
      assert.ok(!snapshot.href.includes("SessionRequired"), `SessionRequired triggered during stay: ${snapshot.href}`);
      assert.ok(snapshot.textLen > 50 && snapshot.hasHeading, `Blank workspace screen during stay: ${JSON.stringify(snapshot)}`);
      await new Promise((r) => setTimeout(r, 1_500));
    }

    const stayRequests = cdp.requests.slice(requestCountBeforeStay);
    const stayResponses = cdp.responses.slice(responseCountBeforeStay);
    const welcomeHitsDuringStay = stayRequests.filter((r) => r.url.includes("/welcome"));
    const errorResponses = cdp.responses.filter((r) => r.status >= 500);

    assert.equal(welcomeHitsDuringStay.length, 0, `Unexpected /welcome requests during /app stay: ${JSON.stringify(welcomeHitsDuringStay)}`);
    assert.equal(errorResponses.length, 0, `Unexpected 5xx responses: ${JSON.stringify(errorResponses)}`);
    assert.equal(cdp.exceptions.length, 0, `Uncaught page exceptions: ${JSON.stringify(cdp.exceptions)}`);
    assert.equal(
      cdp.consoleErrors.filter((m) => !m.includes("favicon")).length,
      0,
      `Console errors detected: ${JSON.stringify(cdp.consoleErrors)}`,
    );
    assert.ok(stayResponses.every((r) => r.status < 500), "5xx response recorded during stay");

    const projectPath = await cdp.evalJson(`document.querySelector('nav[aria-label="Managed project dashboards"] a')?.getAttribute('href')?.slice(0, -7)`);
    assert.ok(projectPath, "Expected a project created by this browser test");
    const setViewport = (width) => cdp.send("Emulation.setDeviceMetricsOverride", {
      width, height: 850, deviceScaleFactor: 1, mobile: false,
    });
    const measureOverflow = () => cdp.evalJson(`({
      page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      sidebar: document.querySelector('.app-sidebar').scrollWidth - document.querySelector('.app-sidebar').clientWidth
    })`);
    await setViewport(1000);
    await cdp.clickHydrated('button[aria-label="Collapse sidebar"]');
    await cdp.waitFor(() => cdp.evalJson("document.querySelector('.app-shell').dataset.sidebarCollapsed === 'true'"),
      5_000, 100, "collapsed desktop sidebar");
    assert.deepEqual(await measureOverflow(), { page: 0, sidebar: 0 });
    await cdp.clickHydrated('button[aria-label="Expand sidebar"]');
    await cdp.clickHydrated('.sidebar-link[href="/app/profile"]');
    await cdp.waitFor(() => cdp.evalJson("location.pathname === '/app/profile' && document.body.innerText.includes('Connected accounts')"),
      10_000, 100, "Profile sections");

    await setViewport(375);
    assert.deepEqual(await measureOverflow(), { page: 0, sidebar: 0 });
    await cdp.clickHydrated('.mobile-drawer-btn');
    await cdp.waitFor(() => cdp.evalJson("document.activeElement?.getAttribute('aria-label') === 'Close navigation'"),
      5_000, 100, "mobile drawer moves focus");
    await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await cdp.waitFor(() => cdp.evalJson("document.activeElement?.classList.contains('mobile-drawer-btn')"),
      5_000, 100, "Escape closes mobile drawer and restores focus");
    await cdp.clickHydrated('.theme-pill-btn');
    await cdp.waitFor(() => cdp.evalJson("Boolean(document.querySelector('[data-workspace-theme=light]'))"),
      5_000, 100, "warm-light theme");
    assert.deepEqual(await measureOverflow(), { page: 0, sidebar: 0 });
    await cdp.clickHydrated('.theme-pill-btn');
    await cdp.waitFor(() => cdp.evalJson("Boolean(document.querySelector('[data-workspace-theme=dark]'))"),
      5_000, 100, "dark theme");

    await cdp.send("Page.navigate", { url: `${web}${projectPath}/repository` });
    await cdp.waitFor(() => cdp.evalJson("location.pathname.endsWith('/repository') && document.body.innerText.includes('GitHub App configuration required')"),
      10_000, 100, "repository setup status");
    assert.deepEqual(await measureOverflow(), { page: 0, sidebar: 0 });
    const setupRequests = await cdp.send("Runtime.evaluate", { expression: `Promise.all([true, false].map(async (install) => {
      const response = await fetch('/api/workspace' + ${JSON.stringify(projectPath.replace("/app", ""))} + '/github/install/start', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ install })
      });
      return { status: response.status, message: (await response.json()).message };
    }))`, awaitPromise: true, returnByValue: true });
    for (const request of setupRequests.result.value) {
      assert.equal(request.status, 503);
      assert.match(request.message, /GITHUB_APP_ID/);
    }

    await setViewport(1000);
    await cdp.send("Page.navigate", { url: `${web}${projectPath}/manage` });
    const matchButton = (label, scope = "main") =>
      `[...document.querySelectorAll(${JSON.stringify(`${scope} button`)})].find(button => button.textContent.trim() === ${JSON.stringify(label)})`;
    async function clickProjectAction(label, scope) {
      const button = matchButton(label, scope);
      await cdp.waitFor(() => cdp.evalJson(`Boolean((${button}) && Object.keys(${button}).some(key => key.startsWith('__reactProps')))`),
        10_000, 100, label);
      await cdp.evalVoid(`(${button}).click()`);
    }
    await clickProjectAction("Archive project");
    await clickProjectAction("Archive project", '[role="dialog"]');
    await clickProjectAction("Delete project");
    const permanentDelete = matchButton("Permanently delete project", '[role="dialog"]');
    assert.equal(await cdp.evalJson(`(${permanentDelete}).disabled`), true);
    await cdp.typeHydrated('[role="dialog"] input[type="text"]', "Core Platform");
    assert.equal(await cdp.evalJson(`(${permanentDelete}).disabled`), false);
    await clickProjectAction("Cancel", '[role="dialog"]');
    await clickProjectAction("Restore project");
    await clickProjectAction("Restore project", '[role="dialog"]');
    await cdp.waitFor(() => cdp.evalJson(`Boolean(${matchButton("Archive project")})`),
      10_000, 100, "restored project");

    console.log("Regression metrics (ms):", JSON.stringify(metrics));
  } catch (err) {
    try {
      const diag = await cdp.evalJson(`({
        href: location.href,
        h1: document.querySelector('h1')?.textContent || null,
        errorBanner: document.querySelector('.banner-error, .form-error')?.textContent || null,
        switcherText: document.querySelector('.org-switcher-trigger')?.textContent || null
      })`);
      console.error("CDP failure diagnostic:", JSON.stringify({
        diag,
        lastRequests: cdp.requests.slice(-10),
        lastResponses: cdp.responses.slice(-10),
        failedRequests: cdp.failedRequests.slice(-10),
        exceptions: cdp.exceptions,
        consoleErrors: cdp.consoleErrors,
      }));
    } catch {
      // Ignore diagnostic failure if page closed.
    }
    throw err;
  } finally {
    browser.cleanup();
  }
});

test("HTTP auth security, welcome cookie gate, session revocation, and callback hygiene", async () => {
  const db = getDatabase();
  const tag = randomUUID();
  const email = `nav-http-${tag}@example.com`;
  fixtureEmails.push(email);
  const password = `NavHttp1!${tag}#2026`;

  // 1. Anonymous landing renders Get Started and protected routes redirect to sign-in.
  const homeRes = await fetch(`${web}/`, { redirect: "manual" });
  assert.equal(homeRes.status, 200);
  const homeHtml = await homeRes.text();
  assert.match(homeHtml, /Get Started/);

  for (const protectedPath of ["/welcome", "/app", "/app/projects", "/app/profile"]) {
    const res = await fetch(`${web}${protectedPath}`, { redirect: "manual" });
    assert.equal(res.status, 307, `Expected 307 for anonymous ${protectedPath}`);
    assert.match(res.headers.get("location") || "", /\/auth\/sign-in/);
  }

  // 2. Unauthenticated API boundary returns 401 cleanly.
  const unauthApi = await fetch(`${api}/workspace/bootstrap`);
  assert.equal(unauthApi.status, 401);

  // 3. External callback URLs & auth error banners render safely without redirect loops.
  const badCbRes = await fetch(`${web}/auth/sign-in?callbackUrl=https://evil.example/phish`);
  assert.equal(badCbRes.status, 200);
  const badCbHtml = await badCbRes.text();
  assert.ok(!badCbHtml.includes('value="https://evil.example/phish"'), "External callbackUrl leaked into form");

  for (const authErrorCode of ["OAuthSignin", "SessionRequired", "Configuration"]) {
    const errRes = await fetch(`${web}/auth/sign-in?error=${authErrorCode}`, { redirect: "manual" });
    assert.equal(errRes.status, 200, `Expected 200 for /auth/sign-in?error=${authErrorCode}`);
    const errHtml = await errRes.text();
    assert.match(errHtml, /form-error/, `Missing error feedback for ${authErrorCode}`);
  }

  // 4. Register user and verify welcome plays once and server cookie bypasses repeat visits.
  const jar = new CookieJar();
  await registerUserHttp(jar, { name: "Nadia Vance", email, password });
  const createdUser = await db.user.findUnique({ where: { email }, select: { id: true } });
  assert.ok(createdUser?.id, "Registered user not found in DB");


  // Invalid password attempt on new jar must fail cleanly with zero session token.
  const badJar = new CookieJar();
  const signInRes = await fetchWithJar(badJar, `${web}/auth/sign-in`);
  const badForm = await extractActionForm(await signInRes.text(), 'name="password"');
  badForm.set("email", email);
  badForm.set("password", "WrongPassword12345!");
  const failedLogin = await fetchWithJar(badJar, `${web}/auth/sign-in`, {
    method: "POST",
    headers: { Origin: web },
    body: badForm,
  });
  assert.equal(failedLogin.status, 200);
  assert.match(await failedLogin.text(), /Email or password is incorrect\./);
  assert.equal([...badJar.cookies.keys()].some((k) => k.includes("session-token")), false);

  // Authenticated /welcome renders greeting without visible Skip button.
  const welcomeRes = await fetchWithJar(jar, `${web}/welcome`);
  assert.equal(welcomeRes.status, 200);
  const welcomeHtml = await welcomeRes.text();
  assert.match(welcomeHtml, /Welcome, .*Nadia/);
  assert.ok(!/Skip introduction/i.test(welcomeHtml));
  assert.ok(!/<button[^>]*>\s*Skip\s*<\/button>/i.test(welcomeHtml));

  // Authenticated public/auth routes bypass /welcome straight into /app.
  for (const authEntry of ["/", "/auth/sign-in", "/auth/sign-up"]) {
    const r = await fetchWithJar(jar, `${web}${authEntry}`);
    assert.equal(r.status, 307, `Expected authenticated ${authEntry} to redirect`);
    assert.equal(r.headers.get("location"), "/app");
  }

  // When devcollab.welcome.seen matches active loginId, /welcome bypasses straight to /app.
  const dbSession = await db.session.findFirst({
    where: { userId: createdUser.id },
    select: { sessionToken: true },
  });
  assert.ok(dbSession?.sessionToken);
  jar.set("devcollab.welcome.seen", encodeURIComponent(dbSession.sessionToken));
  const seenWelcomeRes = await fetchWithJar(jar, `${web}/welcome`);
  assert.equal(seenWelcomeRes.status, 307);
  assert.equal(seenWelcomeRes.headers.get("location"), "/app");
  const invitePath = "/invitations/nav-regression-token";
  const nextInvite = await fetchWithJar(jar, `${web}/welcome?next=${encodeURIComponent(invitePath)}`);
  assert.equal(nextInvite.status, 307);
  assert.equal(nextInvite.headers.get("location"), invitePath);

  // Tampered session token cannot access protected routes.
  const tamperedJar = new CookieJar();
  tamperedJar.set("authjs.session-token", "tampered.invalid.jwt");
  const tamperedApp = await fetchWithJar(tamperedJar, `${web}/app`);
  assert.equal(tamperedApp.status, 307);
  assert.match(tamperedApp.headers.get("location") || "", /\/auth\/sign-in/);

  // Deleting DB session row revokes cookie access immediately.
  await db.session.deleteMany({ where: { userId: createdUser.id } });
  const revokedApp = await fetchWithJar(jar, `${web}/app`);
  assert.equal(revokedApp.status, 307);
  assert.match(revokedApp.headers.get("location") || "", /\/auth\/sign-in/);
});

import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { chromium } from "playwright-core";

if (process.env.PORTAL_BROWSER_PROVE_FAILURE === "1") {
  assert.equal("deliberately-broken", "expected", "intentional broken test must exit nonzero");
}

const targets = [
  ["deployed", process.env.PORTAL_BASE_URL],
  ["staging", process.env.PORTAL_STAGING_URL],
].filter(([, url]) => Boolean(url));
const resultsRoot = process.env.PORTAL_BROWSER_RESULTS_DIR || "test-results/browser";
const stagingMutationsEnabled = process.env.PORTAL_BROWSER_MUTATIONS === "1";
const productionMutationsEnabled = process.env.PORTAL_BROWSER_PRODUCTION_MUTATIONS === "1";
if (productionMutationsEnabled && !process.env.PORTAL_BASE_URL) {
  throw new Error("PORTAL_BROWSER_PRODUCTION_MUTATIONS=1 requires PORTAL_BASE_URL for the explicitly selected deployed target.");
}
if (stagingMutationsEnabled && process.env.PORTAL_BASE_URL && process.env.PORTAL_STAGING_URL
  && new URL(process.env.PORTAL_BASE_URL).origin === new URL(process.env.PORTAL_STAGING_URL).origin) {
  throw new Error("Staging mutations require PORTAL_STAGING_URL to use a different origin from PORTAL_BASE_URL.");
}
const suppliedSecrets = [process.env.AKADMIN_EMAIL, process.env.AKADMIN_PASS, process.env.PORTAL_LOGIN_PASSWORD].filter(Boolean);
const redact = (value) => {
  let safe = String(value ?? "");
  for (const secret of suppliedSecrets) safe = safe.replaceAll(secret, "[redacted]");
  return safe
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[redacted-email]")
    .replace(/https?:\/\/[^\s"')]+/g, (raw) => {
      try {
        const url = new URL(raw);
        return `${url.origin}${url.pathname}`;
      } catch {
        return "[redacted-url]";
      }
    })
    .slice(0, 500);
};

if (!targets.length) throw new Error("Set PORTAL_BASE_URL and optionally PORTAL_STAGING_URL.");
const hasAuthentikCredentials = Boolean(process.env.AKADMIN_EMAIL && process.env.AKADMIN_PASS);
const hasLocalLoginCredentials = Boolean(process.env.PORTAL_LOGIN_USERNAME && process.env.PORTAL_LOGIN_PASSWORD);
if (process.env.PORTAL_BROWSER_AUTHENTIK_SESSION !== "1" && !hasAuthentikCredentials
  && (process.env.PORTAL_BASE_URL || !hasLocalLoginCredentials)) {
  throw new Error("Set AKADMIN_EMAIL and AKADMIN_PASS for the deployed Authentik login, or set PORTAL_LOGIN_USERNAME and PORTAL_LOGIN_PASSWORD for local-only staging.");
}

const authenticatedChromeSession = process.env.PORTAL_BROWSER_AUTHENTIK_SESSION === "1";
const browserProfile = authenticatedChromeSession ? null : await mkdtemp(join(tmpdir(), "hanix-portal-browser-"));
const persistentContext = authenticatedChromeSession ? null : await chromium.launchPersistentContext(browserProfile, {
  executablePath: process.env.CHROME_BIN || "/run/current-system/sw/bin/google-chrome",
  headless: process.env.PORTAL_BROWSER_HEADLESS !== "0",
  args: ["--no-sandbox"],
  viewport: { width: 1365, height: 900 },
  ...(process.env.PORTAL_BROWSER_STORAGE_STATE ? { storageState: process.env.PORTAL_BROWSER_STORAGE_STATE } : {}),
});
const browser = authenticatedChromeSession
  ? await chromium.connectOverCDP(process.env.PORTAL_BROWSER_CDP_URL || "http://127.0.0.1:9242")
  : null;
const allResults = [];
let fatalError;

async function submitForm(page) {
  const submit = page.getByRole("button", { name: /^(sign in|continue|log in|login)$/i }).first();
  if (await submit.count()) await submit.click();
  else await page.keyboard.press("Enter");
}

async function authenticate(page, baseUrl, loginScreenshot, authFailureScreenshot) {
  const providerRequest = page.waitForResponse(
    (response) => new URL(response.url()).pathname === "/api/providers",
    { timeout: 3_000 },
  ).catch(() => null);
  await page.goto(baseUrl, { waitUntil: "domcontentloaded", timeout: 45_000 });
  await providerRequest;
  await page.screenshot({ path: loginScreenshot, mask: await page.locator("input").all() });
  let authMethod = "existing-session";
  let providerSelected = false;
  let lastSubmittedStep;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    if (await page.locator('nav[aria-label="Primary navigation"]').count()) {
      return process.env.PORTAL_BROWSER_AUTHENTIK_SESSION === "1" ? "authentik-existing-session" : authMethod;
    }

    const provider = page.locator(".provider-login a").first();
    if (!providerSelected && await provider.count()) {
      await provider.click();
      providerSelected = true;
      authMethod = "authentik";
      continue;
    }

    if (providerSelected) {
      const authentikIdentity = page.getByRole("textbox", { name: /email or username/i }).first();
      if (await authentikIdentity.count() && await authentikIdentity.isVisible()) {
        await authentikIdentity.fill(process.env.AKADMIN_EMAIL);
        await submitForm(page);
        lastSubmittedStep = "authentik-identity";
        await page.getByLabel(/password/i).first().waitFor({ state: "visible", timeout: 15_000 }).catch(() => null);
        continue;
      }
      const authentikPassword = page.getByLabel(/password/i).first();
      if (await authentikPassword.count() && await authentikPassword.isVisible()) {
        if (lastSubmittedStep === "authentik-password") break;
        await authentikPassword.fill(process.env.AKADMIN_PASS);
        await submitForm(page);
        lastSubmittedStep = "authentik-password";
        await page.locator('nav[aria-label="Primary navigation"]').waitFor({ state: "visible", timeout: 20_000 }).catch(() => null);
        continue;
      }
    }

    const password = page.locator('input[type="password"]').first();
    if (await password.count() && await password.isVisible().catch(() => false)) {
      const isLocalPortalForm = (await page.locator("#login-form").count()) > 0
        || (await page.getByRole("button", { name: /password reset token/i }).count()) > 0;
      if (lastSubmittedStep === "password") break;
      const localPassword = process.env.PORTAL_LOGIN_PASSWORD;
      if (isLocalPortalForm && !providerSelected && (!localPassword || !process.env.PORTAL_LOGIN_USERNAME)) break;
      const identity = page.locator(
        'input[type="email"], input[name="uidField"], input[name="username"], input[name="email"]',
      ).first();
      if (await identity.count() && await identity.isVisible()) {
        const current = await identity.inputValue().catch(() => "");
        if (!current) {
          if (isLocalPortalForm && !providerSelected) {
            authMethod = "local";
            await identity.fill(process.env.PORTAL_LOGIN_USERNAME);
          } else await identity.fill(process.env.AKADMIN_EMAIL);
        }
      }
      if (!(await password.inputValue().catch(() => ""))) {
        await password.fill(isLocalPortalForm && !providerSelected ? localPassword || "" : process.env.AKADMIN_PASS);
      }
      await submitForm(page);
      lastSubmittedStep = "password";
      await page.locator('nav[aria-label="Primary navigation"]').waitFor({ state: "visible", timeout: 20_000 }).catch(() => null);
      continue;
    }

    const identityOnly = page.locator(
      'input[type="email"], input[name="uidField"], input[name="username"], input[name="email"]',
    ).first();
    if (await identityOnly.count() && await identityOnly.isVisible()) {
      if (lastSubmittedStep === "identity") break;
      await identityOnly.fill(process.env.AKADMIN_EMAIL);
      await submitForm(page);
      lastSubmittedStep = "identity";
      await page.locator('input[type="password"]').first().waitFor({ state: "visible", timeout: 15_000 }).catch(() => null);
      continue;
    }
    await page.waitForTimeout(500);
  }
  if (!(await page.locator('nav[aria-label="Primary navigation"]').count())) {
    await page.screenshot({ path: authFailureScreenshot, mask: await page.locator("input").all() });
    const context = await page.evaluate(() => ({
      page: `${location.origin}${location.pathname}`,
      title: document.title,
      headings: [...document.querySelectorAll("h1,h2")].map((item) => item.textContent.trim()).slice(0, 8),
      inputs: [...document.querySelectorAll("input")].map((item) => ({ name: item.name, type: item.type, autocomplete: item.autocomplete })),
      buttons: [...document.querySelectorAll("button")].map((item) => item.textContent.trim()).filter(Boolean).slice(0, 10),
    }));
    throw new Error(`Portal login did not reach the authenticated shell: ${JSON.stringify(context)}`);
  }
  return authMethod;
}

async function runTarget(name, baseUrl) {
  const url = new URL(baseUrl);
  const output = join(resultsRoot, name);
  await mkdir(output, { recursive: true });
  const diagnostics = { target: url.origin, checks: [], trace: [], consoleErrors: [], pageErrors: [], failedRequests: [], httpErrors: [], pushRequests: [] };
  // Use a persistent, isolated Chrome profile because Push API subscriptions
  // are intentionally unavailable in incognito contexts.
  const ownsContext = !authenticatedChromeSession;
  const context = ownsContext
    ? persistentContext
    : browser.contexts()[0];
  const page = await context.newPage();
  const devtools = await context.newCDPSession(page);
  await Promise.all(["Page.enable", "Runtime.enable", "Network.enable"].map((method) => devtools.send(method)));
  const frameTree = await devtools.send("Page.getFrameTree");
  let authenticated = false;
  const ensureSidebarExpanded = async () => {
    if (await page.evaluate(() => document.body.classList.contains("collapsed"))) {
      await page.getByRole("button", { name: "Expand sidebar", exact: true }).click();
      await page.waitForFunction(() => !document.body.classList.contains("collapsed"));
    }
  };
  const check = async (label, fn) => {
    if (!authenticated && !["Portal login reaches usable Home", "Authentik provider login"].includes(label)) {
      diagnostics.checks.push({ name: label, passed: null, skipped: "login did not establish a session" });
      return false;
    }
    const started = Date.now();
    try {
      await ensureSidebarExpanded();
      await fn();
      diagnostics.checks.push({ name: label, passed: true });
      diagnostics.trace.push({ action: label, result: "passed", durationMs: Date.now() - started });
    } catch (error) {
      diagnostics.checks.push({ name: label, passed: false, error: redact(error.message) });
      diagnostics.trace.push({ action: label, result: "failed", durationMs: Date.now() - started });
      fatalError ||= error;
      await page.locator("dialog[open]").evaluateAll((dialogs) => dialogs.forEach((dialog) => dialog.close())).catch(() => {});
      return false;
    }
  };
  page.on("console", (message) => {
    if (message.type() === "error") {
      const source = message.location().url;
      let safeSource = "";
      try { const parsed = new URL(source); safeSource = `${parsed.origin}${parsed.pathname}`; } catch {}
      diagnostics.consoleErrors.push({ message: redact(message.text()), source: safeSource });
    }
  });
  page.on("pageerror", (error) => diagnostics.pageErrors.push({ message: redact(error.message), stack: redact(error.stack) }));
  page.on("requestfailed", (request) => {
    const failedUrl = new URL(request.url());
    diagnostics.failedRequests.push({ method: request.method(), path: failedUrl.pathname, error: redact(request.failure()?.errorText) });
  });
  page.on("response", (response) => {
    if (response.status() >= 400) {
      const failedUrl = new URL(response.url());
      diagnostics.httpErrors.push({ method: response.request().method(), path: failedUrl.pathname, status: response.status() });
    }
    const responseUrl = new URL(response.url());
    if (responseUrl.pathname.startsWith("/api/push/")) diagnostics.pushRequests.push({ method: response.request().method(), path: responseUrl.pathname, status: response.status() });
  });
  diagnostics.chromeDevToolsProtocol = {
    enabled: true,
    mainFrameId: frameTree.frameTree.frame.id,
    targetUrl: url.origin,
  };

  let temporaryWorkspace;
  const temporaryAppIds = [];
  const temporaryAppNames = [];
  try {
    let authMethod = "unknown";
    const localStaging = () => name === "staging" && authMethod === "local";
    await check("Portal login reaches usable Home", async () => {
      authMethod = await authenticate(page, baseUrl, join(output, "login-screen.png"), join(output, "login-flow-failure.png"));
      diagnostics.authMethod = authMethod;
      await page.locator("#home-recent-apps").waitFor({ state: "visible" });
      assert.equal(await page.locator("nav[aria-label='Primary navigation']").isVisible(), true);
      authenticated = true;
      const favicon = await page.evaluate(async () => {
        const response = await fetch("/favicon.svg");
        return { status: response.status, contentType: response.headers.get("content-type") };
      });
      assert.equal(favicon.status, 200, "the deployed Portal favicon must load");
      assert.match(favicon.contentType || "", /image\/svg\+xml/i);
      const assets = await page.evaluate(async () => Promise.all(
        [...document.querySelectorAll('script[src],link[rel="stylesheet"]')].map(async (asset) => {
          const url = new URL(asset.src || asset.href);
          const response = await fetch(url);
          return { version: url.searchParams.get("v"), status: response.status, cacheControl: response.headers.get("cache-control") };
        }),
      ));
      assert.ok(assets.length >= 2, "the stylesheet and application script must be present");
      assert.ok(assets.every((asset) => asset.status === 200 && /no-store/i.test(asset.cacheControl || "")), "assets must load successfully without stale browser caching");
      diagnostics.staticAssets = assets;
      await page.screenshot({ path: join(output, "home-sidebar-controls.png") });
    });
    await check("isolated staging application fixtures are available for Home acceptance", async () => {
      if (!localStaging() || !stagingMutationsEnabled) return;
      const nonce = Date.now();
      const fixtures = [
        { name: `browser-embedded-${nonce}`, mode: "embedded" },
        { name: `browser-external-${nonce}`, mode: "external" },
      ];
      for (const fixture of fixtures) {
        const created = await page.evaluate(async (item) => {
          const response = await fetch("/api/admin/apps", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ name: item.name, description: "Temporary browser acceptance fixture", url: "https://example.com/", source: "custom", mode: item.mode, icon: "grid", monitor: false }),
          });
          return response.status;
        }, fixture);
        assert.equal(created, 201, "isolated staging must accept each temporary application fixture");
      }
      temporaryAppNames.push(...fixtures.map((item) => item.name));
      const fixtureIds = await page.evaluate(async (names) => {
        const response = await fetch("/api/apps");
        const items = response.ok ? await response.json() : [];
        return names.map((name) => items.find((item) => item.name === name)?.id ?? null);
      }, temporaryAppNames);
      assert.ok(fixtureIds.every(Boolean), "temporary staging apps must appear in the authorized directory");
      temporaryAppIds.push(...fixtureIds);
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.waitForSelector('nav[aria-label="Primary navigation"]');
    });
    await check("Authentik provider login", async () => {
      if (name === "staging") assert.ok(["authentik", "local"].includes(authMethod));
      else if (authMethod === "authentik-existing-session" && process.env.PORTAL_BROWSER_AUTHENTIK_SESSION === "1") {
        const identity = await page.evaluate(async () => {
          const response = await fetch("/api/me");
          const value = response.ok ? await response.json() : {};
          return { status: response.status, administrator: value.role === "administrator" };
        });
        assert.equal(identity.status, 200, "the returning Authentik session must remain authenticated");
        assert.equal(identity.administrator, true, "the returning Authentik session must retain its authorized role");
      } else assert.equal(authMethod, "authentik", "the deployed Portal must expose and complete Authentik sign-in");
    });

    await check("brand assets, authorized icon mapping, and installable PWA", async () => {
      const result = await page.evaluate(async () => {
        const assetManifestResponse = await fetch("/assets/manifest.json");
        const pwaLink = document.querySelector('link[rel="manifest"]');
        const pwaResponse = pwaLink ? await fetch(pwaLink.href) : null;
        const pwa = pwaResponse?.ok ? await pwaResponse.json() : null;
        const apiResponse = await fetch("/api/apps");
        const apps = apiResponse.ok ? await apiResponse.json() : [];
        const localAppIcons = [...document.querySelectorAll("#home-app-list .app-icon img")];
        await Promise.all(localAppIcons.map((image) => image.decode().catch(() => null)));
        return {
          brand: [...document.querySelectorAll(".brand img")].map((image) => ({ src: new URL(image.src).pathname, loaded: image.complete && image.naturalWidth > 0 })),
          assetManifestStatus: assetManifestResponse.status,
          assetManifest: assetManifestResponse.ok ? await assetManifestResponse.json() : null,
          pwaStatus: pwaResponse?.status ?? 0,
          pwa,
          serviceWorkerSource: await (await fetch("/service-worker.js")).text(),
          pwaIconStatuses: await Promise.all((pwa?.icons ?? []).map(async (icon) => (await fetch(icon.src)).status)),
          serviceWorkerSupport: "serviceWorker" in navigator,
          serviceWorkers: "serviceWorker" in navigator ? (await navigator.serviceWorker.getRegistrations()).map((registration) => ({
            scope: new URL(registration.scope).pathname,
            active: registration.active?.state ?? null,
          })) : [],
          apps: apps.map((item) => ({ id: item.id, registryId: item.registryId, name: item.name })),
          appIcons: localAppIcons.map((image) => ({ src: new URL(image.src).pathname, loaded: image.complete && image.naturalWidth > 0 })),
          unlabeledButtons: [...document.querySelectorAll("button")].filter((button) => !button.getAttribute("aria-label") && !button.title && !button.innerText.trim()).length,
        };
      });
      const expectedAssetVersion = JSON.parse(await readFile(new URL("../../package.json", import.meta.url), "utf8")).version;
      result.expectedAssetVersion = expectedAssetVersion;
      result.assetVersionsMatch = diagnostics.staticAssets?.every((asset) => asset.version === expectedAssetVersion) ?? false;
      diagnostics.assetAudit = result;
      assert.ok(result.brand.length >= 1 && result.brand.every((image) => image.loaded), "the approved local brand SVG must load in the browser");
      assert.ok(result.assetVersionsMatch, "static asset query versions must match the candidate package version");
      assert.equal(result.assetManifestStatus, 200, "the local asset lookup manifest must be served");
      assert.ok(Array.isArray(result.assetManifest.registryIcons), "asset lookup must be separate from the live application directory");
      assert.equal(result.pwaStatus, 200, "the linked web app manifest must load");
      assert.equal(result.pwa.display, "standalone");
      assert.match(result.serviceWorkerSource, new RegExp(`hanix-portal-shell-v${expectedAssetVersion.replaceAll(".", "\\.")}`), "the deployed service-worker cache must use the current Portal version so existing PWAs discard stale shell assets");
      assert.match(result.serviceWorkerSource, new RegExp(`/theme\\.css\\?v=${expectedAssetVersion.replaceAll(".", "\\.")}`), "the service worker must preload the same versioned stylesheet as the current shell");
      assert.ok(result.pwaIconStatuses.length >= 4 && result.pwaIconStatuses.every((status) => status === 200), "PWA standard and maskable icons must all load");
      assert.ok(result.serviceWorkerSupport && result.serviceWorkers.some((worker) => worker.active === "activated"), "the Portal must register an active shell service worker");
      const shellHtml = await readFile(new URL("../../web/index.html", import.meta.url), "utf8");
      assert.match(shellHtml, /updateViaCache:\"none\"/, "service-worker updates must bypass a stale browser script cache");
      assert.match(shellHtml, /registration\.update\(\)/, "each shell load must request a worker update instead of leaving the PWA pinned to an old shell");
      assert.ok(result.apps.length > 0, "the authorized application API must return real records");
      assert.ok(result.appIcons.every((image) => image.loaded), "rendered authorized app icons must load from local assets");
      assert.equal(result.unlabeledButtons, 0, "icon-only controls must have accessible names");
    });

    await check("approved viewport screenshot and responsive baseline", async () => {
      await page.locator('button[data-view="home"]').click();
      await page.locator("#home-recent-apps").waitFor({ state: "visible" });
      const defaultHome = await page.evaluate(async () => (await (await fetch("/api/preferences")).json()).homeDesktop ?? []);
      if (name === "staging") assert.equal(defaultHome.length, 1, "a newly initialized staging Home must have a compact clock/date workspace, not an auto-populated app grid");
      else if (diagnostics.assetAudit?.assetVersionsMatch) {
        const desktopCanvas = page.locator("#home-desktop-elements");
        if (await desktopCanvas.count()) {
          await page.waitForFunction((expectedIds) => {
            const observedIds = [...document.querySelectorAll("#home-desktop-elements > .home-desktop-pane")].map((pane) => pane.dataset.elementId);
            return observedIds.length === expectedIds.length && expectedIds.every((id, index) => observedIds[index] === id);
          }, defaultHome.map((item) => item.id));
          const observedHome = await desktopCanvas.locator(".home-desktop-pane").evaluateAll((panes) => panes.map((pane) => pane.dataset.elementId));
          assert.deepEqual(observedHome, defaultHome.map((item) => item.id), "production Home must render the user's saved elements in order without rewriting their layout");
        }
      } else {
        diagnostics.checks.push({ name: "production Home saved-layout rendering", passed: null, skipped: "the deployed static bundle predates this browser suite's candidate and is reported separately by the asset-version check" });
      }
      if (name === "staging") {
        assert.equal(defaultHome[0].type, "widget");
        assert.equal(defaultHome[0].widgetType, "clock");
        assert.equal(await page.locator(".home-desktop-pane .clock-widget time").isVisible(), true, "new Home must show its useful clock widget");
        assert.equal(await page.locator(".home-desktop-pane.app-pane").count(), 0, "new Home must not auto-populate application embeds");
      }
      assert.equal(await page.locator("#home-app-list").isHidden(), true, "authorized apps must start inside the collapsed Home group");
      assert.equal(await page.locator("#home-app-list").evaluate((list) => list.parentElement.classList.contains("home-navigation")), true, "app launchers must be children of the Home navigation group");
      const viewports = [[1672, 941], [1280, 800], [1920, 1080], [390, 844]];
      diagnostics.viewportAudit = [];
      for (const [width, height] of viewports) {
        await page.setViewportSize({ width, height });
        if (width > 700 && await page.locator("#home-app-list").isHidden()) await page.locator("#home-apps-toggle").click();
        await page.waitForTimeout(150);
        if (width > 700) assert.notEqual(await page.locator("#home-app-list button span:last-child").first().evaluate((element) => getComputedStyle(element).display), "none", "desktop authorized-app labels must remain visible beside their icons");
        const layout = await page.evaluate(() => ({
          viewport: { width: innerWidth, height: innerHeight },
          sidebarRight: document.querySelector(".sidebar").getBoundingClientRect().right,
          document: { width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight },
          bodyClass: document.body.className,
          heading: document.querySelector("h1")?.textContent?.trim() || "",
          visibleText: document.querySelector("#view")?.innerText?.slice(0, 1500) || "",
          overflowElements: [...document.querySelectorAll("body *")].map((element) => ({ tag: element.tagName.toLowerCase(), id: element.id || "", className: typeof element.className === "string" ? element.className : "", right: Math.round(element.getBoundingClientRect().right), width: Math.round(element.getBoundingClientRect().width), scrollWidth: element.scrollWidth, clientWidth: element.clientWidth })).filter((element) => element.right > innerWidth + 1 || element.scrollWidth > element.clientWidth + 1).slice(0, 12),
        }));
        diagnostics.viewportAudit.push(layout);
        if (width === 390) {
          assert.ok(layout.sidebarRight <= 76, `portrait layout must automatically compact the sidebar so the Home canvas remains usable: ${JSON.stringify(layout)}`);
          if (!(await page.locator("#home-app-list").isHidden())) await page.getByRole("button", { name: "Collapse authorized apps" }).click();
          const appToggle = page.getByRole("button", { name: "Expand authorized apps" });
          assert.equal(await appToggle.isVisible(), true, "mobile users must be able to expand the Home application list");
          await appToggle.click();
          assert.equal(await page.locator("#home-app-list").isHidden(), false, "authorized app shortcuts must appear in the expanded mobile Home group");
          await page.getByRole("button", { name: "Collapse authorized apps" }).click();
          const homeFrame = page.locator("#home-desktop-elements iframe[data-app-id]").first();
          if (await homeFrame.count()) {
            await homeFrame.scrollIntoViewIfNeeded();
            const embeddedContent = homeFrame.contentFrame().locator("body > *");
            await embeddedContent.first().waitFor({ state: "attached", timeout: 20_000 });
            assert.ok(await embeddedContent.count() > 0, "the mobile Home embed must render its real authorized application content");
            await page.screenshot({ path: join(output, "home-mobile-embedded-app-390x844.png") });
            await page.evaluate(() => window.scrollTo(0, 0));
          }
        }
        await page.screenshot({ path: join(output, `home-${width}x${height}.png`), fullPage: true });
        assert.equal(layout.document.width <= width, true, `${width}x${height} has horizontal overflow`);
      }
      await page.setViewportSize({ width: 1365, height: 900 });
    });

    await check("normal view hides editing and desktop-window controls", async () => {
      const visible = await page.evaluate(() => [...document.querySelectorAll("button")]
        .filter((button) => button.getClientRects().length && getComputedStyle(button).visibility !== "hidden")
        .map((button) => (button.getAttribute("aria-label") || button.title || button.innerText).trim()));
      assert.equal(visible.some((label) => /^(pin app|add widget|add app|maximize|minimize|close pane|remove element)$/i.test(label)), false,
        `normal view exposes controls that belong in edit mode: ${visible.filter((label) => /pin app|add widget|add app|maximize|minimize|close pane|remove element/i.test(label)).join(", ")}`);
      assert.equal(await page.locator(".workspace-pane button[aria-label*='Maximize'], .workspace-pane button[aria-label*='Minimize']").count(), 0);
      assert.equal(await page.locator("dialog:visible").count(), 0, "normal view must not leave an element editor open");
    });

    await check("Home search and notifications controls are usable", async () => {
      await page.getByRole("button", { name: "Search applications" }).click();
      const search = page.getByRole("searchbox", { name: "Search applications" });
      await search.fill(localStaging() ? temporaryAppNames[0] : "resume");
      assert.equal(await page.locator("#home-recent-apps > button:visible").count(), 1, "search should filter authorized application shortcuts");
      await search.press("Escape");
      assert.equal(await search.isHidden(), true, "Escape should close application search");
      await page.getByRole("button", { name: "Notification settings" }).click();
      const dialog = page.locator("#notification-settings");
      await dialog.waitFor({ state: "visible" });
      await dialog.getByRole("button", { name: "Close" }).click();
      await dialog.waitFor({ state: "hidden" });
    });

    if (name === "deployed") {
      await check("push opt-in, test delivery, and disable affect only this device", async () => {
        await context.grantPermissions(["notifications"], { origin: url.origin });
        await page.getByRole("button", { name: "Notification settings" }).click();
        const dialog = page.locator("#notification-settings");
        await dialog.waitFor({ state: "visible" });
        const initial = await page.evaluate(async () => {
          const registration = await navigator.serviceWorker.ready;
          const config = await (await fetch("/api/push/config")).json();
          const fingerprint = config.publicKey ? Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(config.publicKey))), (byte) => byte.toString(16).padStart(2, "0")).join("") : null;
          return {
            hasSubscription: Boolean(await registration.pushManager.getSubscription()),
            storedCount: (await (await fetch("/api/push/subscription")).json()).count,
            enabled: config.enabled,
            publicKeyFingerprint: fingerprint,
          };
        });
        diagnostics.pushLifecycle = { initial };
        assert.equal(initial.enabled, true, "deployed Portal must have VAPID delivery configured");
        assert.equal(initial.hasSubscription, false, "push verification must use an isolated Chrome browser context");
        try {
          await page.getByRole("button", { name: "Enable push" }).click();
          await page.getByText("Push notifications are enabled on this device.", { exact: true }).waitFor();
          await page.waitForFunction(async () => Boolean(await (await navigator.serviceWorker.ready).pushManager.getSubscription()));
          const registeredCount = await page.evaluate(async () => (await (await fetch("/api/push/subscription")).json()).count);
          diagnostics.pushLifecycle.registeredCount = registeredCount;
          assert.equal(registeredCount, initial.storedCount + 1, "enable must persist exactly one device subscription");
          await page.screenshot({ path: join(output, "push-settings-enabled-1365x900.png") });

          await page.getByRole("button", { name: "Send test notification" }).click();
          await page.getByText("A test notification was sent to this device.", { exact: true }).waitFor();
          await page.waitForFunction(async () => {
            const registration = await navigator.serviceWorker.ready;
            const notifications = await registration.getNotifications();
            return notifications.some((notification) => notification.title === "HaNix Portal"
              && notification.body === "A service status changed. Open HaNix Portal to review current authorized notices.");
          }, null, { timeout: 20_000 });
          diagnostics.pushLifecycle.testDelivery = "accepted and received by this Chrome service worker";

          const beforeDisable = await page.evaluate(async () => Boolean(await (await navigator.serviceWorker.ready).pushManager.getSubscription()));
          await page.getByRole("button", { name: "Disable this device" }).click();
          await page.waitForFunction(() => /disabled on this device|enabled on another device|could not be disabled/i.test(document.querySelector("[data-push-status]")?.textContent || ""));
          await page.waitForFunction(async () => !(await (await navigator.serviceWorker.ready).pushManager.getSubscription()));
          const disabledCount = await page.evaluate(async () => (await (await fetch("/api/push/subscription")).json()).count);
          diagnostics.pushLifecycle.disabledCount = disabledCount;
          diagnostics.pushLifecycle.beforeDisable = beforeDisable;
          diagnostics.pushLifecycle.hasSubscriptionAfterDisable = await page.evaluate(async () => Boolean(await (await navigator.serviceWorker.ready).pushManager.getSubscription()));
          diagnostics.pushLifecycle.disabledStatus = await dialog.locator("[data-push-status]").innerText();
          await page.screenshot({ path: join(output, "push-settings-disabled-1365x900.png") });
          assert.equal(disabledCount, initial.storedCount, "disable must remove only this device's stored endpoint");
          await dialog.getByRole("button", { name: "Close" }).click();
        } finally {
          const cleanup = await page.evaluate(async () => {
            const registration = await navigator.serviceWorker.ready;
            const subscription = await registration.pushManager.getSubscription();
            let removed = true;
            if (subscription) {
              const response = await fetch("/api/push/subscription", { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ endpoint: subscription.endpoint }) });
              removed = response.ok;
              await subscription.unsubscribe();
            }
            for (const notification of await registration.getNotifications()) notification.close();
            return { removed, storedCount: (await (await fetch("/api/push/subscription")).json()).count };
          });
          const dialog = page.locator("#notification-settings");
          if (await dialog.isVisible().catch(() => false)) {
            await dialog.getByRole("button", { name: "Close" }).click().catch(() => dialog.evaluate((element) => element.close()));
          }
          diagnostics.pushLifecycle.cleanup = cleanup;
          assert.equal(cleanup.removed, true, "test cleanup must remove the temporary device subscription");
          assert.equal(cleanup.storedCount, initial.storedCount, "test cleanup must preserve subscriptions belonging to other devices");
        }
      });
    } else {
      diagnostics.checks.push({ name: "push opt-in, test delivery, and disable affect only this device", passed: null, skipped: "push delivery is verified against the deployed authenticated Portal only" });
    }

    await check("Home has no top heading and keeps search, notifications, and editing in the sidebar", async () => {
      assert.equal(await page.locator(".home-heading, #view > .page-heading").count(), 0, "Home must not render a top header");
      for (const selector of ["[data-home-search-toggle]", "[data-home-notifications]", "#home-edit-sidebar"]) {
        assert.equal(await page.locator(`.sidebar ${selector}`).count(), 1, `${selector} must live in the sidebar`);
      }
      const homeEditGeometry = await page.locator("#home-edit-sidebar").evaluate((button) => {
        const rect = button.getBoundingClientRect();
        return { visible: getComputedStyle(button).display !== "none", bottom: rect.bottom, radius: getComputedStyle(button).borderRadius, width: rect.width, themeTop: document.querySelector("#theme").getBoundingClientRect().top, pencilVisible: getComputedStyle(button.querySelector("svg")).display !== "none" };
      });
      assert.equal(homeEditGeometry.visible, true, "Home edit must be visible in the account rail");
      assert.ok(homeEditGeometry.bottom <= homeEditGeometry.themeTop, `the circular pencil must sit above Theme: ${JSON.stringify(homeEditGeometry)}`);
      assert.equal(homeEditGeometry.radius, "50%", "the Home edit control must be circular");
      assert.equal(homeEditGeometry.pencilVisible, true, "the Home edit control must display a pencil");
      await page.getByRole("button", { name: "Edit workspace", exact: true }).click();
      assert.equal(await page.locator("#home-inspector").isVisible(), true, "sidebar editing control must open the Home toolbox");
      await page.getByRole("button", { name: "Cancel edits" }).click();
      assert.equal(await page.locator("#home-inspector").isVisible(), false, "cancel must close the Home toolbox");
      const geometry = await page.evaluate(() => {
        const sidebar = document.querySelector(".sidebar").getBoundingClientRect();
        const canvas = document.querySelector("#view").getBoundingClientRect();
        return { sidebarRight: sidebar.right, canvasLeft: canvas.left, canvasRight: canvas.right, viewportRight: innerWidth, canvasHeight: canvas.height, viewportHeight: innerHeight };
      });
      assert.equal(geometry.canvasLeft, geometry.sidebarRight, `Home canvas must start at the live sidebar edge: ${JSON.stringify(geometry)}`);
      assert.ok(geometry.canvasRight >= geometry.viewportRight - 1, `Home canvas must follow viewport width: ${JSON.stringify(geometry)}`);
      assert.ok(geometry.canvasHeight >= geometry.viewportHeight, `Home canvas must follow viewport height: ${JSON.stringify(geometry)}`);
    });

    await check("Home editor builds live widgets and authorized embeds from an empty draft", async () => {
      await page.setViewportSize({ width: 1365, height: 900 });
      const preferencesBefore = await page.evaluate(async () => (await (await fetch("/api/preferences")).json()));
      const savedBefore = preferencesBefore.homeDesktop ?? [];
      await page.getByRole("button", { name: "Edit workspace" }).click();
      assert.equal(await page.locator("#home-inspector").isVisible(), true, "edit mode must open a dedicated Home inspector");
      await page.getByRole("button", { name: "+ Add element" }).click();
      await page.getByRole("tab", { name: "Layout" }).click();
      await page.getByRole("button", { name: "Start empty" }).click();
      await page.getByRole("tab", { name: "Elements" }).click();
      const app = await page.evaluate(async (allowLocalFixture) => (await (await fetch("/api/apps")).json()).find((item) => item.launchable !== false && item.mode === "embedded" && (item.registryManaged || allowLocalFixture)), localStaging());
      assert.ok(app, "the authorized directory must include a launchable app approved for embedding");
      await page.getByRole("button", { name: "Apps", exact: true }).click();
      assert.equal(await page.getByRole("button", { name: `Add ${app.name}` }).count(), 1, "the inspector must list the real authorized embedded app");
      assert.equal(await page.getByRole("button", { name: "Add HaNix Portal" }).count(), 0, "the Portal must not list itself as an application to add");
      await page.getByRole("button", { name: "Widgets", exact: true }).click();
      await page.getByRole("button", { name: "Apps", exact: true }).click();
      await page.getByRole("button", { name: `Add ${app.name}` }).click();
      await page.getByRole("button", { name: "Widgets", exact: true }).click();
      await page.getByRole("button", { name: "Add Clock" }).click();
      await page.getByRole("button", { name: "Add Calendar" }).click();
      await page.getByRole("button", { name: "Add Notifications" }).click();
      await page.getByRole("button", { name: "Add Cluster health" }).click();
      await page.locator("#home-desktop-elements .home-desktop-pane .clock-widget time").waitFor();
      await page.locator(".home-calendar-grid").waitFor();
      if (!localStaging()) await page.waitForFunction(
        () => document.querySelectorAll(".home-cluster-node").length >= 2,
        null,
        { timeout: 20_000 },
      );
      assert.ok(await page.locator(".home-calendar-grid [role=gridcell]").count() >= 28, "calendar days must be generated from the current month");
      assert.equal(await page.locator(".home-calendar-agenda").count(), 1, "the calendar must reserve an agenda beside the live month grid");
      assert.equal(await page.locator("#home-desktop-elements").evaluate((grid) => {
        const panes = [...grid.querySelectorAll(":scope > .workspace-pane")].map((pane) => pane.getBoundingClientRect());
        return panes.some((first, index) => panes.slice(index + 1).some((second) => first.left < second.right && first.right > second.left && first.top < second.bottom && first.bottom > second.top));
      }), false, "the shared Home canvas placement must not overlap its panes");
      const calendarMonth = await page.locator(".home-calendar-heading strong").innerText();
      await page.getByRole("button", { name: "Previous month" }).click();
      assert.notEqual(await page.locator(".home-calendar-heading strong").innerText(), calendarMonth, "calendar month navigation must update its dates");
      await page.getByRole("button", { name: "Next month" }).click();
      assert.equal(await page.locator(".home-calendar-heading strong").innerText(), calendarMonth);
      assert.equal(await page.locator(".home-desktop-pane").filter({ hasText: "Add an iCalendar feed in edit mode" }).count(), 1, "the calendar widget must show its live feed setup state when no URL is configured");
      const frame = page.locator(`#home-desktop-elements iframe[data-app-id="${app.id}"]`);
      await frame.waitFor({ state: "attached" });
      assert.equal(await frame.getAttribute("src"), `/api/apps/${app.id}/frame`, "embedded content must use the authenticated app route");
      assert.equal(await page.locator(".home-embedded-app .workspace-frame-fallback").count(), 0, "app embeds must not offer a new-window fallback");
      const desktopGeometry = await page.evaluate(() => {
        const embed = document.querySelector(".home-embedded-app").getBoundingClientRect();
        const calendar = document.querySelector(".home-calendar-grid");
        const calendarPane = document.querySelector(".home-desktop-pane:has(.home-calendar-grid)").getBoundingClientRect();
        const lastDay = [...calendar.querySelectorAll('[role="gridcell"]')].filter((cell) => cell.textContent.trim()).at(-1).getBoundingClientRect();
        const rows = [...document.querySelectorAll(".home-cluster-node")].map((row) => {
          const rect = row.getBoundingClientRect();
          const children = [...row.children].map((child) => child.getBoundingClientRect());
          return { x: rect.x, y: rect.y, width: rect.width, separated: children.every((child, index) => index === 0 || children[index - 1].right <= child.left + 1) };
        });
        const calendarPaneElement = calendar.closest(".home-desktop-pane");
        return { embed: { top: embed.top, bottom: embed.bottom, height: embed.height }, calendarLastDay: { top: lastDay.top, bottom: lastDay.bottom, paneTop: calendarPane.top, paneBottom: calendarPane.bottom, paneHeight: calendarPane.height, paneGridRow: calendarPaneElement.style.gridRow }, rows };
      });
      diagnostics.homeDesktopGeometry = desktopGeometry;
      diagnostics.homeLayout = await page.evaluate(async () => (await (await fetch("/api/preferences")).json()).homeDesktop);
      await page.screenshot({ path: join(output, "home-template-draft.png") });
      assert.ok(desktopGeometry.embed.top < 900 && desktopGeometry.embed.bottom > desktopGeometry.embed.top, "the approved app embed must be visible in the desktop Home viewport");
      assert.ok(desktopGeometry.calendarLastDay.bottom <= desktopGeometry.calendarLastDay.paneBottom, "the final calendar week must fit inside its pane");
      if (!localStaging()) {
        assert.ok(desktopGeometry.rows.length >= 2 && desktopGeometry.rows.every((row) => Math.abs(row.x - desktopGeometry.rows[0].x) < 1), "live node rows must stack in one readable cluster column");
        assert.ok(desktopGeometry.rows.every((row) => row.separated), "node names, status, and live CPU/RAM readings must not overlap");
      } else {
        const reportedNodes = await page.evaluate(async () => {
          const response = await fetch("/api/status");
          const body = response.ok ? await response.json() : {};
          return Array.isArray(body.nodes) ? body.nodes.length : 0;
        });
        assert.equal(desktopGeometry.rows.length, reportedNodes, "local Home must render only the node records returned by its status API");
      }
      if (!new URL(app.url).hostname.endsWith(".example.test")) {
        await frame.scrollIntoViewIfNeeded();
        const embeddedFrame = frame.contentFrame();
        const embeddedContent = embeddedFrame.locator("body *:visible").first();
        await embeddedContent.waitFor({ state: "visible", timeout: 20_000 });
        const visibleElement = await embeddedContent.evaluate((element) => {
          const bounds = element.getBoundingClientRect();
          return { tagName: element.tagName.toLowerCase(), width: Math.round(bounds.width), height: Math.round(bounds.height) };
        });
        assert.ok(visibleElement.width > 0 && visibleElement.height > 0, "the approved production app iframe must contain a visible element");
      }
      const liveStatus = await page.evaluate(async () => {
        const response = await fetch("/api/status");
        const body = response.ok ? await response.json() : {};
        return (body.nodes || []).filter((node) => Number.isFinite(node.cpuPercent) && Number.isFinite(node.memoryBytes) && Number.isFinite(node.memoryTotalBytes) && node.memoryTotalBytes > 0).length;
      });
      await page.waitForFunction(() => [...document.querySelectorAll(".home-cluster-metrics")].some((item) => item.textContent.includes("CPU ") || item.textContent.includes("Resource metrics unavailable")), null, { timeout: 10_000 });
      if (liveStatus > 0) assert.match(await page.locator(".home-cluster-metrics").first().innerText(), /CPU .*RAM/, "the cluster widget must show the available live resource readings");
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({ path: join(output, "home-template-draft.png") });
      const notificationPane = page.locator(".home-desktop-pane").filter({ hasText: "Service notifications" });
      await notificationPane.getByRole("button", { name: "Remove element" }).click();
      assert.equal(await page.locator(".home-desktop-pane").filter({ hasText: "Service notifications" }).count(), 0, "Home and named workspaces must share the element delete action");
      await page.getByRole("button", { name: "Cancel edits" }).click();
      const savedAfter = await page.evaluate(async () => (await (await fetch("/api/preferences")).json()).homeDesktop ?? []);
      assert.deepEqual(savedAfter, savedBefore, "cancel must discard the draft without changing saved preferences");
      try {
        await page.setViewportSize({ width: 390, height: 844 });
        if (await page.getByRole("button", { name: "Collapse sidebar", exact: true }).isVisible()) {
          await page.getByRole("button", { name: "Collapse sidebar", exact: true }).click();
        }
        await page.getByRole("button", { name: "Edit workspace" }).click();
        await page.getByRole("tab", { name: "Layout" }).click();
        await page.getByRole("button", { name: "Start empty" }).click();
        await page.getByRole("tab", { name: "Elements" }).click();
        await page.getByRole("button", { name: "Widgets", exact: true }).click();
        await page.getByRole("button", { name: "Add Clock" }).click();
        const mobileSaveResponse = page.waitForResponse((response) => response.url().endsWith("/api/preferences") && response.request().method() === "PUT");
        await page.getByRole("button", { name: "Save layout" }).click();
        const mobileSave = await mobileSaveResponse;
        const mobileSaveBody = await mobileSave.json().catch(() => ({}));
        diagnostics.homeMobileSave = { status: mobileSave.status(), body: mobileSaveBody };
        const mobileHome = mobileSaveBody.homeMobileDesktop;
        assert.equal(mobileSave.ok(), true, `mobile Home layout save must succeed: ${JSON.stringify(diagnostics.homeMobileSave)}`);
        assert.ok(Array.isArray(mobileHome), `mobile Home layout must be returned: ${JSON.stringify(diagnostics.homeMobileSave)}`);
        assert.equal(mobileHome.length, 1, "mobile Home must save its own layout");
        assert.equal(mobileHome[0].w, 12, "mobile Home widgets must persist full-width geometry");
        await page.setViewportSize({ width: 1365, height: 900 });
        assert.deepEqual(await page.evaluate(async () => (await (await fetch("/api/preferences")).json()).homeDesktop), savedBefore, "mobile Home edits must leave desktop Home unchanged");
      } finally {
        await page.evaluate(async (original) => fetch("/api/preferences", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...original, homeMobileDesktop: original.homeMobileDesktop ?? null }) }), preferencesBefore);
        await page.setViewportSize({ width: 1365, height: 900 });
        await page.reload({ waitUntil: "domcontentloaded" });
        await page.waitForSelector('nav[aria-label="Primary navigation"]');
      }
    });

    await check("authorized application directory and denied application route", async () => {
      const apps = await page.evaluate(async () => {
        const response = await fetch("/api/apps");
        return { status: response.status, items: response.ok ? await response.json() : [] };
      });
      assert.equal(apps.status, 200);
      assert.ok(Array.isArray(apps.items));
      assert.ok(apps.items.length >= 2, "the granted user must see at least two authorized applications");
      const portalRecord = apps.items.find((item) => item.registryId === "hanix-portal");
      if (name !== "staging" || authMethod !== "local") assert.ok(portalRecord?.registryManaged, "the Portal remains registered for HaNix deployment management");
      const launchers = apps.items.filter((item) => item.launchable !== false && item.registryId !== "hanix-portal");
      assert.equal(launchers.some((item) => item.registryId === "hanix-portal"), false, "HaNix Portal must be excluded from the user application directory");
      const forgejo = launchers.find((item) => item.registryId === "forgejo");
      if (forgejo) assert.equal(forgejo.mode, "embedded", "Forgejo's explicit HaNix frame ancestor policy must enable in-portal embedding");
      const expectedEmbeddedApps = name === "staging" && authMethod === "local" ? [] : ["authentik", "forgejo", "outline", "resume", "vaultwarden"];
      const actualEmbeddedApps = launchers.filter((item) => item.registryManaged && item.mode === "embedded").map((item) => item.registryId).sort();
      assert.deepEqual(actualEmbeddedApps, expectedEmbeddedApps, "only the five apps with an explicit HaNix Portal frame allowlist may be embedded");
      const infrastructureServices = apps.items.filter((item) => item.registryManaged && item.capabilities?.web === false);
      diagnostics.catalogAudit = {
        records: apps.items.map(({ registryId, name, title, icon, lightIcon, launchable, url, mode, capabilities }) => ({ registryId, name, title, icon, lightIcon, launchable, url, mode, web: capabilities?.web })),
        launcherCount: launchers.length,
        infrastructureCount: infrastructureServices.length,
      };
      if (name === "deployed" && (await page.evaluate(async () => (await fetch("/api/me")).json())).role === "administrator") {
        assert.ok(infrastructureServices.length > 0, "administrators must see registered non-web services");
        assert.ok(infrastructureServices.every((item) => item.launchable === false && item.url === ""), "headless services must not become launchers");
      }
      const collapse = page.getByRole("button", { name: "Collapse sidebar" });
      await collapse.click();
      assert.equal(await page.evaluate(() => document.body.classList.contains("collapsed")), true);
      const collapsedLabels = await page.locator(".sidebar nav>button span, .sidebar .account span, .workspace-nav .nav-label, .workspace-folder-label span:last-child, .workspace-link span:last-child").evaluateAll((items) => items.map((item) => ({ text: item.textContent.trim(), display: getComputedStyle(item).display })));
      assert.ok(collapsedLabels.every((item) => item.display === "none"), `all sidebar text, including workspace names, must collapse behind the icon rail: ${JSON.stringify(collapsedLabels)}`);
      await page.getByRole("button", { name: "Expand sidebar" }).click();
      assert.equal(await page.evaluate(() => document.body.classList.contains("collapsed")), false);
      if (await page.locator("#home-app-list").isHidden()) await page.locator("#home-apps-toggle").click();
      await page.waitForFunction(() => document.querySelector("#home-app-list")?.hidden === false);
      assert.equal(await page.locator("#home-app-list button").count(), launchers.length);
      assert.equal(await page.locator("#home-app-list button").filter({ hasText: "HaNix Portal" }).count(), 0, "Home navigation must not list the Portal itself");
      const denied = await page.evaluate(async () => {
        const response = await fetch("/api/apps/2147483647/frame", { redirect: "manual" });
        return response.status;
      });
      assert.equal(denied, 403);
      const embeddedIndex = launchers.findIndex((item) => item.mode === "embedded");
      assert.notEqual(embeddedIndex, -1, "a registered embedded app is required for the navigation check");
      diagnostics.applicationEmbedAudit = [];
      for (const item of launchers.filter((candidate) => candidate.mode === "embedded")) {
        await page.locator("#home-app-list button").filter({ hasText: item.name }).click();
        const appFrame = page.locator(`#apps iframe[data-app-id="${item.id}"]`);
        await appFrame.waitFor({ state: "visible", timeout: 20_000 });
        const frameHandle = await appFrame.elementHandle();
        const contentFrame = await frameHandle?.contentFrame();
        assert.ok(contentFrame, `${item.registryId} must expose a live embedded frame`);
        await page.locator("#apps .frame-toolbar:not([hidden]) .frame-status").getByText("Loaded", { exact: true }).waitFor({ timeout: 20_000 });
        await contentFrame.locator("body *:visible").first().waitFor({ state: "visible", timeout: 20_000 });
        await page.waitForTimeout(3_000);
        let frameText = await contentFrame.locator("body").innerText().catch(() => "");
        if (frameText.includes("A network change was detected.")) {
          await page.locator("#apps .frame-toolbar:not([hidden]) .frame-reload").click();
          await page.waitForFunction((appId) => {
            const frame = document.querySelector(`#apps iframe[data-app-id="${appId}"]`);
            try {
              const text = frame?.contentDocument?.body?.innerText ?? "";
              return text.trim().length > 0 && !text.includes("A network change was detected.");
            } catch { return false; }
          }, item.id, { timeout: 20_000 });
          frameText = await contentFrame.locator("body").innerText().catch(() => "");
          diagnostics.networkChangeRetries ??= [];
          diagnostics.networkChangeRetries.push({ registryId: item.registryId, recovered: !frameText.includes("A network change was detected.") });
        }
        const frameDetails = await contentFrame.evaluate(() => {
          const bounds = document.body.getBoundingClientRect();
          return {
            url: `${location.origin}${location.pathname}`,
            title: document.title,
            visibleElement: "body",
            width: Math.round(bounds.width),
            height: Math.round(bounds.height),
            visibleText: (() => {
              const collect = (root) => {
                let text = root.body?.innerText || root.textContent || "";
                for (const element of root.querySelectorAll("*")) if (element.shadowRoot) text += ` ${collect(element.shadowRoot)}`;
                return text;
              };
              return collect(document).trim().slice(0, 500);
            })(),
          };
        });
        const layout = await page.evaluate(() => {
          const bounds = (selector) => {
            const rect = document.querySelector(selector)?.getBoundingClientRect();
            return rect ? { left: Math.round(rect.left), top: Math.round(rect.top), right: Math.round(rect.right), bottom: Math.round(rect.bottom), width: Math.round(rect.width), height: Math.round(rect.height) } : null;
          };
          return { sidebar: bounds(".sidebar"), workspace: bounds("main.workspace"), appArea: bounds("#apps"), viewportWidth: innerWidth };
        });
        await page.screenshot({ path: join(output, `app-${item.registryId}.png`) });
        diagnostics.applicationEmbedAudit.push({ registryId: item.registryId, mode: item.mode, frame: frameDetails, layout });
      }
      const unusableEmbeds = diagnostics.applicationEmbedAudit.filter(({ frame, layout }) => frame.width <= 50 || frame.height <= 20 || !frame.visibleText.length
        || !layout.sidebar || !layout.appArea || layout.sidebar.right !== layout.appArea.left || layout.appArea.right < layout.viewportWidth - 1);
      assert.deepEqual(unusableEmbeds.map((item) => ({ registryId: item.registryId, frame: item.frame, layout: item.layout })), [], "every authorized embedded app must render real content beside the persistent sidebar");
      const embedded = launchers[embeddedIndex];
      const embeddedButton = page.locator("#home-app-list button").filter({ hasText: embedded.name });
      await embeddedButton.click();
      await page.locator(`#apps iframe[data-app-id="${embedded.id}"]`).waitFor({ state: "visible", timeout: 20_000 });
      assert.equal(await page.locator("#apps .frame-open").count(), 0, "launching an app must stay inside the portal");
      const recentCacheUpdated = await page.evaluate(async (id) => {
        const identity = await (await fetch("/api/me")).json();
        const recent = JSON.parse(localStorage.getItem(`hanix-recent-apps:${identity.username}`) || "[]");
        return recent.some((item) => String(item.id) === String(id));
      }, embedded.id);
      assert.equal(recentCacheUpdated, true, "opening an authorized app must update the recent-app cache");
      const appCanvas = async () => page.evaluate(() => {
        const sidebar = document.querySelector(".sidebar").getBoundingClientRect();
        const canvas = document.querySelector("#apps").getBoundingClientRect();
        return { sidebarRight: Math.round(sidebar.right), canvasLeft: Math.round(canvas.left), canvasRight: Math.round(canvas.right), width: innerWidth, sidebarVisible: getComputedStyle(document.querySelector(".sidebar")).display !== "none" };
      });
      let appCanvasBounds = await appCanvas();
      assert.equal(appCanvasBounds.canvasLeft, appCanvasBounds.sidebarRight, "an opened app must start directly beside the persistent sidebar");
      assert.ok(appCanvasBounds.canvasRight >= appCanvasBounds.width - 1, "an opened app must fill the remaining desktop width");
      assert.equal(appCanvasBounds.sidebarVisible, true);
      await page.getByRole("button", { name: "Collapse sidebar" }).click();
      appCanvasBounds = await appCanvas();
      assert.equal(appCanvasBounds.canvasLeft, appCanvasBounds.sidebarRight, "the app canvas must follow the collapsed desktop sidebar");
      await page.setViewportSize({ width: 390, height: 844 });
      appCanvasBounds = await appCanvas();
      assert.equal(appCanvasBounds.canvasLeft, appCanvasBounds.sidebarRight, "the mobile app canvas must remain beside the visible sidebar");
      assert.equal(appCanvasBounds.canvasRight, 390, "the mobile app must fill the rest of the viewport");
      assert.equal(appCanvasBounds.sidebarVisible, true);
      await page.screenshot({ path: join(output, `app-canvas-mobile-${embedded.registryId}-390x844.png`) });
      await page.setViewportSize({ width: 1365, height: 900 });
      await page.getByRole("button", { name: "Expand sidebar" }).click();
      await page.locator('button[data-view="home"]').click();
      const external = launchers.find((item) => item.mode === "external");
      if (external) {
        let unexpectedPopup = false;
        page.once("popup", () => { unexpectedPopup = true; });
        await page.locator("#home-app-list button").filter({ hasText: external.name }).click();
        await page.locator("#apps .app-frame-message").waitFor({ state: "visible" });
        assert.equal(await page.locator(`#apps iframe[data-app-id="${external.id}"]`).count(), 0, "external-mode apps must not render a blank, policy-blocked iframe");
        assert.equal(await page.getByRole("link", { name: `Open ${external.name}` }).getAttribute("target"), "_blank", "opening an external app requires an explicit user click");
        assert.equal(unexpectedPopup, false, "opening the Portal fallback must not launch an unsolicited browser window");
        assert.equal(new URL(page.url()).hostname, new URL(baseUrl).hostname, "external-mode apps must not open a separate browser window");
        const visibleFallbackCount = () => page.locator("#apps .app-frame-message").evaluateAll((panels) => panels.filter((panel) => !panel.hidden && getComputedStyle(panel).display !== "none").length);
        assert.equal(await visibleFallbackCount(), 1, "only the selected external app fallback may be visible");
        const secondExternal = launchers.find((item) => item.mode === "external" && item.id !== external.id);
        if (secondExternal) {
          await page.locator("#home-app-list button").filter({ hasText: secondExternal.name }).click();
          assert.equal(await visibleFallbackCount(), 1, "switching external apps must hide the previously selected fallback");
          assert.equal(await page.locator("#apps .frame-toolbar:not([hidden])").count(), 1, "only the selected app toolbar may remain visible");
        }
        diagnostics.checks.push({ name: "external app fallback and explicit launch", passed: true });
      } else {
        diagnostics.checks.push({ name: "external app fallback and explicit launch", passed: null, skipped: "the live authorized catalog has no external-mode app" });
      }
      await page.locator('button[data-view="home"]').click();
    });

    await check("live status and responsive layout", async () => {
      await page.getByRole("button", { name: /Cluster status/ }).click();
      await page.getByRole("heading", { name: "Cluster status" }).waitFor();
      await page.waitForFunction(() => {
        const state = document.querySelector("#status-live-state")?.textContent || "";
        return !state.includes("Connecting to live telemetry");
      }, null, { timeout: 20_000 });
      await page.waitForFunction(() => document.querySelector("#infra-cards")?.textContent.includes("etcd quorum"), null, { timeout: 20_000 });
      const infrastructure = await page.locator("#infra-cards").innerText();
      assert.match(infrastructure, /agents\s+\d+ reporting/i, "fresh agent observations must be reflected in the infrastructure summary");
      if (name !== "staging" || authMethod !== "local") assert.doesNotMatch(infrastructure, /agents\s+0 reporting/i, "connected node agents must not be reported as absent");
      await page.locator(".page-heading").screenshot({ path: join(output, "status-heading.png") });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.locator(".page-heading").screenshot({ path: join(output, "status-mobile-heading.png") });
      const mobileAppLabel = await page.locator("#home-app-list button span:last-child").first().evaluate((element) => {
        const label = element.getBoundingClientRect();
        const sidebar = document.querySelector(".sidebar").getBoundingClientRect();
        return { display: getComputedStyle(element).display, right: label.right, sidebarRight: sidebar.right, width: label.width };
      });
      assert.ok(mobileAppLabel.display === "none" || mobileAppLabel.right <= mobileAppLabel.sidebarRight, `mobile app labels must stay within the sidebar (label right ${mobileAppLabel.right}; sidebar right ${mobileAppLabel.sidebarRight})`);
      const overflow = await page.evaluate(() => ({
        fits: document.documentElement.scrollWidth <= window.innerWidth,
        elements: [...document.querySelectorAll("body *")]
          .map((element) => ({ tag: element.tagName.toLowerCase(), id: element.id, className: String(element.className || "").slice(0, 80), right: Math.round(element.getBoundingClientRect().right) }))
          .filter((element) => element.right > window.innerWidth + 1)
          .slice(0, 8),
      }));
      assert.equal(overflow.fits, true, `mobile viewport overflow: ${JSON.stringify(overflow.elements)}`);
      assert.equal(await page.getByRole("heading", { name: "Cluster status" }).isVisible(), true);
      await page.setViewportSize({ width: 1365, height: 900 });
    });

    if (name === "staging" && authMethod === "local") {
      diagnostics.checks.push({ name: "admin state and safe validation failure", passed: null, skipped: "isolated local staging has no production fleet administration data" });
    } else await check("admin state and safe validation failure", async () => {
      const adminLink = page.getByRole("button", { name: /Administration/ });
      assert.equal(await adminLink.count(), 1, "Authentik administrator must receive the admin navigation");
      await adminLink.click();
      await page.getByRole("heading", { name: "Administration" }).waitFor();
      await page.locator("#users").waitFor();
      await page.waitForFunction(() => document.querySelectorAll(".admin-access-editor summary").length >= 2, null, { timeout: 20_000 });
      assert.ok(await page.locator(".admin-access-editor summary").count() >= 2, "administrator must be able to edit user roles, group membership, and application grants");
      await page.waitForFunction(() => !document.querySelector("#fleet-overview")?.textContent.includes("Loading current node"));
      await page.waitForFunction(() => !document.querySelector("#fleet-operations")?.textContent.includes("Loading controller operations"));
      const fleet = await page.evaluate(async () => {
        const [fleetResponse, appsResponse] = await Promise.all([fetch("/api/admin/fleet"), fetch("/api/apps")]);
        const value = fleetResponse.ok ? await fleetResponse.json() : {};
        const apps = appsResponse.ok ? await appsResponse.json() : [];
        return {
          fleetStatus: fleetResponse.status,
          state: value.state,
          nodes: value.nodes?.length ?? 0,
          hasQuorumObservation: typeof value.etcdHealth?.quorum === "boolean",
          registryApps: apps.filter((item) => item.registryManaged).length,
        };
      });
      assert.equal(fleet.fleetStatus, 200);
      assert.equal(typeof fleet.state, "string", "live fleet state must be present for placement safety checks");
      assert.equal(await page.locator(".fleet-operation-row").count(), fleet.registryApps, "each observable registry app must render a placement row");
      assert.ok(!diagnostics.consoleErrors.some((error) => /data is not defined/i.test(error.message)), "admin placement must render without a runtime error");
      const unauthenticated = await page.evaluate(async () => (await fetch("/api/admin/fleet", { credentials: "omit" })).status);
      assert.equal(unauthenticated, 403, "read-only requests must not access administrator fleet data");
      const invalidMove = await page.evaluate(async () => (await fetch("/api/admin/operations/move", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status);
      assert.equal(invalidMove, 400, "invalid move requests must fail before contacting the controller");
      const unknownOperation = await page.evaluate(async () => (await fetch("/api/admin/operations/00000000-0000-4000-8000-000000000000")).status);
      assert.equal(unknownOperation, name === "staging" ? 503 : 404, "unknown operations must report not-found when the controller is configured, or unavailable when isolated staging has no controller");
      const rejected = await page.evaluate(async () => {
        const response = await fetch("/api/admin/apps", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({}),
        });
        return response.status;
      });
      assert.equal(rejected, 400, "invalid admin input must fail without creating an application");
      await page.locator(".page-heading").screenshot({ path: join(output, "admin-heading.png") });
    });

    await check("session preference persists and restores", async () => {
      const wasLight = await page.evaluate(() => document.body.classList.contains("light"));
      const requestedRestoreTheme = process.env.PORTAL_BROWSER_RESTORE_THEME;
      const restoreLight = requestedRestoreTheme === "light" ? true : requestedRestoreTheme === "dark" ? false : wasLight;
      await page.locator('button[data-view="home"]').click();
      await page.locator("#home-recent-apps").waitFor({ state: "visible" });
      if (!wasLight) {
        await page.getByRole("button", { name: "Toggle theme" }).click();
        await page.waitForFunction(() => document.body.classList.contains("light"));
        await page.waitForFunction(async () => (await (await fetch("/api/preferences")).json()).theme === "light");
      }
      const brandPaths = await page.locator(".brand-mark, .brand-wordmark").evaluateAll((images) => images.map((image) => new URL(image.src).pathname));
      assert.deepEqual(brandPaths, ["/assets/brand/mark.svg", "/assets/brand/wordmark.svg"], "brand artwork must stay visible on the dark navigation rail in either theme");
      const contrast = await page.evaluate(() => ({
        navigation: getComputedStyle(document.querySelector(".sidebar nav>button")).color,
        search: getComputedStyle(document.querySelector(".sidebar-home-tools [data-home-notifications]")).color,
      }));
      assert.equal(contrast.navigation, "rgb(194, 194, 194)", "light theme navigation labels must remain readable on the dark rail");
      assert.equal(contrast.search, "rgb(242, 242, 242)", "light theme sidebar controls must remain readable on the dark rail");
      await page.getByRole("button", { name: "Toggle theme" }).click();
      await page.waitForFunction(() => !document.body.classList.contains("light"));
      await page.waitForFunction(async () => (await (await fetch("/api/preferences")).json()).theme === "dark");
      const stored = await page.evaluate(async () => (await fetch("/api/preferences")).json());
      assert.equal(stored.theme, "dark", "theme preference must be saved server-side before navigation");
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.waitForSelector('nav[aria-label="Primary navigation"]');
      await page.waitForFunction(() => document.body.dataset.preferencesLoaded === "true");
      assert.equal(await page.evaluate(() => document.body.classList.contains("light")), false);
      await page.getByRole("button", { name: "Toggle theme" }).click();
      await page.waitForFunction(() => document.body.classList.contains("light"));
      await page.waitForFunction(async (expected) => {
        const response = await fetch("/api/preferences");
        const preferences = await response.json();
        return preferences.theme === (expected ? "light" : "dark");
      }, true);
      if (await page.evaluate(() => document.body.classList.contains("light")) !== restoreLight) {
        await page.getByRole("button", { name: "Toggle theme" }).click();
        await page.waitForFunction((expected) => document.body.classList.contains("light") === expected, restoreLight);
      }
      await page.waitForFunction(async (expected) => (await (await fetch("/api/preferences")).json()).theme === (expected ? "light" : "dark"), restoreLight);
    });

    await check("status page excludes the removed history window and Workspaces stays clean", async () => {
      await page.getByRole("button", { name: /Cluster status/ }).click();
      await page.getByRole("heading", { name: "Cluster status" }).waitFor();
      assert.equal(await page.getByText("History window", { exact: false }).count(), 0, "the history window panel is removed");
      await page.getByRole("button", { name: "Workspaces" }).click();
      await page.getByRole("heading", { name: "Workspaces" }).waitFor();
      assert.equal(await page.getByText("History window", { exact: false }).count(), 0, "stale status history must not remain on Workspaces");
      await page.locator("#workspace-nav").waitFor({ state: "attached" });
    });

    await check("named workspace fills the canvas and opens the sidebar editor without mutation", async () => {
      await page.setViewportSize({ width: 1672, height: 941 });
      const links = page.locator("#workspace-nav .workspace-link");
      if (await links.count() === 0) {
        diagnostics.checks.push({ name: "named workspace visual correction", passed: null, skipped: "the authenticated account has no named workspace" });
        return;
      }
      await links.first().click();
      await page.locator("#workspace-elements").waitFor();
      await page.waitForTimeout(1_000);
      assert.equal(await page.locator(".workspace-heading").count(), 0, "a workspace must not render its name/action header above the app canvas");
      assert.equal(await page.getByRole("button", { name: "Edit workspace", exact: true }).isVisible(), true, "the pencil control must be available in the sidebar");
      const workspaceEditGeometry = await page.locator("#workspace-edit-sidebar").evaluate((button) => {
        const rect = button.getBoundingClientRect();
        return { visible: getComputedStyle(button).display !== "none", bottom: rect.bottom, radius: getComputedStyle(button).borderRadius, themeTop: document.querySelector("#theme").getBoundingClientRect().top, pencilVisible: getComputedStyle(button.querySelector("svg")).display !== "none" };
      });
      assert.equal(workspaceEditGeometry.visible, true, "workspace edit must be visible in the account rail");
      assert.ok(workspaceEditGeometry.bottom <= workspaceEditGeometry.themeTop, `the circular pencil must sit above Theme: ${JSON.stringify(workspaceEditGeometry)}`);
      assert.equal(workspaceEditGeometry.radius, "50%", "workspace edit must be circular");
      assert.equal(workspaceEditGeometry.pencilVisible, true, "workspace edit must display a pencil");
      const normalGeometry = await page.evaluate(() => {
        const sidebar = document.querySelector(".sidebar").getBoundingClientRect();
        const app = document.querySelector(".workspace-pane.app-pane iframe")?.getBoundingClientRect();
        return { sidebarRight: sidebar.right, app: app ? { left: app.left, top: app.top, right: app.right, bottom: app.bottom, width: app.width, height: app.height } : null };
      });
      diagnostics.workspaceNormalGeometry = normalGeometry;
      await page.screenshot({ path: join(output, "workspace-sidebar-canvas-1672x941.png") });
      for (const size of [{ width: 390, height: 844 }, { width: 844, height: 390 }, { width: 1280, height: 800 }]) {
        await page.setViewportSize(size);
        const geometry = await page.evaluate(() => {
          const sidebar = document.querySelector(".sidebar").getBoundingClientRect();
          const canvas = document.querySelector("#view.workspace-canvas-page").getBoundingClientRect();
          return { sidebarRight: sidebar.right, canvasLeft: canvas.left, canvasRight: canvas.right, canvasBottom: canvas.bottom, width: innerWidth, height: innerHeight };
        });
        diagnostics.workspaceViewportGeometry ??= [];
        diagnostics.workspaceViewportGeometry.push({ ...size, ...geometry });
        assert.ok(geometry.canvasLeft === geometry.sidebarRight && geometry.canvasRight >= size.width - 1 && geometry.canvasBottom >= size.height - 1, `workspace canvas must fill the changing viewport beside the sidebar at ${size.width}x${size.height}: ${JSON.stringify(geometry)}`);
        if (size.width === 390) await page.screenshot({ path: join(output, "workspace-sidebar-canvas-portrait-390x844.png") });
        if (size.width === 844) await page.screenshot({ path: join(output, "workspace-sidebar-canvas-landscape-844x390.png") });
      }
      await page.setViewportSize({ width: 1672, height: 941 });
      const normalPaneCount = await page.locator(".workspace-pane").count();
      if (normalPaneCount === 1 && await page.locator(".workspace-pane.app-pane").count() === 1) {
        const onlyApp = page.locator(".workspace-pane.app-pane");
        const onlyAppGeometry = await onlyApp.evaluate((pane) => {
          const rect = pane.getBoundingClientRect();
          const frame = pane.querySelector("iframe")?.getBoundingClientRect();
          const sidebar = document.querySelector(".sidebar").getBoundingClientRect();
          const style = getComputedStyle(pane);
          return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, frameLeft: frame?.left, frameTop: frame?.top, frameRight: frame?.right, frameBottom: frame?.bottom, sidebarRight: sidebar.right, viewportRight: document.documentElement.clientWidth, borderWidth: style.borderWidth, borderRadius: style.borderRadius };
        });
        diagnostics.workspaceSingleAppGeometry = onlyAppGeometry;
        assert.equal(onlyAppGeometry.left, onlyAppGeometry.sidebarRight, `a single-app workspace must start at the persistent sidebar: ${JSON.stringify(onlyAppGeometry)}`);
        assert.equal(onlyAppGeometry.borderWidth, "0px", `normal workspace app must not render a card border: ${JSON.stringify(onlyAppGeometry)}`);
        assert.equal(onlyAppGeometry.borderRadius, "0px", `normal workspace app must meet the canvas edges: ${JSON.stringify(onlyAppGeometry)}`);
        assert.equal(onlyAppGeometry.top, 0, `a single-app workspace must begin at the top of the page: ${JSON.stringify(onlyAppGeometry)}`);
        assert.ok(onlyAppGeometry.right >= onlyAppGeometry.viewportRight - 1 && onlyAppGeometry.bottom >= 940, `a single-app workspace must fill the usable canvas: ${JSON.stringify(onlyAppGeometry)}`);
        assert.equal(onlyAppGeometry.frameLeft, onlyAppGeometry.sidebarRight, `a single app frame must start beside the sidebar: ${JSON.stringify(onlyAppGeometry)}`);
        assert.ok(onlyAppGeometry.frameRight >= onlyAppGeometry.viewportRight - 1 && onlyAppGeometry.frameTop === 0 && onlyAppGeometry.frameBottom >= 940, `a single app frame must fill the workspace page: ${JSON.stringify(onlyAppGeometry)}`);
      }
      const fullScreenPane = page.locator(".workspace-pane.maximized:not(.editing)");
      if (!(await fullScreenPane.count())) await page.getByRole("button", { name: "Open full screen", exact: true }).click();
      await fullScreenPane.waitFor();
      const fullScreenGeometry = await fullScreenPane.evaluate((pane) => {
        const rect = pane.getBoundingClientRect();
        const frame = pane.querySelector("iframe")?.getBoundingClientRect();
        const sidebar = document.querySelector(".sidebar").getBoundingClientRect();
          const style = getComputedStyle(pane);
          return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, frameLeft: frame?.left, frameTop: frame?.top, frameRight: frame?.right, frameBottom: frame?.bottom, sidebarRight: sidebar.right, viewportRight: document.documentElement.clientWidth, position: style.position, border: style.border, borderRadius: style.borderRadius, boxShadow: style.boxShadow };
      });
      diagnostics.workspaceFullScreenGeometry = fullScreenGeometry;
      await page.screenshot({ path: join(output, "workspace-sidebar-app-fullscreen-1672x941.png") });
      assert.equal(fullScreenGeometry.left, fullScreenGeometry.sidebarRight, `fullscreen app must begin at the sidebar edge: ${JSON.stringify(fullScreenGeometry)}`);
      assert.equal(fullScreenGeometry.top, 0, `fullscreen app must reach the top edge: ${JSON.stringify(fullScreenGeometry)}`);
      assert.ok(fullScreenGeometry.right >= fullScreenGeometry.viewportRight - 1 && fullScreenGeometry.bottom >= 940, `fullscreen app must cover the whole usable canvas: ${JSON.stringify(fullScreenGeometry)}`);
      assert.equal(fullScreenGeometry.boxShadow, "none", `normal fullscreen app must not retain an outline around the workspace: ${JSON.stringify(fullScreenGeometry)}`);
      assert.equal(fullScreenGeometry.frameLeft, fullScreenGeometry.sidebarRight, `the iframe itself must fill the area after the sidebar: ${JSON.stringify(fullScreenGeometry)}`);
      assert.ok(fullScreenGeometry.frameRight >= fullScreenGeometry.viewportRight - 1 && fullScreenGeometry.frameTop === 0 && fullScreenGeometry.frameBottom >= 940, `the embedded app must reach all usable canvas edges: ${JSON.stringify(fullScreenGeometry)}`);
      await page.getByRole("button", { name: "Restore pane", exact: true }).click();
      await fullScreenPane.waitFor({ state: "detached" });
      await page.getByRole("button", { name: "Edit workspace", exact: true }).click();
      const editingApp = page.locator(".workspace-pane.maximized.editing");
      await editingApp.waitFor({ state: "visible" });
      const editingAppGeometry = await editingApp.evaluate((pane) => {
        const rect = pane.getBoundingClientRect();
        const frame = pane.querySelector("iframe")?.getBoundingClientRect();
        const sidebar = document.querySelector(".sidebar").getBoundingClientRect();
        return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, frameLeft: frame?.left, frameTop: frame?.top, frameRight: frame?.right, frameBottom: frame?.bottom, sidebarRight: sidebar.right, viewportRight: document.documentElement.clientWidth };
      });
      diagnostics.workspaceEditingAppGeometry = editingAppGeometry;
      assert.equal(editingAppGeometry.left, editingAppGeometry.sidebarRight, `the selected app must stay full canvas behind the editor toolbox: ${JSON.stringify(editingAppGeometry)}`);
      assert.equal(editingAppGeometry.top, 0, `the selected app must reach the top edge during editing: ${JSON.stringify(editingAppGeometry)}`);
      assert.ok(editingAppGeometry.right >= editingAppGeometry.viewportRight - 1 && editingAppGeometry.bottom >= 940, `the selected app must fill the page behind the toolbox: ${JSON.stringify(editingAppGeometry)}`);
      assert.equal(editingAppGeometry.frameLeft, editingAppGeometry.sidebarRight, `the app frame must start beside the persistent sidebar: ${JSON.stringify(editingAppGeometry)}`);
      assert.ok(editingAppGeometry.frameRight >= editingAppGeometry.viewportRight - 1 && editingAppGeometry.frameTop === 0 && editingAppGeometry.frameBottom >= 940, `the app frame must fill every usable canvas edge while editing: ${JSON.stringify(editingAppGeometry)}`);
      const toolbox = page.locator("#workspace-inspector");
      await toolbox.waitFor({ state: "visible" });
      const editGeometry = await page.evaluate(() => {
        const canvas = document.querySelector(".workspace-main").getBoundingClientRect();
        const popup = document.querySelector("#workspace-inspector").getBoundingClientRect();
        const sidebar = document.querySelector(".sidebar").getBoundingClientRect();
        return { canvasLeft: canvas.left, canvasRight: canvas.right, sidebarRight: sidebar.right, viewportRight: document.documentElement.clientWidth, popupLeft: popup.left, popupWidth: popup.width, popupPosition: getComputedStyle(document.querySelector("#workspace-inspector")).position };
      });
      diagnostics.workspaceEditorGeometry = editGeometry;
      assert.equal(editGeometry.popupPosition, "fixed", `the toolbox must overlay the canvas instead of splitting it: ${JSON.stringify(editGeometry)}`);
      assert.equal(editGeometry.canvasLeft, editGeometry.sidebarRight, `the canvas must begin at the persistent sidebar edge: ${JSON.stringify(editGeometry)}`);
      assert.ok(editGeometry.canvasRight >= editGeometry.viewportRight - 1 && editGeometry.popupWidth >= 300, `the toolbox must not reduce the full usable canvas: ${JSON.stringify(editGeometry)}`);
      assert.equal(await page.locator('#workspace-inspector [data-workspace-pane-action="half"], #workspace-inspector [data-workspace-pane-action="full"]').count(), 0, "permanent size buttons are replaced by snap layout choices");
      assert.equal(await page.getByRole("button", { name: "Move earlier" }).count(), 1, "selected element ordering stays available from the floating toolbox for keyboard users");
      assert.equal(await page.getByRole("button", { name: "Arrange layout" }).isVisible(), true, "snap choices have a keyboard-accessible editor control");
      await page.getByRole("tab", { name: "Workspace" }).click();
      assert.equal(await page.locator("#workspace-color").count(), 1, "workspace settings expose a color picker for its folder");
      assert.equal(await page.locator("#workspace-color").getAttribute("type"), "color");
      await page.screenshot({ path: join(output, "workspace-sidebar-toolbox-1672x941.png") });
      await page.getByRole("button", { name: "Cancel edits" }).click();
      await page.locator("#workspace-inspector").waitFor({ state: "hidden" });
      await editingApp.waitFor({ state: "detached" });
      await page.locator(".workspace-pane.maximized:not(.editing)").waitFor({ state: "visible" });
      await page.getByRole("button", { name: "Collapse sidebar" }).click();
      assert.equal(await page.getByRole("button", { name: "Expand sidebar" }).isVisible(), true, "the collapsed rail must keep a visible arrow to restore it");
      assert.equal(await page.locator("#workspace-nav .workspace-link").first().locator("span:last-child").evaluate((item) => getComputedStyle(item).display), "none", "collapsed workspace names must hide while the icon remains");
      await page.getByRole("button", { name: "Expand sidebar" }).click();
      await page.setViewportSize({ width: 390, height: 844 });
      await page.getByRole("button", { name: "Expand sidebar" }).waitFor({ state: "visible" });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, "automatic mobile collapse must not widen the workspace canvas");
      await page.getByRole("button", { name: "Expand sidebar" }).click();
      assert.equal(await page.getByRole("button", { name: "Collapse sidebar" }).isVisible(), true, "mobile navigation can expand from its arrow");
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, "expanded mobile navigation must overlay without widening the workspace canvas");
      await page.getByRole("button", { name: "Collapse sidebar" }).click();
      assert.equal(await page.getByRole("button", { name: "Expand sidebar" }).isVisible(), true, "mobile collapsed rail must retain its expand arrow");
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, "collapsed mobile navigation must leave the workspace canvas within the viewport");
      await page.getByRole("button", { name: "Expand sidebar" }).click();
      await page.setViewportSize({ width: 1365, height: 900 });
    });

    const workspaceMutationsEnabled = (name === "staging" && stagingMutationsEnabled)
      || (name === "deployed" && productionMutationsEnabled);
    if (workspaceMutationsEnabled) {
      await check("Home and workspace application editing persist and clean up", async () => {
        temporaryWorkspace = `browser-check-${Date.now()}`;
        const directory = await page.evaluate(async () => {
          const response = await fetch("/api/apps");
          return response.ok ? response.json() : [];
        });
        const appItem = directory.find((item) => item.launchable !== false && item.mode === "embedded" && (item.registryManaged || (name === "staging" && authMethod === "local")));
        assert.ok(appItem, "the staging fixture must include an actual authorized portal app");
        await page.getByRole("button", { name: "Workspaces" }).click();
        await page.getByRole("button", { name: /^Open workspace / }).first().click();
        await page.getByRole("button", { name: "Edit workspace" }).click();
        await page.getByRole("tab", { name: "Workspace" }).click();
        await page.getByRole("button", { name: "New workspace" }).click();
        const createWorkspaceDialog = page.getByRole("dialog", { name: "New workspace" });
        await createWorkspaceDialog.getByLabel("Workspace name").fill(temporaryWorkspace);
        await createWorkspaceDialog.getByRole("button", { name: "Continue to apps" }).click();
        const appPicker = page.getByRole("dialog", { name: "Add an application" });
        await appPicker.waitFor({ state: "visible" });
        await page.screenshot({ path: join(output, "workspace-app-picker-1365x900.png") });
        const pickerCount = await appPicker.locator(".workspace-picker-item").count();
        const pickerDebug = await appPicker.evaluate((dialog) => ({ open: dialog.open, kind: dialog.dataset.kind, children: dialog.querySelector(".workspace-picker-list")?.children.length ?? -1, text: dialog.querySelector(".workspace-picker-list")?.textContent ?? "" }));
        const selectableApps = directory.filter((item) => item.launchable !== false && item.registryId !== "hanix-portal" && Number.isSafeInteger(Number(item.id)));
        assert.equal(pickerCount, selectableApps.length, `app picker must list launchable authorized apps except the Portal itself (${pickerCount} displayed; ${directory.length} API records; ${JSON.stringify(pickerDebug)})`);
        assert.equal(await appPicker.getByRole("button", { name: /HaNix Portal/ }).count(), 0, "workspace app selection must not offer the Portal itself");
        await appPicker.locator(".workspace-picker-item").filter({ has: page.getByText(appItem.name, { exact: true }) }).click();
        await appPicker.getByRole("button", { name: "Add to workspace" }).click();
        const snapTargets = page.locator("#workspace-snap-chooser [data-snap]");
        assert.equal(await snapTargets.count(), 10, "snap chooser must offer full, halves, thirds and quadrants");
        const snapPreviewAudit = await page.locator(".workspace-pane .workspace-edit-drag-handle").first().evaluate((header) => {
          const transfer = new DataTransfer();
          header.dispatchEvent(new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer: transfer }));
          const target = document.querySelector('#workspace-snap-chooser [data-snap="right-third"]');
          target.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: transfer }));
          return { chooserVisible: !document.querySelector("#workspace-snap-chooser").hidden, previewVisible: !document.querySelector("#workspace-snap-preview").hidden, gridColumn: document.querySelector("#workspace-snap-preview").style.gridColumn };
        });
        assert.equal(snapPreviewAudit.chooserVisible, true, "dragging an element exposes the top-edge snap chooser");
        assert.equal(snapPreviewAudit.previewVisible, true, "hovering a snap target previews its placement");
        await page.keyboard.press("Escape");
        assert.equal(await page.locator("#workspace-snap-preview").isVisible(), false, "Escape cancels the uncommitted snap preview");
        await page.locator(".workspace-pane .workspace-edit-drag-handle").first().evaluate((handle) => {
          const transfer = new DataTransfer();
          handle.dispatchEvent(new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer: transfer }));
          document.querySelector('#workspace-snap-chooser [data-snap="left-third"]').dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: transfer }));
        });
        await page.waitForFunction(() => [...document.querySelectorAll(".workspace-pane")].some((pane) => /span 4/.test(pane.style.gridColumn)));
        const resizeHandle = page.getByRole("button", { name: `Resize ${appItem.name}` });
        const originalColumn = await page.locator(`.workspace-pane iframe[data-app-id="${appItem.id}"]`).evaluate((frame) => frame.closest(".workspace-pane").style.gridColumn);
        const handleBounds = await resizeHandle.boundingBox();
        await page.mouse.move(handleBounds.x + handleBounds.width / 2, handleBounds.y + handleBounds.height / 2);
        await page.mouse.down();
        await page.mouse.move(handleBounds.x + handleBounds.width / 2 + 180, handleBounds.y + handleBounds.height / 2 + 140, { steps: 4 });
        await page.mouse.up();
        const resizedColumn = await page.locator(`.workspace-pane iframe[data-app-id="${appItem.id}"]`).evaluate((frame) => frame.closest(".workspace-pane").style.gridColumn);
        diagnostics.resizeAudit = { handleBounds, originalColumn, resizedColumn };
        assert.match(resizedColumn, /span (?:[1-9]|1[0-2])$/, `dragging the resize grip must leave a valid app pane width (observed ${resizedColumn || "no inline width"})`);
        assert.notEqual(resizedColumn, originalColumn, `dragging the resize grip must change the app pane width (original ${originalColumn}; observed ${resizedColumn})`);
        await page.getByRole("button", { name: "Arrange layout" }).click();
        await page.getByRole("dialog", { name: "Arrange selected element" }).getByRole("button", { name: "Full canvas" }).click();
        await page.waitForFunction(() => [...document.querySelectorAll(".workspace-pane")].some((pane) => /span 12/.test(pane.style.gridColumn)));
        await page.getByRole("tab", { name: "Workspace" }).click();
        await page.locator("#workspace-color").fill("#467acb");
        const workspaceSaveResponse = page.waitForResponse((response) => response.url().includes("/api/workspaces/") && response.request().method() === "PATCH");
        await page.getByRole("button", { name: "Save layout" }).click();
        const workspaceSave = await workspaceSaveResponse;
        diagnostics.workspaceSave = { status: workspaceSave.status(), body: await workspaceSave.json().catch(() => ({})) };
        assert.equal(workspaceSave.ok(), true, `workspace layout save must succeed: ${JSON.stringify(diagnostics.workspaceSave)}`);
        await page.locator(`.workspace-pane iframe[data-app-id="${appItem.id}"]`).waitFor();
        await page.reload({ waitUntil: "domcontentloaded" });
        await page.waitForSelector('nav[aria-label="Primary navigation"]');
        await page.getByRole("button", { name: `Open workspace ${temporaryWorkspace}` }).click();
        await page.locator("#workspace-editor").waitFor();
        await page.locator(".workspace-pane").first().waitFor({ state: "attached" });
        await page.locator(".workspace-pane.app-pane iframe[data-app-id]").waitFor({ state: "attached" });
      const initiallyMaximized = await page.locator(".workspace-pane.app-pane.maximized:not(.editing)").count();
      diagnostics.workspaceInitiallyMaximized = initiallyMaximized;
      diagnostics.workspacePanes = await page.locator(".workspace-pane").evaluateAll((items) => items.map((pane) => ({ className: pane.className, text: pane.textContent, html: pane.outerHTML.slice(0, 800) })));
      diagnostics.workspaceHeader = await page.locator(".workspace-pane > header").evaluateAll((items) => items.map((item) => ({ rect: (() => { const r = item.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; })(), display: getComputedStyle(item).display, visibility: getComputedStyle(item).visibility, position: getComputedStyle(item).position, parent: (() => { const r = item.parentElement.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; })() })));
      diagnostics.workspaceStoredLayout = await page.evaluate(async (name) => (await (await fetch("/api/workspaces")).json()).workspaces.find((item) => item.name === name), temporaryWorkspace);
      assert.equal(initiallyMaximized, 1, `a single-app workspace must open with the app filling the canvas: ${JSON.stringify({ panes: diagnostics.workspacePanes, workspace: diagnostics.workspaceStoredLayout })}`);
        const persistedElement = page.locator(".workspace-pane").filter({ hasText: appItem.name });
        await persistedElement.waitFor();
        assert.equal(await page.locator("#workspace-inspector").count(), 1);
        assert.equal(await page.locator("#workspace-inspector").isVisible(), false, "normal workspace view must give the complete canvas back its space");
        assert.equal(await persistedElement.locator("iframe[data-app-id]").count(), 1, "authorized app embed must persist across refresh");
        const workspaceAppFrame = persistedElement.locator(`iframe[data-app-id="${appItem.id}"]`).contentFrame();
        const renderedAppContent = workspaceAppFrame.locator("body > *:visible").first();
        await renderedAppContent.waitFor({ state: "visible", timeout: 20_000 });
        await page.waitForTimeout(3_000);
        const workspaceEmbedAudit = await workspaceAppFrame.locator("body").evaluate(() => {
          const collect = (root) => {
            let text = root.body?.innerText || root.textContent || "";
            for (const element of root.querySelectorAll("*")) if (element.shadowRoot) text += ` ${collect(element.shadowRoot)}`;
            return text;
          };
          return {
            titlePresent: document.title.trim().length > 0,
            bodyChildren: document.body?.children.length ?? 0,
            visibleBodyChildren: [...(document.body?.children ?? [])].filter((element) => {
              const box = element.getBoundingClientRect();
              return box.width > 0 && box.height > 0 && getComputedStyle(element).visibility !== "hidden";
            }).length,
            textLength: collect(document).trim().length,
          };
        });
        diagnostics.workspaceEmbedAudit = workspaceEmbedAudit;
        assert.ok(workspaceEmbedAudit.bodyChildren > 0 && workspaceEmbedAudit.visibleBodyChildren > 0 && workspaceEmbedAudit.textLength > 0, "workspace pane must render visible, non-empty real app content");
        await page.screenshot({ path: join(output, "workspace-normal-1365x900.png") });
        await page.getByRole("button", { name: /edit workspace/i }).click();
        await page.screenshot({ path: join(output, "workspace-edit-1365x900.png") });
        const editLayout = await page.evaluate(() => {
          const viewportContentRight = document.documentElement.clientWidth;
          const main = document.querySelector(".workspace-main").getBoundingClientRect();
          const inspector = document.querySelector("#workspace-inspector").getBoundingClientRect();
          const sidebar = document.querySelector(".sidebar").getBoundingClientRect();
          return { inspectorVisible: !document.querySelector("#workspace-inspector").hidden, inspectorPosition: getComputedStyle(document.querySelector("#workspace-inspector")).position, mainLeft: main.left, mainRight: main.right, viewportContentRight, sidebarRight: sidebar.right, inspectorLeft: inspector.left, inspectorWidth: inspector.width };
        });
        assert.equal(editLayout.inspectorVisible, true, "editing must show the dedicated workspace inspector");
        assert.equal(editLayout.inspectorPosition, "fixed", `the editor toolbox must float above the canvas: ${JSON.stringify(editLayout)}`);
        assert.ok(editLayout.mainLeft === editLayout.sidebarRight && editLayout.mainRight >= editLayout.viewportContentRight - 1 && editLayout.inspectorWidth >= 280, `the editor toolbox must not shrink the canvas beside the sidebar: ${JSON.stringify(editLayout)}`);
        await page.getByRole("tab", { name: "Workspace" }).click();
        assert.equal(await page.getByRole("button", { name: "Rename workspace" }).isVisible(), true, "workspace settings must be available from the Workspace tab");
        await page.getByRole("tab", { name: "Elements" }).click();
        await page.locator("#workspace-inspector-search").fill("Applications");
        assert.equal(await page.getByRole("button", { name: "Add widget" }).isVisible(), false, "inspector search must filter element categories");
        await page.locator("#workspace-inspector-search").fill("");
        await page.getByRole("button", { name: "Widgets" }).click();
        const widgets = page.getByRole("dialog", { name: "Add a widget" });
        await page.screenshot({ path: join(output, "workspace-widget-picker-1365x900.png") });
        await widgets.getByRole("button", { name: /clock/i }).click();
        await widgets.getByRole("button", { name: "Add to workspace" }).click();
        assert.equal(await page.locator(".workspace-pane").count(), 2, "widget picker must add a real widget to the draft canvas");
        const clockPane = page.locator(".workspace-pane").filter({ hasText: "Clock" });
        await page.locator("#workspace-selected-element").selectOption({ label: "Clock" });
        await page.getByRole("button", { name: "Arrange layout" }).click();
        await page.getByRole("dialog", { name: "Arrange selected element" }).getByRole("button", { name: "Left half" }).click();
        assert.match(await clockPane.evaluate((pane) => pane.style.gridColumn), /span 6/, "widgets must support half-screen sizing in the draft");
        await page.getByRole("button", { name: "Configure widget" }).click();
        const configureWidget = page.getByRole("dialog", { name: "Configure widget" });
        await configureWidget.getByRole("button", { name: /calendar/i }).click();
        await configureWidget.getByRole("button", { name: "Save changes" }).click();
        assert.equal(await page.locator(".workspace-pane").filter({ hasText: /calendar/i }).count(), 1, "workspace element configuration must update the shared canvas draft");
        await page.locator("#workspace-selected-element").selectOption({ label: "Calendar" });
        const removeElement = page.locator('#workspace-inspector [data-workspace-pane-action="remove"]');
        await removeElement.click();
        await page.waitForFunction(() => document.querySelectorAll(".workspace-pane").length === 1, null, { timeout: 5_000 }).catch(() => null);
        diagnostics.workspaceRemoval = await page.evaluate(() => ({
          paneCount: document.querySelectorAll(".workspace-pane").length,
          panes: [...document.querySelectorAll(".workspace-pane")].map((pane) => ({ text: pane.innerText.slice(0, 120), selected: pane.classList.contains("is-selected"), id: pane.dataset.workspaceIndex })),
          selectedValue: document.querySelector("#workspace-selected-element")?.value ?? null,
          selectedOptions: [...(document.querySelector("#workspace-selected-element")?.options ?? [])].map((option) => ({ text: option.textContent, value: option.value })),
          openDialogs: [...document.querySelectorAll("dialog[open]")].map((dialog) => dialog.textContent.trim().slice(0, 100)),
        }));
        assert.equal(await page.locator(".workspace-pane").count(), 1, "the shared canvas editor must remove elements from the draft");
        await page.locator("#add-widget-pane").click();
        await page.getByRole("dialog", { name: "Add a widget" }).getByRole("button", { name: /clock/i }).click();
        await page.getByRole("button", { name: "Add to workspace" }).click();
        assert.equal(await page.locator(".workspace-pane").count(), 2, "the configured and removed widget can be replaced from the same editor");
        const externalApp = directory.find((item) => item.registryId !== "hanix-portal" && item.launchable !== false && item.mode !== "embedded" && Number.isSafeInteger(Number(item.id)));
        if (externalApp) {
          await page.getByRole("button", { name: "Applications" }).click();
          const externalPicker = page.getByRole("dialog", { name: "Add an application" });
          await externalPicker.locator(".workspace-picker-item").filter({ has: page.getByText(externalApp.name, { exact: true }) }).click();
          await externalPicker.getByRole("button", { name: "Add to workspace" }).click();
          const externalPane = page.locator(".workspace-pane").filter({ has: page.getByText(`${externalApp.name} opens separately`, { exact: true }) });
          await externalPane.waitFor();
          assert.equal(await externalPane.locator("iframe").count(), 0, "workspace canvas must show a clear frame-policy state instead of a blocked iframe");
        } else {
          diagnostics.checks.push({ name: "workspace honors external-app frame restrictions", passed: null, skipped: "the authorized catalog contains no external-mode app" });
        }
        await page.getByRole("button", { name: /cancel edits/i }).click();
        await page.reload({ waitUntil: "domcontentloaded" });
        await page.waitForSelector('nav[aria-label="Primary navigation"]');
        await page.locator("#workspace-editor").waitFor();
        assert.equal(await page.locator(".workspace-heading").count(), 0, "refresh must restore the last active workspace without workspace directory chrome");
        assert.equal(await page.getByRole("heading", { name: "Workspaces", exact: true }).count(), 0, "an opened workspace must use the full canvas instead of retaining directory chrome");
        assert.equal(await page.getByRole("button", { name: "Workspaces", exact: true }).isVisible(), true, "the persistent sidebar must provide a route back to workspace management");
        await page.getByRole("button", { name: "Workspaces", exact: true }).click();
        await page.getByRole("heading", { name: "Workspaces", exact: true }).waitFor();
        await page.getByRole("button", { name: `Open workspace ${temporaryWorkspace}` }).click();
        await page.waitForFunction(async (name) => {
          const response = await fetch("/api/workspaces");
          const state = response.ok ? await response.json() : { workspaces: [] };
          return state.workspaces.find((workspace) => workspace.name === name)?.layout.length === 1;
        }, temporaryWorkspace);
        await page.locator(".workspace-pane").first().waitFor();
        assert.equal(await page.locator(".workspace-pane").count(), 1, "Cancel must discard the draft widget without mutating persisted layout");
        await page.getByRole("button", { name: /edit workspace/i }).click();
        await page.locator("#workspace-selected-element").selectOption({ index: 0 });
        await page.getByRole("button", { name: "Arrange layout" }).click();
        await page.getByRole("dialog", { name: "Arrange selected element" }).getByRole("button", { name: "Left half" }).click();
        assert.match(await page.locator(".workspace-pane").first().evaluate((pane) => pane.style.gridColumn), /span 6/, "app half-screen sizing must update the canvas geometry");
        assert.equal(await page.locator(".workspace-pane").first().evaluate((pane) => pane.classList.contains("maximized")), false, "the explicit half-screen preset must leave the app beside the sidebar");
        await page.getByRole("button", { name: "Save layout" }).click();
        await page.reload({ waitUntil: "domcontentloaded" });
        await page.waitForSelector('nav[aria-label="Primary navigation"]');
        await page.locator("#workspace-editor").waitFor();
        assert.equal(await page.locator(".workspace-heading").count(), 0, "refresh must restore the last active workspace instead of returning to the directory");
        assert.equal(await page.locator(".workspace-heading").count(), 0, "an opened workspace must not render the workspace title or action bar");
        assert.match(await page.locator(".workspace-pane").first().evaluate((pane) => pane.style.gridColumn), /span 6/, "half-screen app geometry must persist across reload");
        assert.equal(await page.evaluate(async (name) => {
          const response = await fetch("/api/workspaces");
          const state = await response.json();
          return state.workspaces.find((workspace) => workspace.name === name).layout[0].displayMode;
        }, temporaryWorkspace), "half", "the half-screen preset must persist across reload");
        const halfWidth = await page.locator(".workspace-pane.app-pane").evaluate((pane) => pane.getBoundingClientRect().width);
        await page.getByRole("button", { name: "Open full screen" }).click();
        const fullPane = page.locator(".workspace-pane.app-pane.maximized:not(.editing)");
        await fullPane.waitFor({ state: "visible" });
        const fullGeometry = await fullPane.evaluate((pane) => {
          const rect = pane.getBoundingClientRect();
          const sidebar = document.querySelector(".sidebar").getBoundingClientRect();
          return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height, sidebarRight: sidebar.right, viewportWidth: innerWidth, viewportHeight: innerHeight };
        });
        diagnostics.halfToFullCanvas = { halfWidth, ...fullGeometry };
        assert.ok(fullGeometry.width > halfWidth * 1.8, `Open full screen must visibly expand a half-width app: ${JSON.stringify(diagnostics.halfToFullCanvas)}`);
        assert.equal(fullGeometry.left, fullGeometry.sidebarRight, `full-screen app must start at the sidebar edge: ${JSON.stringify(fullGeometry)}`);
        assert.ok(fullGeometry.right >= fullGeometry.viewportWidth - 1 && fullGeometry.bottom >= fullGeometry.viewportHeight - 1, `full-screen app must fill the canvas: ${JSON.stringify(fullGeometry)}`);
        await page.getByRole("button", { name: "Restore pane" }).click();
        await page.locator(".workspace-pane.app-pane:not(.maximized)").waitFor({ state: "visible" });
        assert.ok(Math.abs(await page.locator(".workspace-pane.app-pane").evaluate((pane) => pane.getBoundingClientRect().width) - halfWidth) < 2, "restoring the pane must return to its saved half-screen size");
        assert.equal(await page.evaluate(async (name) => {
          const response = await fetch("/api/workspaces");
          const state = await response.json();
          return state.workspaces.find((workspace) => workspace.name === name).color;
        }, temporaryWorkspace), "#467acb", "workspace folder color must persist across reload");
        await page.getByRole("button", { name: "Edit workspace", exact: true }).click();
        await page.locator("#workspace-inspector").waitFor({ state: "visible" });
        await page.locator("#workspace-selected-element").selectOption({ index: 0 });
        const selectedElementId = await page.locator("#workspace-selected-element").inputValue();
        await page.getByRole("button", { name: "Toggle title" }).click();
        assert.equal(await page.locator(".workspace-pane.app-pane > header > strong").count(), 0, "the unsaved workspace draft must be visibly updated before a sidebar toggle");
        const activeFrame = await page.locator(".workspace-pane.app-pane iframe[data-app-id]").elementHandle();
        await page.getByRole("button", { name: "Collapse sidebar" }).click();
        await page.getByRole("button", { name: "Expand sidebar" }).waitFor({ state: "visible" });
        assert.equal(await page.locator("#workspace-inspector").isVisible(), true, "sidebar collapse must leave the editor draft open");
        assert.equal(await page.locator("#workspace-selected-element").inputValue(), selectedElementId, "sidebar collapse must preserve the selected element");
        assert.equal(await activeFrame.evaluate((frame) => frame.isConnected), true, "sidebar collapse must keep the embedded frame mounted");
        await page.getByRole("button", { name: "Expand sidebar" }).click();
        assert.equal(await page.locator("#workspace-inspector").isVisible(), true, "sidebar expansion must leave the editor draft open");
        await page.setViewportSize({ width: 390, height: 844 });
        await page.getByRole("button", { name: "Expand sidebar" }).waitFor({ state: "visible" });
        assert.equal(await page.locator("#workspace-inspector").isVisible(), true, "automatic mobile sidebar collapse must preserve the editor draft");
        assert.equal(await page.locator("#workspace-selected-element").inputValue(), selectedElementId, "mobile sidebar collapse must preserve the selected element");
        await page.getByRole("button", { name: "Expand sidebar" }).click();
        await page.setViewportSize({ width: 1365, height: 900 });
        await page.reload({ waitUntil: "domcontentloaded" });
        await page.waitForSelector('nav[aria-label="Primary navigation"]');
        await page.locator("#workspace-inspector").waitFor({ state: "visible" });
        assert.equal(await page.locator("#workspace-selected-element").inputValue(), selectedElementId, "refresh must restore the selected element from the active edit draft");
        assert.equal(await page.locator(".workspace-pane.app-pane > header > strong").count(), 0, "refresh must restore unsaved layout edits in the same workspace");
        await page.getByRole("button", { name: "Cancel edits" }).click();
        assert.equal(await page.locator(".workspace-pane.app-pane > header > strong").isVisible(), true, "cancel after refresh must return to the saved workspace layout");
        const desktopLayoutBeforeMobile = await page.evaluate(async (name) => {
          const response = await fetch("/api/workspaces");
          const state = await response.json();
          return state.workspaces.find((workspace) => workspace.name === name).layout;
        }, temporaryWorkspace);
        await page.setViewportSize({ width: 390, height: 844 });
        if (!await page.evaluate(() => document.body.classList.contains("collapsed"))) await page.getByRole("button", { name: "Collapse sidebar" }).click();
        assert.equal(await page.locator(".sidebar").evaluate((sidebar) => Math.round(sidebar.getBoundingClientRect().width)), 56, "the mobile canvas follows the actual collapsed rail width");
        await page.getByRole("button", { name: /edit workspace/i }).click();
        await page.locator("#add-widget-pane").click();
        await page.locator(".workspace-picker-item").filter({ hasText: "Clock" }).click();
        await page.getByRole("button", { name: "Add to workspace" }).click();
        await page.locator("#workspace-selected-element").selectOption({ index: 0 });
        await page.getByRole("button", { name: "Arrange layout" }).click();
        await page.getByRole("dialog", { name: "Arrange selected element" }).getByRole("button", { name: "Top half" }).click();
        await page.locator("#workspace-selected-element").selectOption({ index: 1 });
        await page.getByRole("button", { name: "Arrange layout" }).click();
        await page.getByRole("dialog", { name: "Arrange selected element" }).getByRole("button", { name: "Bottom half" }).click();
        const keyboardMoveEarlier = page.getByRole("button", { name: "Move earlier" });
        await keyboardMoveEarlier.focus();
        await page.keyboard.press("Enter");
        await page.waitForFunction(() => document.querySelector(".workspace-pane header strong")?.textContent === "clock");
        await page.getByRole("button", { name: "Hide workspace tools" }).click();
        assert.equal(await page.locator("#workspace-inspector").isVisible(), false, "the sidebar pencil hides the toolbox without discarding the draft");
        const mobilePaneCenters = await page.locator(".workspace-pane").evaluateAll((panes) => panes.slice(0, 2).map((pane) => {
          const rect = pane.getBoundingClientRect();
          return { x: rect.left + rect.width / 2, y: rect.top + Math.min(24, rect.height / 2) };
        }));
        await page.screenshot({ path: join(output, "workspace-mobile-before-touch.png") });
        diagnostics.mobileTouchTargets = await page.evaluate((centers) => centers.map((point) => {
          const hit = document.elementFromPoint(point.x, point.y);
          const pane = hit?.closest(".workspace-pane");
          return { ...point, hitTag: hit?.tagName ?? null, workspaceIndex: pane?.dataset.workspaceIndex ?? null, paneText: pane?.querySelector("header strong")?.textContent ?? null, scrollY: window.scrollY };
        }), mobilePaneCenters);
        diagnostics.mobileTouchAudit = await page.locator(".workspace-pane").first().evaluate((pane, target) => {
          const header = pane.querySelector(":scope > header");
          const events = [];
          for (const type of ["pointerdown", "pointermove", "pointerup"]) header.addEventListener(type, (event) => events.push({ type, pointerType: event.pointerType, button: event.button, x: event.clientX, y: event.clientY }), { capture: true });
          const init = { bubbles: true, pointerId: 41, pointerType: "touch", button: 0, buttons: 1 };
          header.dispatchEvent(new PointerEvent("pointerdown", { ...init, clientX: target.startX, clientY: target.startY }));
          header.dispatchEvent(new PointerEvent("pointermove", { ...init, clientX: target.endX, clientY: target.endY }));
          header.dispatchEvent(new PointerEvent("pointerup", { ...init, buttons: 0, clientX: target.endX, clientY: target.endY }));
          return { events, hasHeader: Boolean(header), paneBounds: (() => { const r = pane.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; })() };
        }, { startX: mobilePaneCenters[0].x, startY: mobilePaneCenters[0].y, endX: mobilePaneCenters[1].x, endY: mobilePaneCenters[1].y });
        await page.waitForTimeout(100);
        diagnostics.mobileTouchAfter = await page.locator(".workspace-pane").evaluateAll((panes) => panes.map((pane) => ({ name: pane.querySelector("header strong")?.textContent ?? null, index: pane.dataset.workspaceIndex, column: pane.style.gridColumn, row: pane.style.gridRow })));
        await page.waitForFunction((name) => document.querySelector(".workspace-pane header strong")?.textContent === name, appItem.name);
        await page.locator("#workspace-edit-sidebar").click();
        await page.locator("#workspace-inspector").waitFor({ state: "visible" });
        const mobileWorkspaceSaveResponse = page.waitForResponse((response) => response.url().includes("/api/workspaces/") && response.request().method() === "PATCH");
        await page.getByRole("button", { name: "Save layout" }).click();
        const mobileWorkspaceSave = await mobileWorkspaceSaveResponse;
        diagnostics.mobileWorkspaceSave = { status: mobileWorkspaceSave.status(), body: await mobileWorkspaceSave.json().catch(() => ({})) };
        assert.equal(mobileWorkspaceSave.ok(), true, `mobile workspace layout save must succeed: ${JSON.stringify(diagnostics.mobileWorkspaceSave)}`);
        const mobileLayouts = await page.evaluate(async (name) => {
          const response = await fetch("/api/workspaces");
          const state = await response.json();
          const workspace = state.workspaces.find((item) => item.name === name);
          return { desktop: workspace.layout, mobile: workspace.mobileLayout };
        }, temporaryWorkspace);
        assert.deepEqual(mobileLayouts.desktop, desktopLayoutBeforeMobile, "saving the mobile canvas must preserve the desktop layout");
        assert.equal(mobileLayouts.mobile.length, 2, "mobile layout must persist its own workspace elements");
        assert.ok(mobileLayouts.mobile.every((element) => element.x === 0 && element.w === 12), "the saved mobile layout must use independent full-width geometry");
        assert.deepEqual(mobileLayouts.mobile.map((element) => element.type === "widget" ? element.widgetType : "app"), ["app", "clock"], "keyboard controls and touch dragging must reorder workspace elements on mobile");
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, "mobile workspace editing must not overflow horizontally");
        await page.screenshot({ path: join(output, "workspace-mobile-layout.png") });
        await page.setViewportSize({ width: 1365, height: 900 });
        await page.locator(".workspace-pane").first().waitFor();
        assert.equal(await page.locator(".workspace-pane").count(), 1, "returning to desktop must render only the persisted desktop layout");
        await page.getByRole("button", { name: /edit workspace/i }).click();
        await page.getByRole("button", { name: "Toggle title" }).click();
        const titleSaveResponse = page.waitForResponse((response) => response.url().includes("/api/workspaces/") && response.request().method() === "PATCH");
        await page.getByRole("button", { name: "Save layout" }).click();
        const titleSave = await titleSaveResponse;
        assert.equal(titleSave.ok(), true, "the changed title-bar preference must be saved");
        await page.waitForFunction(async (name) => (await (await fetch("/api/workspaces")).json()).workspaces.find((item) => item.name === name)?.layout[0]?.showTitleBar === false, temporaryWorkspace);
        diagnostics.hiddenTitleState = {
          layout: await page.evaluate(async (name) => (await (await fetch("/api/workspaces")).json()).workspaces.find((item) => item.name === name)?.layout, temporaryWorkspace),
          titles: await page.locator(".workspace-pane.app-pane > header > strong").evaluateAll((items) => items.map((item) => ({ text: item.textContent, display: getComputedStyle(item).display, width: item.getBoundingClientRect().width }))),
        };
        assert.equal(await page.locator(".workspace-pane.app-pane > header > strong").count(), 0, `disabling the title bar must remove its title while preserving app content: ${JSON.stringify(diagnostics.hiddenTitleState)}`);
        assert.equal(await page.locator(".workspace-pane.app-pane iframe[data-app-id]").count(), 1, "hiding an app title bar must keep the embed mounted");
        await page.reload({ waitUntil: "domcontentloaded" });
        await page.waitForSelector('nav[aria-label="Primary navigation"]');
        await page.getByRole("button", { name: `Open workspace ${temporaryWorkspace}` }).click();
        await page.locator("#workspace-editor").waitFor();
        assert.equal(await page.locator(".workspace-pane.app-pane > header > strong").isVisible(), false, "the title-bar preference must persist through refresh");
        await page.getByRole("button", { name: "Open full screen" }).click();
        const maximized = page.locator(".workspace-pane.maximized:not(.editing)");
        await maximized.waitFor();
        assert.equal(await page.locator(".workspace-heading").isVisible(), false, "fullscreen app mode must hide workspace chrome above the embedded app");
        assert.equal(await page.locator("#view > .page-heading").isVisible(), false, "fullscreen app mode must hide directory heading chrome");
        assert.equal(await page.locator("#view > #workspace-controls").isVisible(), false, "fullscreen app mode must hide directory action chrome");
        const normalRestore = page.getByRole("button", { name: "Restore pane" });
        await normalRestore.waitFor();
        assert.equal(await page.locator(".workspace-pane.maximized.editing").count(), 0, "full-screen app mode must not enter the layout editor");
        const full = await maximized.evaluate((element) => {
          const pane = element.getBoundingClientRect();
          const frame = element.querySelector("iframe").getBoundingClientRect();
          const header = element.querySelector(":scope > header");
          const sidebar = document.querySelector(".sidebar").getBoundingClientRect();
          return { className: element.className, panePosition: getComputedStyle(element).position, left: pane.left, top: pane.top, right: pane.right, bottom: pane.bottom, width: pane.width, height: pane.height, appTop: frame.top, appBottom: frame.bottom, appRight: frame.right, headerPosition: getComputedStyle(header).position, sidebarRight: sidebar.right, sidebarVisible: getComputedStyle(document.querySelector(".sidebar")).display !== "none" };
        });
        const viewportHeight = await page.evaluate(() => window.innerHeight);
        const viewportWidth = await page.evaluate(() => document.documentElement.clientWidth);
        diagnostics.fullScreenAppGeometry = full;
        assert.ok(full.left === full.sidebarRight && full.top === 0 && full.right >= viewportWidth - 1 && full.bottom >= viewportHeight - 1, "Fill page must cover the entire portal canvas to the right of the still-visible sidebar");
        assert.ok(full.appTop <= 1 && full.appBottom >= viewportHeight - 1 && full.appRight >= viewportWidth - 1, `the embedded app itself must fill the portal canvas without a Portal title bar consuming space: ${JSON.stringify(full)}`);
        assert.equal(full.panePosition, "fixed", `the full-page app must leave the workspace grid and cover the portal canvas: ${JSON.stringify(full)}`);
        assert.equal(full.headerPosition, "fixed", `the restore control must float above the app without taking layout space: ${JSON.stringify(full)}`);
        assert.equal(full.sidebarVisible, true, "full-page apps must leave Portal navigation visible");
        await page.waitForTimeout(3_000);
        const fullscreenFrame = maximized.locator(`iframe[data-app-id="${appItem.id}"]`).contentFrame();
        const fullScreenAppEvidence = localStaging()
          ? Math.round(full.appBottom - full.appTop)
          : await fullscreenFrame.locator("body").evaluate(() => {
            const collect = (root) => {
              let text = root.body?.innerText || root.textContent || "";
              for (const element of root.querySelectorAll("*")) if (element.shadowRoot) text += ` ${collect(element.shadowRoot)}`;
              return text;
            };
            return collect(document).trim().length;
          });
        diagnostics.fullScreenAppAudit = { fullScreenAppEvidence, ...full };
        assert.ok(fullScreenAppEvidence > 0, localStaging() ? "the maximized staging embed must remain mounted across the full canvas" : "the maximized app must retain real content across the full canvas");
        await page.screenshot({ path: join(output, "workspace-fill-page-1365x900.png") });
        await page.setViewportSize({ width: 390, height: 844 });
        const mobileFull = await maximized.evaluate((element) => ({ left: element.getBoundingClientRect().left, right: element.getBoundingClientRect().right, bottom: element.getBoundingClientRect().bottom, appTop: element.querySelector("iframe").getBoundingClientRect().top, appBottom: element.querySelector("iframe").getBoundingClientRect().bottom, sidebarRight: document.querySelector(".sidebar").getBoundingClientRect().right, sidebarVisible: getComputedStyle(document.querySelector(".sidebar")).display !== "none" }));
        assert.ok(mobileFull.left === mobileFull.sidebarRight && mobileFull.right <= 390 && mobileFull.bottom >= 843, "mobile full-screen pane must fill the area beside the persistent sidebar");
        diagnostics.mobileFullScreenAppGeometry = mobileFull;
        assert.ok(mobileFull.appTop <= 1 && mobileFull.appBottom >= 843, `mobile app content must also reach the top and bottom of the canvas: ${JSON.stringify(mobileFull)}`);
        assert.equal(mobileFull.sidebarVisible, true, "mobile full-page apps must leave Portal navigation visible");
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, "maximized mobile workspace must not overflow horizontally");
        await page.screenshot({ path: join(output, "workspace-fill-page-mobile-390x844.png") });
        await page.setViewportSize({ width: 844, height: 390 });
        const landscapeFull = await maximized.evaluate((element) => {
          const pane = element.getBoundingClientRect();
          const frame = element.querySelector("iframe").getBoundingClientRect();
          const sidebar = document.querySelector(".sidebar").getBoundingClientRect();
          return { left: pane.left, right: pane.right, bottom: pane.bottom, frameLeft: frame.left, frameRight: frame.right, frameBottom: frame.bottom, sidebarRight: sidebar.right, viewportWidth: innerWidth, viewportHeight: innerHeight };
        });
        diagnostics.landscapeFullScreenAppGeometry = landscapeFull;
        assert.ok(landscapeFull.left === landscapeFull.sidebarRight && landscapeFull.right >= 843 && landscapeFull.bottom >= 389, `landscape full-screen canvas must follow the resized viewport: ${JSON.stringify(landscapeFull)}`);
        assert.ok(landscapeFull.frameLeft === landscapeFull.sidebarRight && landscapeFull.frameRight >= 843 && landscapeFull.frameBottom >= 389, `landscape embedded app must follow the resized viewport: ${JSON.stringify(landscapeFull)}`);
        await page.screenshot({ path: join(output, "workspace-fill-page-landscape-844x390.png") });
        await page.setViewportSize({ width: 1365, height: 900 });
        assert.equal(await normalRestore.isVisible(), true, "a saved full-page app must retain a visible restore control outside edit mode");
        await normalRestore.click();
        await page.locator(".workspace-pane.maximized").waitFor({ state: "detached" });
        await page.getByRole("button", { name: /edit workspace/i }).waitFor();
        assert.equal(await page.getByRole("button", { name: "Edit workspace", exact: true }).isVisible(), true, "restoring a full-page app must leave the sidebar editing control available");
        await page.getByRole("button", { name: /edit workspace/i }).click();
        assert.equal(await page.getByRole("button", { name: /cancel edits/i }).isVisible(), true, "workspace editing controls must remain clickable after restoring an embedded app");
        assert.equal(await page.locator(".workspace-pane .pane-content").evaluate((content) => getComputedStyle(content).pointerEvents), "none", "workspace controls must take pointer priority while the canvas is being edited");
        const cancelHitTarget = await page.getByRole("button", { name: /cancel edits/i }).evaluate((button) => {
          const rect = button.getBoundingClientRect();
          const target = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
          return { button: button.id, target: target?.tagName, targetId: target?.id, targetClass: typeof target?.className === "string" ? target.className : "" };
        });
        diagnostics.workspaceCancelHitTarget = cancelHitTarget;
        await page.screenshot({ path: join(output, "workspace-edit-after-restore-1365x900.png") });
        await page.getByRole("button", { name: /cancel edits/i }).click();
        assert.equal(await page.locator(".workspace-pane iframe").evaluate((frame) => getComputedStyle(frame).pointerEvents), "auto", "embedded apps must return to interactive mode after cancelling workspace edits");
      });
    } else {
      diagnostics.checks.push({ name: "workspace persistence", passed: null, skipped: "workspace mutation requires PORTAL_BROWSER_MUTATIONS=1 for isolated staging or PORTAL_BROWSER_PRODUCTION_MUTATIONS=1 for a temporary production workspace" });
    }

    await check("offline shell stays available without caching private API responses", async () => {
      await page.getByRole("button", { name: /Cluster status/ }).click();
      await page.getByRole("heading", { name: "Cluster status" }).waitFor();
      assert.equal(await page.locator("#view iframe").count(), 0, "offline shell testing must not disrupt an embedded application frame");
      await page.waitForFunction(() => Boolean(navigator.serviceWorker?.controller));
      await devtools.send("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
      try {
        await page.waitForFunction(() => navigator.onLine === false);
        const offlineBannerVisible = await page.locator(".network-status").isVisible();
        const result = await page.evaluate(async () => {
          let shellStatus = null;
          let shellError = null;
          try { shellStatus = (await fetch("/")).status; } catch (error) { shellError = error.name; }
          try {
            const privateApi = await fetch("/api/me");
            return { shellStatus, shellError, apiStatus: privateApi.status, apiError: null };
          } catch (error) {
            return { shellStatus, shellError, apiStatus: null, apiError: error.name };
          }
        });
        diagnostics.offlineAudit = { ...result, offlineBannerVisible };
        assert.equal(offlineBannerVisible, true, "the shell must announce the offline state");
        assert.equal(result.shellStatus, 200, "the cached Portal shell must remain available offline");
        assert.equal(result.apiStatus, null, "the authenticated API must not return an offline cached response");
        assert.equal(result.apiError, "TypeError", "private API reads must fail closed while offline");
        await page.screenshot({ path: join(output, "status-offline-1365x900.png") });
      } finally {
        await devtools.send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
      }
      await page.waitForFunction(() => navigator.onLine === true);
      await page.waitForFunction(async () => (await fetch("/api/me")).ok);
      await page.locator(".network-status").waitFor({ state: "hidden" });
      await page.locator('button[data-view="home"]').click();
      await page.locator("#home-recent-apps").waitFor({ state: "visible" });
    });

    await check("telemetry failure is shown honestly", async () => {
      await page.route("**/api/status", (route) => route.fulfill({ status: 503, body: "{}", contentType: "application/json" }));
      await page.route("**/api/apps", (route) => route.fulfill({ status: 503, body: "{}", contentType: "application/json" }));
      await page.getByRole("button", { name: /Cluster status/ }).click();
      await page.getByText("Telemetry unavailable; retaining the last observation and retrying.").waitFor();
      await page.unroute("**/api/status");
      await page.unroute("**/api/apps");
      await page.locator('button[data-view="home"]').click();
      await page.locator("#home-recent-apps").waitFor({ state: "visible" });
      await page.route("**/api/apps", (route) => route.fulfill({ status: 503, body: "{}", contentType: "application/json" }));
      await page.getByRole("button", { name: /Cluster status/ }).click();
      await page.getByRole("heading", { name: "Cluster status" }).waitFor();
      await page.waitForTimeout(300);
      await page.unroute("**/api/apps");
      await page.locator('button[data-view="home"]').click();
      await page.locator("#home-recent-apps").waitFor({ state: "visible" });
    });

  } catch (error) {
    fatalError = error;
  } finally {
    if (temporaryWorkspace) {
      try {
        const cleanup = await page.evaluate(async (name) => {
          const response = await fetch("/api/workspaces");
          if (!response.ok) return { listed: false, status: response.status };
          const state = await response.json();
          const item = state.workspaces.find((workspace) => workspace.name === name);
          if (!item) return { listed: true, deleted: false, absent: true };
          const deletion = await fetch(`/api/workspaces/${item.id}`, { method: "DELETE" });
          const verifyResponse = await fetch("/api/workspaces");
          const verifyState = verifyResponse.ok ? await verifyResponse.json() : { workspaces: [] };
          return {
            listed: true,
            deleted: deletion.ok,
            deleteStatus: deletion.status,
            absent: !verifyState.workspaces.some((workspace) => workspace.name === name),
            verifyStatus: verifyResponse.status,
          };
        }, temporaryWorkspace);
        diagnostics.workspaceCleanup = cleanup;
        if (!cleanup.absent) throw new Error(`temporary workspace cleanup was not verified (HTTP ${cleanup.deleteStatus ?? cleanup.status ?? "unknown"})`);
      } catch (error) {
        diagnostics.cleanupError = redact(error.message);
        fatalError ||= error;
      }
    }
    for (const temporaryAppId of temporaryAppIds) {
      try {
        await page.evaluate(async (id) => {
          await fetch(`/api/admin/apps/${id}`, { method: "DELETE" });
        }, temporaryAppId);
      } catch (error) {
        diagnostics.cleanupError = redact(error.message);
        fatalError ||= error;
      }
    }
    if (authenticated) await check("logout clears the session and protected application data", async () => {
      await page.getByRole("button", { name: "Sign out" }).click();
      await page.getByRole("heading", { name: "Sign in" }).waitFor();
      const access = await page.evaluate(async () => {
        const [identity, apps, preferences] = await Promise.all([
          fetch("/api/me"),
          fetch("/api/apps"),
          fetch("/api/preferences"),
        ]);
        return { identity: identity.status, apps: apps.status, preferences: preferences.status };
      });
      assert.deepEqual(access, { identity: 401, apps: 401, preferences: 401 }, "logout must clear the Portal session before protected API data can be read");
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.getByRole("heading", { name: "Sign in" }).waitFor();
      assert.equal(await page.locator('nav[aria-label="Primary navigation"]').count(), 0, "refresh after logout must not restore an authenticated shell from cached private data");
    });
    const runtimeError = diagnostics.pageErrors.find((error) => error.stack.includes(url.origin))?.message;
    diagnostics.embeddedApplicationErrors = diagnostics.pageErrors.filter((error) => !error.stack.includes(url.origin));
    diagnostics.checks.push({
      name: "browser has no uncaught runtime errors",
      passed: !runtimeError,
      ...(runtimeError ? { error: runtimeError } : {}),
    });
    diagnostics.trace.push({
      action: "browser has no uncaught runtime errors",
      result: runtimeError ? "failed" : "passed",
      durationMs: 0,
    });
    if (runtimeError) fatalError ||= new Error(`uncaught browser runtime error: ${runtimeError}`);
    await page.close();
    if (ownsContext) await context.close();
    await writeFile(join(output, "diagnostics.json"), `${JSON.stringify(diagnostics, null, 2)}\n`, { mode: 0o600 });
    await writeFile(join(output, "trace.json"), `${JSON.stringify(diagnostics.trace, null, 2)}\n`, { mode: 0o600 });
    allResults.push({
      target: name,
      checks: diagnostics.checks.length,
      passed: diagnostics.checks.filter((item) => item.passed === true).length,
      failed: diagnostics.checks.filter((item) => item.passed === false && !item.skipped).length,
      skipped: diagnostics.checks.filter((item) => Boolean(item.skipped)).length,
    });
  }
}

try {
  for (const [name, baseUrl] of targets) await runTarget(name, baseUrl);
} finally {
    if (browser) await browser.close();
    if (persistentContext) await persistentContext.close();
    if (browserProfile) await rm(browserProfile, { recursive: true, force: true });
}

console.log(JSON.stringify({ targets: allResults, artifacts: resultsRoot }));
if (fatalError) throw fatalError;

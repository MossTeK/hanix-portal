# Corrective issue: Workspace canvas and embedded applications

**Status:** In progress  
**Reported from:** Authenticated production screenshot, 2026-12-29  
**Acceptance source:** User report and screenshot attached to this issue; existing HaNix Portal design renders and app access policy remain authoritative.

## Current investigation (2026-12-29)

- The source already places authorized apps in the collapsible Home group and implements workspace app/widget picker dialogs, resize controls, half-screen and maximize actions. These remain unchecked until a current authenticated production run verifies the deployed behavior against the renders.
- The user-reported screenshot shows a workspace app reduced to an external link and a telemetry history panel below the canvas. Current Chrome test execution could not authenticate: Authentik presented a one-time-code step after the authorized username/password flow. No one-time-code credential is available to this test session, so current authenticated visual/function acceptance remains blocked at login.
- The current workspace picker also admitted non-launchable and non-numeric registry-only entries for administrators. The app picker now filters to launchable apps with an app ID accepted by the authenticated frame route and labels whether the app is configured for embedding.
- A fresh read-only header check found that registry apps without an explicit portal mode default to external even when their deployed responses permit frames. Forgejo and Resume currently return no `X-Frame-Options` or `frame-ancestors` header; Vaultwarden and Outline return `SAMEORIGIN`, and Authentik returns `DENY`. The registry now declares frameable apps explicitly, and Portal consumes that flag so permitted apps render in the Portal while restrictive apps retain their security policy.
- Creating a workspace used a browser prompt and left users at an empty canvas. It now opens a named workspace dialog and proceeds directly to the authorized app picker; users can add widgets from the same workspace editing flow.
- The default Home template previously selected the first launchable app even when its mode was external and its frame policy denied embedding. It now prefers an app explicitly configured for embedding. External-mode apps show an in-portal explanation and a user-clicked launch link; the Portal no longer attempts a blocked frame or opens a new window automatically.
- Production route health was HTTP 200 with `{"status":"ok"}` at the time of this investigation. This is service health only and does not satisfy browser acceptance.

## Defects and acceptance checklist

### Sidebar app navigation

- [ ] Put authorized applications under the collapsible **Home** navigation group.
- [ ] Exclude HaNix Portal itself from the user-facing Home launcher, Home editor app list and workspace app picker while retaining its registry/deployment record.
- [ ] Keep each authorized app reachable from the Home group without opening an unsolicited browser window.
- [ ] Opening an embedded app from the sidebar renders it in the portal content area alongside the sidebar; app navigation remains available.
- [ ] Respect each user's existing app permissions and distinguish apps that cannot be embedded.

### Workspace canvas and app selection

- [ ] Replace the workspace app ID prompt with a dialog that lists every launchable HaNix app the signed-in user can access, with useful identity (name/icon/description) and search where needed.
- [ ] Creating a workspace opens a named dialog, then presents the authorized app picker instead of leaving a blank workspace.
- [ ] Replace the widget type prompt with a dialog listing supported widgets and their required configuration.
- [ ] Let users drag a pane resize handle and arrange panes with direct, understandable controls; persist the chosen size and position.
- [ ] Support useful pane sizes including half-screen and full-screen, with a clear restore-to-canvas action.
- [ ] Make the canvas responsive on desktop and mobile while preserving saved layout intent.

### Embedded application behavior

- [ ] Workspace app panes render the authorized app inside the portal canvas rather than presenting only a new-tab link.
- [ ] Remove the in-pane "open in a new tab" fallback from the normal embedded-app experience; show a clear in-portal load/access error only when embedding is actually unavailable.
- [ ] Make the pane full-screen control fill the usable portal page while retaining an obvious exit action.
- [ ] Keep the HaNix sidebar visible when an app or workspace item is maximized; fill the entire canvas to its right on desktop and mobile.
- [ ] Ensure embedded app pane sizes follow canvas resize and maximize state.

### Remove unrelated history panel

- [ ] Remove the telemetry "History window" panel from the Workspace page; keep it only in the relevant status/telemetry experience if still required.
- [ ] Verify Workspace navigation does not leave stale status UI or overlays on screen.

### Verification and release evidence

- [ ] Add focused regression coverage for sidebar expansion, workspace picker dialogs, resize/persist, half/full-screen layout, embedded app loading, permission filtering, and no history panel on Workspaces.
- [ ] Verify desktop and mobile in Chrome with DevTools, including console and failed network requests.
- [ ] Compare deployed screenshots against the approved render and the user's reported defects.
- [ ] Verify PWA notification opt-in, push delivery to the current device only, disable/unsubscribe cleanup, and in-app fallback when browser permission is denied.
- [ ] Verify installability and launch behavior on supported desktop, Android and iOS devices.
- [ ] Record source, registry, and fleet revisions plus authenticated deployed verification evidence before closing this issue.

## Latest verification attempt

- Date: 2026-12-30
- Target: `https://hanix.mossmsp.com`
- Chrome DevTools Protocol: enabled by the browser acceptance harness.
- Result: authenticated Chrome reached deployed 0.3.33 Home. The baseline failed the candidate-version and sidebar/canvas geometry checks; a staging-only workspace mutation was skipped. This is not acceptance of the corrective release.
- Candidate: source release 0.3.35 adds a push opt-in/test/disable lifecycle check and restricts test delivery to the current device. The candidate has not been deployed or compared with the approved renders.
- Next: complete the documented deployment path, then rerun authenticated desktop/mobile Chrome acceptance and record render comparisons before checking any item complete.

### Corrective release candidate 0.3.35 (2026-12-30)

- Authenticated Google Chrome with DevTools loaded the deployed Portal through `https://hanix.mossmsp.com`; Home, Authentik login, brand assets, installable PWA manifest/service worker, desktop and mobile layouts, and the notification settings control passed.
- The visible Home application row contains Authentik, Forgejo, Outline, Resume, and Vaultwarden; HaNix Portal is excluded from the user-facing launcher. The API retains the Portal registry/deployment record.
- Chrome accepted push opt-in and the Portal persisted the current device subscription. The test notification request then returned HTTP 502 from `/api/push/test`; the actual push provider result is not yet known. The temporary subscription was removed during cleanup.
- The first acceptance harness run used an incognito browser context, which Chrome does not support for Push API subscriptions. The harness now uses the existing isolated Chrome profile for push checks, checks the actual notification settings control, and closes failed test dialogs so later checks remain independent.
- Screenshots and full diagnostics are in `/home/moss/workspace/verification/portal-corrective-2026-12-30/candidate-node2-rerun/deployed/`. This run is not acceptance: push delivery failed, the remaining workspace/app checks were blocked by the open dialog before the harness recovery change, and production workspace persistence was not mutated.
- Source 0.3.36 adds safe provider-host/status logging for push rejections and preserves the generic API error response. Its package build, flake checks, and 21 Bun tests (171 assertions) pass. This release is not yet promoted.

### Isolated Chrome regression run (local Portal, not production acceptance)

- Target: `http://127.0.0.1:8081`, backed by a disposable PostgreSQL database and a local-only bootstrap account; read-only live HaNix telemetry was used.
- Result: 14 checks passed, 0 failed, 1 administrator-specific check skipped. Workspace creation and app picker, widget picker, resize persistence, half/full-screen, external-mode fallback, cancel behavior, and responsive layout passed.
- Console/network diagnostics include expected unauthenticated bootstrap `401`, denied-app `403`, and the deliberate telemetry failure `503`; no uncaught page errors. The previous Authentik `X-Frame-Options: DENY` console error no longer occurs because external-mode apps render the policy fallback.
- Artifacts: `/home/moss/workspace/verification/portal-workspace-correction-acceptance/local-ui-0.3.26-final/staging/diagnostics.json` and its Home/workspace/picker/full-screen screenshots.
- This local run does not replace the required authenticated public Chrome run, deployed screenshot comparison, or deployment evidence.

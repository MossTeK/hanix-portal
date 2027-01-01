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

- [x] Put authorized applications under the collapsible **Home** navigation group.
- [x] Exclude HaNix Portal itself from the user-facing Home launcher, Home editor app list and workspace app picker while retaining its registry/deployment record.
- [x] Keep each authorized app reachable from the Home group without opening an unsolicited browser window.
- [x] Opening an embedded app from the sidebar renders it in the portal content area alongside the sidebar; app navigation remains available.
- [x] Respect each user's existing app permissions and distinguish apps that cannot be embedded.

### Workspace canvas and app selection

- [x] Replace the workspace app ID prompt with a dialog that lists every launchable HaNix app the signed-in user can access, with useful identity (name/icon/description) and search where needed.
- [x] Creating a workspace opens a named dialog, then presents the authorized app picker instead of leaving a blank workspace.
- [x] Replace the widget type prompt with a dialog listing supported widgets and their required configuration.
- [x] Let users drag a pane resize handle and arrange panes with direct, understandable controls; persist the chosen size and position.
- [ ] Support useful pane sizes including half-screen and full-screen, with a clear restore-to-canvas action.
- [x] Make the canvas responsive on desktop and mobile while preserving saved layout intent.
- [ ] Keep a selected app full-bleed beside the persistent sidebar in normal and edit views; make the sidebar pencil open an overlay toolbox without shrinking the app, and keep app/widget size presets persistent.
- [ ] Hide every sidebar text label, including workspace and folder names, while collapsed; retain the visible expand arrow.

### Embedded application behavior

- [x] Workspace app panes render the authorized app inside the portal canvas rather than presenting only a new-tab link.
- [x] Remove the in-pane "open in a new tab" fallback from the normal embedded-app experience; show a clear in-portal load/access error only when embedding is actually unavailable.
- [x] Make the pane full-screen control fill the usable portal page while retaining an obvious exit action.
- [x] Keep the HaNix sidebar visible when an app or workspace item is maximized; fill the entire canvas to its right on desktop and mobile.
- [x] Ensure embedded app pane sizes follow canvas resize and maximize state.

### Remove unrelated history panel

- [x] Remove the telemetry "History window" panel from the Workspace page; keep it only in the relevant status/telemetry experience if still required.
- [x] Verify Workspace navigation does not leave stale status UI or overlays on screen.

### Verification and release evidence

- [x] Add focused regression coverage for sidebar expansion, workspace picker dialogs, resize/persist, half/full-screen layout, embedded app loading, permission filtering, and no history panel on Workspaces.
- [ ] Verify desktop and mobile in Chrome with DevTools, including console and failed network requests.
- [ ] Compare deployed screenshots against the approved render and the user's reported defects.
- [ ] Verify PWA notification opt-in, push delivery to the current device only, disable/unsubscribe cleanup, and in-app fallback when browser permission is denied.
- [ ] Verify installability and launch behavior on supported desktop, Android and iOS devices.
- [x] Record source, registry, and fleet revisions plus authenticated deployed verification evidence before closing this issue.
- [x] Restore a healthy Portal owner and public route after the .48 controller/ownership incident, then verify the corrective release on all three fleet nodes before acceptance.

### Reopened from the user’s annotated screenshots (2027-01-01)

- The deployed 0.3.56 authenticated Chrome run confirmed the normal named workspace and edit view still render the selected application in a partial-width tile. The edit toolbox is already a fixed overlay from the sidebar pencil, but the iframe behind it does not fill the canvas. This is the gap marked in the user screenshots.
- The previous full-screen assertion compared the app edge with `innerWidth`, which included Chrome’s 15 px scrollbar gutter; the observed frame right edge matched `documentElement.clientWidth`. The check now measures the usable page edge and captures the frame before asserting.
- Source 0.3.57 now keeps the selected app full-bleed behind the editor toolbox, fills a single default/full-canvas app workspace, keeps explicit half-screen geometry, and tests sidebar label collapse. Source, registry, fleet promotion, and fresh deployed acceptance remain pending.

### Deployed 0.3.59 mobile navigation failure and follow-up (2027-01-01)

- Authenticated Google Chrome 158 with DevTools loaded the public Portal and completed the Authentik flow. The deployed run passed 16 checks, failed 5, and skipped 1. Normal workspace, full-canvas app, toolbox overlay, PWA, Home editor, push lifecycle, status, permissions, and sign-in rendered. The screenshots show the app filling the canvas beside the sidebar, and the pencil toolbox floating over the app.
- The first failing check exposed a real responsive navigation issue: at 390×844, a maximized app iframe sat above the expanded sidebar and intercepted the sidebar's collapse click. The remaining four failures cascaded because the harness could not leave that workspace. The sidebar is now assigned a higher stacking layer than app panes, while the toolbox remains above both; source 0.3.60 is pending promotion and must rerun this exact interaction before acceptance.
- DevTools captured expected authorization probes (401/403), an Outline app-owned `POST /api/auth.info` 401, and canceled frame/navigation requests during page changes. There were no uncaught Portal runtime errors. Persistence/fullscreen mutation checks did not run because the earlier sidebar click failure stopped their navigation.
- Fresh screenshots are in `/home/moss/workspace/verification/portal-corrective-2027-01-01/release-0.3.59/deployed/deployed/`. Side-by-side review against renders 04–05 and the user's annotated screenshots confirms the workspace title/action strip is absent, the Forgejo frame fills the area beside the sidebar, and edit tools overlay that app. The latest written user direction controls the toolbox layout where it differs from the older approved render's docked inspector.

### Authenticated screenshot review and 0.3.62 workspace fix (2027-01-01)

- The attached captures show the workspace title/action strip, a docked editor column, and Forgejo squeezed into a narrow tile. The red annotations specify a full-width app canvas to the right of the sidebar and a floating pencil toolbox. File timestamps place these captures before the 0.3.58 deployment.
- Fresh authenticated Google Chrome 158 screenshots from production 0.3.61 show the workspace title/action strip removed, Forgejo filling the content area beside the sidebar, the toolbox floating over the app, and a visible collapsed-sidebar expand arrow. Side-by-side review against renders 04–05 confirms the canvas hierarchy; the user-directed floating toolbox takes precedence over the older render's docked inspector.
- The 0.3.61 Chrome run confirmed the named workspace dialog and authorized app picker, saved and reloaded a temporary app workspace, and cleaned it up. It also exposed a real toolbox defect: remove used a shortened copy to overwrite the original array without replacing the array, so the selected widget remained in the draft. Source 0.3.62 replaces the layout with the returned array and adds a browser regression check; Nix evaluation and package build pass. Source review, registry/fleet promotion, deployment and final acceptance remain pending.
- Push delivery was received by the isolated Chrome service worker in successful runs; other attempts received HTTP 502 because FCM returned HTTP 410 for an expired subscription endpoint. Every test removed its temporary subscription. Keep current-device push acceptance open until the corrective release completes a fresh delivery check.

### Authenticated deployed release 0.3.51 (2026-12-30)

- Source PR #75 merged as `dcb56064a91845182830702e00db786d4ce7d9a2`; registry PR #63 merged as `d84dbe5211b4ad63867a68596daca043641a1312`; private fleet PR #61 merged as `8da3c79b5c74e28500c6496d2c889b06ee3a5979`.
- HaNix evaluated and activated the fleet revision on nodes 1–3. Active generations: node1 `/nix/store/5phr5ymbldiryqrycnj8sjqlqccxip6j-nixos-system-node1-27.05.20261206.f13cc22`; node2 `/nix/store/x1sh3r3nqblpzg1p829p5zxcxync3nn4-nixos-system-node2-27.05.20261206.f13cc22`; node3 `/nix/store/3f7iq7hda6yxq84l99ml65s1m23shddb-nixos-system-node3-27.05.20261206.f13cc22`. Node2 served the Portal owner, and the public route returned HTTP 200 in five consecutive probes after deployment and again after browser testing.
- Google Chrome 158 with DevTools authenticated through `https://hanix.mossmsp.com`. The final rerun passed 18 checks, failed 0, and skipped 2 because the authorized catalog has no external-mode apps. It covered authorized sidebar launchers, Portal exclusion from Portal-owned launchers and pickers, app embeds, app/widget dialogs, workspace persistence and sizing, full-canvas layout/restore on desktop and mobile, live telemetry, PWA manifest/service worker, and push delivery/disable cleanup.
- Side-by-side review of renders 04–06 and the authenticated deployed screenshots confirmed the sidebar/canvas/editor hierarchy and modal app/widget selection. Test workspaces used actual authorized apps and were deleted after the run; no render/demo data was inserted. In the selected workspace full-page screenshot, the app fills the full content area to the right of the persistent sidebar. The Portal is absent from its own Home launcher, Home editor, and workspace picker; Authentik's own inner “My applications” page remains app-owned content.
- Evidence: `/home/moss/workspace/verification/portal-corrective-2026-12-30/release-0.3.51/deployed-rerun/deployed/` (screenshots, trace, sanitized DevTools diagnostics). The push test notification was received by the current Chrome service worker and the temporary subscription was removed. Captured HTTP failures are the intentional denied/invalid/offline probes and an embedded Outline `POST /api/auth.info` 401; Outline still rendered its authenticated Home/document list. No uncaught Portal runtime errors were recorded.
- The live Portal issue remains open. The existing GitHub Project item `PVTI_lADOFfQOLM4BxVhSzhVr4b4` and the Notion task are both `In progress`; the board state was verified with the authorized `GITHUB_PAT`. No duplicate project or issue was created.
- Actual PWA installation and launch on physical Android/iOS devices is still unverified. `adb devices -l` found no attached Android device and no iOS device utility is installed on `main-node`; browser viewport emulation does not satisfy this acceptance item.

## Latest verification attempt

### User screenshots reviewed (2027-01-01)

- `/home/moss/Downloads/User attachment.png` and `/home/moss/Downloads/User attachment1.png` were captured at 03:39 local time, before the 0.3.58 deployment evidence at 06:57. They show the selected Forgejo app inside a narrow tile with large unused canvas, workspace heading/actions still above the app, and the edit toolbox occupying a docked column that squeezes the app. The red markup marks the app canvas boundaries the user expects.
- The authenticated 0.3.58 Chrome screenshots captured after deployment show the app filling the area beside the sidebar, the workspace heading removed, and the pencil toolbox floating over the app. Geometry assertions passed for both normal and edit views. This resolves the narrow-pane and docked-toolbox defects visible in the supplied captures.
- The collapsed sidebar in the 0.3.58 screenshot has no visible expand arrow. Its Chrome run started with the persisted sidebar already collapsed and failed while trying to find the collapse control, so expand/collapse and the mobile-layout-preserves-desktop check were not accepted. The follow-up fix preserves legacy layout objects during mobile saves, makes the browser harness normalize its starting sidebar state, and keeps an expand arrow visible in the collapsed rail.
- The screenshots are visual evidence for the user's request; they contain no separate engineering instructions that override the user's written requirements.

### Home and workspace editor unification (existing Notion Task #25 / GitHub issue #25)

- [ ] Home and named workspaces use the same canvas renderer, element schema, draft lifecycle, edit controls, and save/cancel behavior; a new Home stays compact and does not automatically add apps.
- [ ] Normal view has no editing controls; edit mode supports add, configure, delete, arrange, resize, title-bar changes, save, and cancel.
- [ ] Title-bar preferences persist, hiding chrome while retaining element content; old minimized/maximized state migrates without replacing user layouts.
- [ ] Desktop/mobile layouts are independent, touch and keyboard controls work, and pane placement has no overlap or large empty rows.
- [ ] Browser and server tests cover Home/workspace saves, cancel, resize, deletion, persistence, user isolation, and refresh.
- [ ] Approved render comparison, authenticated Chrome/DevTools evidence, merged source and registry/fleet pins, deployed generations, and live acceptance are recorded.
- [x] Keep HaNix Portal's deployment catalog record, but exclude the Portal itself from its Home app list, Home editor app picker, and workspace app picker.

- Current source worktree 0.3.53 staging rerun: headed Chrome passed 19 checks, failed 0, and skipped 2 production-only checks (live fleet administration and push delivery). It verified Portal exclusion, Home and workspace editing, common pane controls, resize, widget configure/delete, independent mobile layout, keyboard/touch reorder, title-bar persistence, and workspace cleanup. Artifacts: `/home/moss/workspace/verification/portal-task25-local.1hCMsw/browser/staging/` (screenshots, trace, and diagnostics). DevTools recorded zero uncaught page errors; the 10 console errors and 29 failed requests include expected denied/offline probes and browser-aborted navigations. This isolated staging run does not replace authenticated public-route acceptance or promotion evidence.
- An earlier 0.3.53 staging attempt detected stale generated `dist/index.html` and service-worker versions (0.3.52), then failed the static asset version assertion. The build script now copies all served shell assets; the full failure diagnostics remain at `/home/moss/workspace/verification/portal-task25-local.oI1kwF/browser/staging/diagnostics.json`.

- Date: 2026-12-30
- Target: isolated local Portal 0.3.51 at `http://127.0.0.1:18081`, with the same checked-in static bundle and a temporary authorized embedded app served from `127.0.0.1:18082`.
- Chrome acceptance suite: 17 passed, 0 failed, 2 production-only checks skipped (live fleet admin observations and push delivery). It exercised local login, responsive Home, app search, notification dialog, a real authenticated embedded app route, authorized application selection, external-app behavior, workspace picker/edit/persistence/resize/full-canvas restore, offline shell, and honest unavailable telemetry.
- Diagnostics: `/home/moss/workspace/verification/portal-corrective-2026-12-30/issue1-staging-0.3.51/rerun-04/staging/diagnostics.json`; screenshots and traces are alongside it. Seven console errors were expected test probes (401 unauthenticated identity, 403 unauthorized frame, 503 absent local controller/status data, and deliberate offline mode); zero uncaught Portal runtime errors. Fifteen aborted requests were browser navigations or frame swaps recorded in the same diagnostics.
- A fresh attempt to connect the local Chrome DevTools endpoint for another deployed rerun failed during the CDP WebSocket handshake (`200 OK` instead of WebSocket upgrade), before opening the site. The prior authenticated .51 production evidence and side-by-side render review remain recorded above; this failed harness connection is not a production-site result.
- The physical Android/iOS install and launch check remains unchecked and requires actual device-level evidence.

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

### Authenticated deployed release 0.3.46 (2026-12-30)

- Source PRs #65–#68, registry PRs #55–#58, and private fleet PRs #53–#56 are merged. Deployed source: `711bffbd3d2ddf1454fc3907423a2662d53622f0`; registry: `97a685351d1cde6a5ce31b17dbe69e756f87cb8f`; fleet: `3939dea0750886d271287acc6045791c8ae55b98`.
- HaNix apply succeeded on all three nodes. Active generations: node1 `/nix/store/licb372ib496fzmb9a053k31dr6hmc03-nixos-system-node1-27.05.20261206.f13cc22`; node2 `/nix/store/7z5kwrry2qnwz2phnzcrljd1nyf807kb-nixos-system-node2-27.05.20261206.f13cc22`; node3 `/nix/store/xwih1xxlxsvr1cjl991vyi8mg73qlva7-nixos-system-node3-27.05.20261206.f13cc22`. Public health returned 200 in three consecutive probes after deployment.
- Google Chrome 158 with DevTools authenticated through `https://hanix.mossmsp.com`: 18 checks passed, 0 failed, and 2 skipped because the live authorized catalog has no external-mode apps. The run verified the Portal stays out of the Home launcher, Home editor app list and workspace app picker while remaining registry-managed.
- Chrome verified all five authorized app embeds, workspace creation and app/widget dialogs, persistence after reload, drag resize, half-screen persistence, full-canvas sizing and restore at desktop and 390×844 mobile viewports, removal of the History window, PWA/push lifecycle, live telemetry and offline/error states. The temporary workspace was deleted and confirmed absent.
- Screenshots, trace and sanitized diagnostics are in `/home/moss/workspace/verification/portal-corrective-2026-12-30/release-0.3.46/deployed/`. Portal page runtime errors: zero. Captured console/network events include deliberate authorization/invalid-input/telemetry probes, an embedded Outline authorization response, aborted requests during app switching and the intentionally simulated offline request.
- Side-by-side review of the approved renders and deployed screenshots found that the selected-workspace and edit canvas hierarchy still differs from renders 04–05. The current screenshot shows a workspace directory header and one large real app pane; render 04 shows a direct multi-pane canvas, and render 05 uses a dedicated inspector. Render 06 and the user's later correction support the modal picker interaction. Keep the visual comparison unchecked until the normal/edit workspace presentation is brought into alignment without seeding demonstration data.
- Actual PWA installation and launch on physical Android/iOS devices has not been recorded. Keep that acceptance unchecked; Chrome viewport emulation is not device installation evidence.

### Authenticated deployed release 0.3.47 and render review (2026-12-30)

- Source PR #69 merged as `a471b044f115a9e5a62935bdd54ecebc7ae3df67`; registry PR #59 merged as `5e34867500bc6143b2215b4da1b827f8e361da31`; private fleet PR #57 merged as `5b0307719b3ec944fcb4ebd767aead09f4c82691`.
- Chrome 158 with DevTools authenticated at the public route. The completed rerun passed 18 checks with 2 skips because the live catalog has no external-mode apps. It verified five real app frames and kept HaNix Portal out of the Portal-owned Home launcher, editor app list, and workspace app picker while retaining the registry/deployment record.
- Evidence: `/home/moss/workspace/verification/portal-corrective-2026-12-30/release-0.3.47-rerun3/deployed/` (screenshots, trace, sanitized diagnostics). All temporary workspace data was removed. The run had zero uncaught Portal runtime errors; expected denied/invalid/offline probes and app navigation aborts are recorded.
- Side-by-side comparison of deployed screenshots and renders 04–06 still found extra workspace-directory controls and page heading surrounding the selected canvas. Render 05 also gives the canvas a clearer dedicated editing region. This prompted source release 0.3.48 to remove the redundant controls while a workspace is open, let the canvas use the available page width, and add an explicit return to workspace management. The user-facing modal app/widget pickers remain in place.
- Actual PWA install and launch on physical Android/iOS devices remain unverified. Desktop/mobile browser rendering and push subscription delivery do not satisfy that check.

### Corrective release 0.3.48 promotion incident (2026-12-30)

- Source PR #70 merged as `b9cfd8fc5d74433ed28d3d2e6262e8acc9e44035`; registry PR #60 merged as `8d191e911d7ef1d1ffdd54063bb38ca0be31fac6`; private fleet PR #58 merged as `fe3f99cce49fc42cf2bf89d4f37bf71dc2c0ac8f`. Source Bun tests passed (21 tests, 171 assertions) and the source, registry, and fleet flake checks passed.
- HaNix activated the .48 fleet generation on node1: `/nix/store/y4llg9a8pyvn1milz265dnzlzdnz7v3v-nixos-system-node1-27.05.20261206.f13cc22`. Node2 and node3 remain on their previous generations (`ryd42gbq…` and `ckrcwaz1…`). The local HaNix operation record is marked failed because a concurrent status read reconciled it while activation was still in progress; subsequent read-only checks show node1's active symlink equals the staged .48 generation. Do not treat this as a successful fleet deployment.
- After node1's controller restarted at 12:53:59 UTC, node2 stopped `hanix-portal.service` at 12:54:03 UTC. The controller's current app status is `blocked` with reason `no live eligible installed node`; the public route returned HTTP 503 in three consecutive checks. No active Portal owner is serving on nodes1–3. No Cloudflare or DNS changes were made, and no deployment was attempted on nodes2 or 3.
- Read-only evidence includes node/service logs, etcd status records, installed manifests, active generation paths, and the public 503 checks. The ZFS pool and NFS mount are healthy, and the controller, agents, and etcd are active. Further node deployments are paused while the live Portal route and owner state are unhealthy.
- This release is not accepted. Restore normal HaNix ownership and the public Portal route, deploy the exact .48 fleet revision through the safe path, then rerun the full authenticated Chrome/DevTools suite and compare .48 screenshots side by side with the approved renders before marking any remaining acceptance item Done.

### Production verification and reopened workspace acceptance (2027-01-01)

- Source PR #85, registry PR #69, and private fleet PR #67 promoted Portal 0.3.57 through the existing chain. HaNix apply succeeded on nodes 1–3; agents, etcd, and the node1 controller are active. The public route recovered to HTTP 200 through the VIP and public hostname after a short owner handoff.
- Authenticated Google Chrome 158 with DevTools ran the deployed suite against `https://hanix.mossmsp.com`. Result: 13 passed, 8 failed, 0 skipped. The critical live failure is `named workspace fills the canvas`: the saved single Authentik pane measured 790.5px wide against a 1,581px canvas, leaving most of the page empty. The deployed screenshots `workspace-normal-1365x900.png` and `workspace-edit-1365x900.png` show the mismatch; the edit toolbox itself floats over the canvas.
- Chrome captured 0 uncaught page errors, 22 console errors, 29 failed requests, and 19 HTTP-error responses, including intentional denied/offline probes and failures after the first Home editor check stopped the remaining interaction flow. The temporary `browser-check-1798803099947` workspace was deleted and confirmed absent.
- Full Bun run: 21 passed, 5 failed at local PostgreSQL authentication (`28P01`, user `moss`); browser testing continued against production and verified Authentik login, PWA shell, push delivery/cleanup, live status, and workspace cleanup.
- This run invalidates earlier checked Chrome and render acceptance for the current app-canvas behavior. Source 0.3.58 now treats a lone workspace app as full-canvas by default, persists an explicit half-screen preset, and adds regression checks for both modes. It is not accepted until its merged registry/fleet pins, active generations, authenticated Chrome screenshots, and all required checks are verified.
- Evidence: `/home/moss/workspace/verification/portal-corrective-2027-01-01/release-0.3.57/deployed/` (screenshots, DevTools diagnostics, and trace).

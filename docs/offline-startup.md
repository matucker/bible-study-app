# Optional offline startup

Open the navigation menu on the production build, expand **Offline Reading** and select **Download Bible** for [offline Scripture](../frontend/offline/README.md), or **Enable** for startup files alone. Wait for **Ready** while online. Save edits and reload or close all site tabs before testing. The first visit needs the server. Ordinary online use requires no installation.

Readiness applies to this browser profile, scheme, hostname and port. Use a trusted HTTPS address or a loopback development origin. Home Screen storage can differ. Private browsing, storage limits and eviction can prevent future launches.

The worker tries the network for `/`, `/cell`, `/codex`, `/books`, `/map`, `/library` and `/plans`. After a connection failure or a two-second wait for the entry page it can show the public index at the requested URL. HTTP errors pass through. Setup and session checks share a five-second deadline. **Retry** repeats those checks. A failed account lookup pauses startup. If access is denied, **Log out** ends the session and repeats verification. Protected links keep their URL and show Cell when the account lacks access. Startup files exclude Bible text, study data, login and pending edits. A verified public Bible download can open in the same reader when the server is unreachable. **Retry online** rechecks the session.

## Updates and recovery

- Keep the generated root worker, index, logo and hashed assets together. Retain earlier hashed files for open tabs. Check that the worker returns JavaScript with revalidation and that a missing asset returns 404. A proxy that rewrites the build can break integrity checks.
- A complete new worker waits for all controlled tabs to close. Save edits, close all site tabs and reopen. A failed installation leaves the active version in place.
- Online, choose **Repair** to replace missing files. If a version is no longer served, use **Disable**, close all site tabs, reopen and enable again. This only removes the ScriptKata startup registration and its caches.
- If startup is broken, open `/index.html` online to bypass navigation fallback. If necessary, use browser developer tools to unregister only the root `/offline-worker.js` and remove only caches named `scriptkata-startup-` followed by 64 hexadecimal characters. Close all tabs for this origin. Avoid clearing all site data.
- For an authorized server rollback restore the previous complete build including its matching worker. For a pre-feature build first disable the feature on each profile or retain a retirement worker at the same URL that unregisters itself and removes only the named caches. Removing the file alone is insufficient.

## Device checklist

1. Start without downloaded Bibles and use synthetic account data on an isolated origin. Check normal browsing with startup off. Enable, inspect the cache for the public index, logo and entry JS/CSS only, then close every tab or quit the Home Screen app.
2. Disconnect before reopening the root and a bookmarked Cell link separately. Check the local theme, readable text, keyboard focus and Retry. Confirm no account, setup prompt, reader content or workspace writes. Repeat in portrait, landscape and split view near 1024 px.
3. Reconnect and retry. Check the URL, correct account and position, continuous scrolling in both directions, selection, translation switching and notes. Repeat with an expired session and a different account.
4. Interrupt an update with two tabs open. Verify the old version still works and edits survive a temporary disconnect. Test repair, disable and rollback. Record OS, browser, timings, storage and failures separately for Safari on iPhone and iPad, Home Screen and desktop browsers.
5. Download an approved Bible and repeat the disconnected launch after quitting the browser. Check book selection, verse jumps, footnotes, continuous scrolling, device position, removal and interrupted updates.

## Phase 3 startup verification on 24 December 2026

Base `a3aae47`, Vite entry `index-D45I0jiW.js`, worker version `e405614f`. Headless browsers on Windows build 26300 used fresh profiles, loopback HTTP and the production files in isolated `backend/public`. The Express harness used the app's security and static middleware with synthetic APIs. It closed all site tabs and stopped the listener before opening each offline tab. Other browser tabs were blank. The browser process remained open. These are single samples including tab creation, with automated polling, not physical device measurements.

| Browser | Root at 1023 px | Cell at 1024 px | Stalled Codex at 840 px |
| --- | --- | --- | --- |
| Edge 159.0.4402.78 | 455 / 456 ms | 330 / 330 ms | 2344 / 7288 ms |
| Firefox 162.0.2 | 2395 / 4488 ms | 2402 / 4497 ms | 2350 / 7426 ms |

Each pair shows first observed dialog and enabled Retry. The root used custom light colors and Cell used Codex dark colors. First online samples through synthetic reader display counted 23 requests including 19 API requests in Edge and 25 including 20 in Firefox. No requests reached the stopped listener. Navigation and bootstrap failed as intended. The stalled server flushed HTML headers and a partial body. These trials counted three requests at the server, including one timed-out API request. Retry returned to Codex signed in. Both browsers showed Cell on a non-admin visit to the admin URL. No workspace appeared on cold failure.

Both browsers stored four entries totaling 3,958,468 body bytes. Repair restored an evicted logo and disabling left zero feature entries. Edge retained the previous build after a missing script, held eight entries (7,915,359 bytes) while tabs were open, activated the new build after closure and rolled back to four previous entries. Edge also exercised simulated storage denial, an insecure HTTP hostname mapped to loopback, keyboard retry and synthetic reader navigation. Quota failure was simulated in unit tests.

Still to verify on the chosen HTTPS origin are proxy behavior, real airplane mode, private browsing, physical touch and keyboard interactions, Safari and Home Screen. No production changes or actual edition data were needed.

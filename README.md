<p align="center">
  <picture>
    <source type="image/svg+xml" srcset="./brand/wordmark/applestrudel-auto.svg">
    <img alt="Applestrudel" width="384" src="https://raw.githubusercontent.com/fkhr79/node-red-contrib-alexa-remote2-applestrudel/09be26c780fcb9f87f29a186b8e3840200066daf/brand/wordmark/applestrudel-on-light-960.png">
  </picture>
</p>

<h1 align="center">node-red-contrib-alexa-remote2-applestrudel</h1>

<p align="center">
  <strong>Alexa nodes for Node-RED</strong><br>
  Control Echo devices, run routines and trigger flows with Alexa events.
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/node-red-contrib-alexa-remote2-applestrudel"><img alt="npm version" src="https://img.shields.io/npm/v/node-red-contrib-alexa-remote2-applestrudel.svg"></a>
  <a href="https://www.npmjs.com/package/node-red-contrib-alexa-remote2-applestrudel"><img alt="Total npm downloads" src="https://img.shields.io/npm/dt/node-red-contrib-alexa-remote2-applestrudel.svg"></a>
</p>

<p align="center">
  <a href="#installation"><strong>Install</strong></a>&nbsp;·
  <a href="#setup">Setup</a>&nbsp;·
  <a href="examples.md">Examples</a>&nbsp;·
  <a href="#troubleshooting">Help</a>
</p>

<details>
<summary>More guides and project links</summary>

- **Get started:** [Requirements](#requirements) · [Migration](#migration-from-older-packages) · [Sign-in methods](#choose-a-sign-in-method)
- **Reference:** [Available nodes](#available-nodes) · [Tips](#tips) · [Node-RED logs](#where-to-find-the-node-red-log) · [Support wiki](https://github.com/fkhr79/node-red-contrib-alexa-remote2-applestrudel/wiki)
- **Project:** [Changelog](CHANGELOG.md) · [Brand kit](brand/README.md) · [Before opening an issue](#before-opening-an-issue) · [Issues](https://github.com/fkhr79/node-red-contrib-alexa-remote2-applestrudel/issues)

</details>

> Forked from [cakebake/node-red-contrib-alexa-remote-cakebaked](https://github.com/cakebake/node-red-contrib-alexa-remote-cakebaked), originally forked from [586837r/node-red-contrib-alexa-remote2](https://github.com/586837r/node-red-contrib-alexa-remote2).

### Project Maintenance

As of December 13, 2026, this project is maintained by [@fkhr79](https://github.com/fkhr79).

**A special thank you to [@bbindreiter](https://github.com/bbindreiter)
for his dedication and many years of work on this project**,
and for trusting me to continue its development.

---

## Requirements

For a new installation, use **Node.js 24 LTS**, as [recommended by Node-RED](https://nodered.org/docs/faq/node-versions).

Already running Node-RED? [Check your Node-RED and Node.js versions](https://github.com/fkhr79/node-red-contrib-alexa-remote2-applestrudel/wiki/Versions-and-Logs#the-three-main-versions). Applestrudel’s own minimum is Node.js **16.0.0**, but your Node-RED version can require more:

- [Node-RED 5.x](https://nodered.org/blog/2026/06/09/version-5-0-released#nodejs-24) requires Node.js **22.9.0** or later.
- The [Node-RED 4.x package](https://github.com/node-red/node-red/blob/4.1.20/packages/node_modules/node-red/package.json) specifies Node.js **18.5.0** or later.

## Choose a Sign-in Method

In **Alexa Account → Auth Method**, choose how Node-RED signs in to Amazon:

| Method | When to use it |
| --- | --- |
| **Proxy** (default) | **Recommended for most users.** Node-RED gives you a temporary link to sign in to Amazon in your browser, including any verification steps. Set **File Path** to save the session for restarts. |
| **Cookie** | Only if you have a fresh Alexa cookie for this account. Enter just the cookie, not the contents of a **Proxy** file. Keep it private and replace it when it expires. Even a valid cookie may not be enough if Alexa needs to verify your device. |
| **Email & Password** (deprecated) | This older method submits your email and password directly. It can fail if Amazon asks for a verification code or a CAPTCHA. Choose **Proxy** instead. |

**Asked to sign in repeatedly after an update?** Older versions of Applestrudel could lose parts of a cookie during refresh or reuse outdated sign-in data. In the current version of Applestrudel, choose **Proxy**. To avoid overwriting your old file, enter the full path of a new file in a private folder under **File Path**. Click **Deploy**, then sign in again.

---

## Available Nodes

| Node | Description |
|------|-------------|
| **Alexa Account** | Configuration node — manages authentication and connection to Alexa |
| **Alexa Routine** | Trigger built-in actions: speak, play music, set volume, run sequences, execute routines, and more |
| **Alexa Echo** | Control and query Echo devices (volume, play/pause, next/previous, player info, device info, etc.) |
| **Alexa Event** | Listen to real-time push events from your Alexa devices (media state changes, notifications, etc.) |
| **Alexa Smarthome** | Query and control smart home devices connected to Alexa |
| **Alexa List** | Read and manage your Alexa Shopping and To-do lists |
| **Alexa Other** | Miscellaneous queries: music providers, notifications, activity, etc. |
| **Alexa Init** | Control account initialisation or diagnose missing push events |

---

## Installation

If you're switching from another Alexa package, [migrate first](#migration-from-older-packages).

For a **first install**, open **Menu → Manage palette → Install** in Node-RED. Search for `node-red-contrib-alexa-remote2-applestrudel` and click **Install**. When the Alexa nodes appear, go to [Setup](#setup).

## Migration from Older Packages

Check **Manage palette → Nodes** for `node-red-contrib-alexa-remote2` or `node-red-contrib-alexa-cakebaked`. They register the same node types as Applestrudel. Back up your Node-RED data, including flows, credentials and their encryption key, before replacing either package.

- **Unused package:** remove it from the **Nodes** tab, then [install Applestrudel](#installation).
- **Package in use:** the editor prevents removal. **Keep your flows.** If you manage packages with npm, stop Node-RED. In the [Node-RED user directory](https://nodered.org/docs/user-guide/runtime/adding-nodes) where you installed the old package, run `npm uninstall` followed by the old package name, then `npm install node-red-contrib-alexa-remote2-applestrudel`. Restart Node-RED. On managed systems, use the platform's package replacement procedure instead.

Check for missing node types, review the **Account** settings and test one flow.

## Setup

### Connect your account

Open a new **Alexa Routine** node and click the edit button next to **Account**. Choose your [sign-in method](#choose-a-sign-in-method). The steps below use **Proxy**. If you choose **Cookie**, enter your cookie instead of filling in the proxy fields.

| Account field | What to enter |
| --- | --- |
| **This IP** | The Node-RED host address your **browser** can reach, without `http://` or a port. The default `localhost` points to the browser's own machine. |
| **Port** | A free TCP port for the sign-in proxy (default `3456`). This is separate from the Node-RED editor port. |
| **File Path** | Blank by default. To save your session, give each account its own private **file**, e.g. `alexa-auth.json`, in an existing, writable, persistent directory. Enter the full path, not just the directory. |
| **Auto Init** / **Refresh** | Leave **Auto Init** on to connect at startup. **Refresh** sets how often to try reconnecting (default `3` days), not how long you stay signed in. |
| **Events** / **Auto Query Activities** | **Events** defaults to **On**. Enable **Auto Query Activities** (default **Off**) only for **Device Activity**; it makes extra requests. |

### Regional settings

Choose the Amazon marketplace linked to your Alexa account, which may differ from where you live.

- **Service Host** — the initial server Applestrudel uses to communicate with Alexa.
- **Page** — the Amazon marketplace associated with your account.
- **Language** — the language used for Alexa requests.

Enter both **Service Host** and **Page** without `https://`. Where multiple values are listed, choose only one. Start with the first service host unless you have a reason to use the alternative.

| Region | Service Host | Page | Language |
|---|---|---|---|
| United States | `pitangui.amazon.com`<br>`alexa.amazon.com` ¹ | `amazon.com` | `en-US` |
| United Kingdom | `alexa.amazon.co.uk` | `amazon.co.uk` | `en-GB` |
| Germany | `layla.amazon.de`<br>`alexa.amazon.de` ¹ | `amazon.de` | `de-DE` |
| France | `layla.amazon.de`<br>`alexa.amazon.fr` ¹ | `amazon.fr` | `fr-FR` |
| Italy | `alexa.amazon.it` | `amazon.it` | `it-IT` |
| Australia | `alexa.amazon.com.au` | `amazon.com.au` | `en-AU` |
| Spain | `alexa.amazon.es` | `amazon.es` | `es-ES` |
| Brazil | `alexa.amazon.com.br` | `amazon.com.br` | `pt-BR` |
| Canada | `alexa.amazon.ca` ¹ | `amazon.ca` | `en-CA` or `fr-CA` |
| India | `alexa.amazon.in` ¹ | `amazon.in` | `en-IN` or `hi-IN` |
| Japan | `alexa.amazon.co.jp` ¹ | `amazon.co.jp` | `ja-JP` |
| Mexico | `alexa.amazon.com.mx` ¹ | `amazon.com.mx` | `es-MX` |
| Netherlands | `alexa.amazon.nl` ¹ | `amazon.nl` | `en-GB` or `de-DE` |

¹ These service hosts were identified in the Alexa Android app and confirmed to be reachable via HTTPS. Their functionality with authenticated Applestrudel accounts has not yet been verified. Language codes are suggestions, not mandatory settings.

New Alexa Account nodes are preconfigured with US settings, regardless of your location. Choose the settings that match the Amazon marketplace linked to your Alexa account. If your existing configuration works, there is no need to change it.

**Automatic server selection**

These settings are starting values. Amazon can direct your account to a different server after sign-in. If the log says `amazonPage corrected`, Applestrudel is using the marketplace from your saved sign-in data instead of **Page**.

Leave **Push Dispatch Host** blank for automatic selection. The push connection opens `GET /v20160207/directives` on the saved Alexa Voice Service (AVS) endpoint or, if none is usable, `avs-alexa-13-na.amazon.com`. The regional `bobDispatchUrl` from `/api/endpoints` does not select this channel. An explicit **Push Dispatch Host** pins the destination and disables automatic changes.

A valid `System.SetEndpoint` on the open channel or in a completed `SynchronizeState` response can change that destination. Applestrudel keeps only the validated HTTPS host and port with the registration. It closes the old connection, opens a new one and sends `SynchronizeState` there before reporting push readiness. This does not move or repeat the capability PUT.

> **Help improve this list:** If you successfully use one of the service hosts marked with ¹, please share your regional settings and whether device discovery and real-time events work in a [GitHub issue](https://github.com/fkhr79/node-red-contrib-alexa-remote2-applestrudel/issues).

### Sign in

Click **Add**, **Done**, then **Deploy**. With **Proxy**, open the URL shown under the Alexa node when prompted and sign in to Amazon. Use this HTTP link only on a trusted network. Never expose the proxy to the internet. Wait for `ready`.

### Try one Echo

1. Reopen **Alexa Routine**. Choose **Speak → Regular**, enter `Hello World!` in **Text** and select **one Echo** under **Devices**.
2. Connect an **Inject** node to **Alexa Routine** and **Deploy**.
3. Click the Inject button. You should hear “Hello World!” on the selected Echo.

## Troubleshooting

Start with the message under your Alexa node or in its edit window. [Check the Node-RED log](#where-to-find-the-node-red-log) for warnings at the same time. The wording can vary by version.

To run an **Alexa Init** action, select the same **Account** and choose the action under **Option**. Connect an **Inject** node to **Alexa Init**, click **Deploy**, then click the Inject button once. Leave the output unconnected for sign-in actions: it can contain private sign-in data.

<details>
<summary>Which servers does my Alexa account actually use?</summary>

Select **Regional Diagnostics** on a separate **Alexa Init** node for the same account. Connect only this diagnostic output to **Debug** and inject a timestamp. This reads existing observations without signing in, reconnecting or making extra requests.

| In `msg.payload` | What it tells you |
|---|---|
| `configured` | Your Service Host, Page, Language and optional Push Dispatch Host. A blank push setting (`null`) means automatic selection. |
| `detected.amazonPage` | The marketplace in the sign-in data, which may have been saved earlier. |
| `detected.websiteApiHost` | The server Amazon assigned for API requests. This alone does not prove that a device query worked. |
| `detected.serviceHost` | The server that answered the latest device query with a successful HTTP response and a device list. An empty list counts. |
| `detected.pushHost` | The server that accepted the current push stream with HTTP 200. This alone does not prove that events arrive. |

Check `verification.deviceQuery`, `pushConnection` and `pushEvents` separately. `passed` means the corresponding response or event was observed. `unseen` means there is no evidence yet, not that the region is wrong. `pending` means a response is outstanding, `failed` means the attempt failed and `disconnected` means the stream ended. With **Events** off, both push checks show `disabled`.

To check delivery, read `verification.volumeEvents`, change the volume on an Echo and inject again. An increase shows that the account received a volume event, not which device sent it. The counter starts again on each new stream. A ping does not count.

Missing values are `null`. Unrecognized hosts, marketplaces and languages are shown as `other` instead of echoing arbitrary text. The snapshot contains no input fields, sign-in credentials, event contents or device IDs.

</details>

<details>
<summary>Why do I have to sign in again after a deploy or restart?</summary>

**Why this happens:** With **Proxy**, Node-RED tries to reuse your saved sign-in. The file may be missing or unreadable, or Amazon may no longer accept the saved sign-in.

**1. Check the file path.** Double-click the affected Alexa node, then click the edit button next to **Account**. If **Auth Method** is **Proxy**, a blank **File Path** means no file is saved. Enter the full path to a file in an existing private folder on the system running Node-RED.

- **Docker:** if you [keep `/data` in a volume](https://nodered.org/docs/getting-started/docker), enter `/data/alexa-auth.json`, not just `/data/`.
- **Home Assistant:** choose a folder the Node-RED app can write to and keep across updates. Add a filename such as `alexa-auth.json`.

**2. Search the [Node-RED log](#where-to-find-the-node-red-log).** Go to the time of the deploy, restart or sign-in. Look for lines containing `alexa-remote-account` followed by your account node’s **Name** or ID. In those lines, look for any of the terms below. If your log viewer has **Find**, search for one term at a time.

| Search for | What it means | What to do |
| --- | --- | --- |
| `EISDIR` | **File Path** points to a folder. | Add a filename after the folder name. |
| `EACCES` | Node-RED was denied access. | Choose a folder where Node-RED can create files. If the file exists, Node-RED must be able to read and update it. |
| `NO saved data` | No sign-in was loaded. This is normal the first time. | After a restart, check that the file is still where **File Path** points. |

**3. Check the result.** If you changed a setting, save the account and node, then click **Deploy**. Sign in if prompted. Check that the file exists without opening it. With **Auto Init** on and a valid saved session, the next start should show `ready` without another sign-in.

</details>

<details>
<summary>Why can't I open the sign-in page?</summary>

**Why this happens:** The sign-in page has its own address. Your browser may reach the Node-RED editor but not the sign-in page.

**No page?** On your phone, `localhost` means the phone itself. Set **This IP** to the address of the machine running Node-RED. Check that the firewall and Docker, if used, allow access to the proxy **Port**. Deploy the changes and open the new link while the node is waiting. You should see Amazon’s sign-in page.

**Page opens, then fails?** You reached the proxy. If the browser shows `ERR_SSL_PROTOCOL_ERROR`, check the regional settings and the log. Don’t disable browser security.

**Connection failed?** `Account initialisation failed.` means the node couldn’t finish connecting. It doesn’t tell you whether the password was wrong. Check the [Node-RED log](#where-to-find-the-node-red-log) for an earlier warning. If the node never reaches `ready`, [report the failing step](#before-opening-an-issue).

</details>

<details>
<summary>Why am I asked to sign in again after about 24 hours?</summary>

**Why this happens:** On startup, the Alexa library checks the age of your saved sign-in. If it can’t renew it, you may need to sign in again. There is no fixed daily sign-out.

- **Auto Init** connects at startup. **Alexa Init → Initialise** reconnects the same Proxy device, even if you have to sign in again. To keep that device across restarts, save the sign-in using **File Path**.
- **Refresh** sets a separate timer. **Alexa Init → Refresh Cookie** does the same job manually. Both require `ready`. With Proxy they request renewal even for a recent cookie, without starting a browser sign-in.
- **Fresh Authentication** creates a new virtual device with its own serial number and client ID. It ignores the incoming sign-in and the saved file. A successful connection can replace that file. To keep two independent devices, use separate Alexa Account nodes and different files. Two Init nodes connected to one account share its device.

Check whether Node-RED restarted or your flow triggered **Initialise**. In the log, `auto refreshing cookie...` means the timer ran.

**`Account refresh failed.`** The timer stops until the account reconnects. Run **Alexa Init → Initialise**, sign in if prompted and wait for `ready`. Scheduling **Refresh Cookie** every day won’t fix a failed sign-in.

</details>

<details>
<summary>Why does Alexa Event show “listening” but no Device Activity?</summary>

**Why this happens:** `listening` means the node is waiting. Volume changes arrive directly. Finding out what you asked Alexa takes an extra check that is off by default.

**During sign-in**, each **Alexa Event** node keeps the latest 64 matching events in memory. It reports overflow once and discards the oldest entries first. Output starts in arrival order when the account reaches `ready`, even if push setup is still in progress. A reset, failed sign-in or node closure discards pending events. A pending **Connect** is valid only for the stream that became ready.

Turn **Events** and **Auto Query Activities** on. Add two **Alexa Event** nodes for the same account. Set **Command** to **Volume Change** on one and **Device Activity** on the other, then **Deploy**.

Change the Echo’s volume, then ask it a question. Each received event briefly shows `event fired!`. If only volume works, events are arriving but the activity check may not have found a matching record.

With **Events** enabled, Node-RED logs `Push attempt` at info level when a connection attempt starts, even before `ready` or outside a diagnostic window. Each account node uses a random prefix and numbers attempts in order: `initial` for its first attempt, `retry` for the same push client and `replacement` for a new one. Sign-in and a token refresh after HTTP 403 do not count as attempts. A scheduled retry counts only when it starts.

`Push channel` records the selected server, the GET and its response, `SetEndpoint` decisions (GET or POST), readiness and closure. An accepted change is not a successful connection: match the next GET and its HTTP status to the new host. Only validated Amazon destinations are shown; other overrides appear as `other`.

During **Push Diagnostics**, `Push traffic` adds the method, destination, status, response type, body byte counts and timing for push token requests, the stream, capability requests and redirects, state POST and HTTP ping. Transport PING acknowledgements are separate. A background capability renewal has no stream ID. `Push summary` preserves the counters when observation ends. No headers, payloads, URL paths or query strings are recorded.

Use `request` to pair entries within a measurement. `sentBytes` counts body bytes submitted locally, `receivedBytes` counts body bytes read, including multipart framing. These are not wire sizes or proof of delivery. `attached` indicates an already open stream. `detached` means observation stopped before a terminal result; it is not an HTTP failure. Only `Push channel` and attempt/status notices continue outside the window.

**Still no events?** Add a separate **Alexa Init** node for the same account, select **Push Diagnostics** and connect only this diagnostic output to **Debug**. Other Init actions can return private sign-in data. The diagnostic option makes no extra requests and returns no message content, input fields or device IDs.

For each device capability response, the account logs the method and HTTP status at info level, even without **Push Diagnostics**. For example, `Capabilities PUT: HTTP 307` followed by `Capabilities PUT: HTTP 204` means the redirected PUT succeeded. A 307 or 308 preserves the current method and body. A 301, 302 or 303 switches to GET without the body.

With **Events** on, a new browser sign-in sends one `System.SynchronizeState` event on the open push connection after the final authenticated capability PUT returns HTTP 200 or 204. It describes the virtual phone, not an Echo: volume 50%, unmuted, no audio or speech playing, and a full-screen mobile window. A saved sign-in, a token renewal or an ordinary retry does not by itself trigger another state report.

`SynchronizeState POST: queued` means the request was submitted locally. A subsequent `HTTP` status describes the response, not whether push events arrive. A timeout after 10 seconds leaves the result unknown; the request is not retried. The account can reach `ready` independently. For a new browser sign-in, `connected` and `ws-connect` require the same open stream, the successful capability PUT and a complete 2xx response to the state POST. A ping cannot substitute for either response. Saved sign-ins and retries without a pending PUT or endpoint change still use the initial ping on the accepted stream.

Detailed sign-in and HTTP/2 traces appear in the Node-RED console only while **Push Diagnostics** is measuring that account. Stopping the measurement stops these traces, not the connection or the `Push attempt` log.

1. To capture setup, enable **Events**, turn off **Auto Init** and click **Deploy**. Inject the string `start` as `msg.payload` into **Push Diagnostics**. Wait for `armed`, then trigger **Initialise** on a separate **Alexa Init** node for the same account. A saved sign-in may skip registration (`unseen`). `connecting` waits for the stream; `running` means the stream is being observed, not that it has returned data. Starting when `ready` observes the existing stream only.
2. Inject a timestamp to read a baseline. Change the Echo's volume, wait 30 seconds and read again. Repeat with a voice request. Compare the changes, not just totals: the first block may be framing only. To check a later ping, stay in the same window for over three minutes after the first ping.
3. Inject `stop` to finish. Any other input except `start` reads the current or last result. Another `start` discards the previous window. The ten-minute limit includes waiting for sign-in. A push error before the stream opens ends the window with `setup-error`. A reset during sign-in, even while reading saved sign-in data, ends it with `reset`. An account refresh or error also ends the window. A disconnect preserves the last counts while waiting for a retry. An `account-error` can leave the connection open.

For `no-stream` or `not-ready`, wait for the connection and try again. `events-disabled` means **Events** is off, `busy` means another node is measuring this account and `unsupported` means the library cannot be observed safely.

| Compare | What the counts mean |
| --- | --- |
| `connectionAttempt` | Match this ID to `Push attempt` in the log. It identifies the start only and is `null` if no start was observed. Retries and replacements start new counters without extending the ten-minute window. |
| `pushHost`, `previousAttempts` | The current GET destination and snapshots of earlier attempts in this window. A destination does not imply a successful response. |
| `registrationAttempts`, `registrationHttpStatus`, `registrationRedirects`, `registrationFinalStatus` | Push registration attempts during setup. With **Events** on, a fresh browser sign-in waits for HTTP 200 on the push stream before sending device capabilities. The account can reach `ready` first. A token refresh can send its own request earlier. For the last attempt, compare the first status, number of 3xx responses and final non-redirect status. Missing codes are `null`. |
| `registrationResult` | `unseen` (e.g. reused sign-in or late start), `pending`, `error` (no final response), `rejected` or `http-ok` (direct 200 or 204). `redirected` means a follow-up request returned 200 or 204. Check the log for its method: a GET does not confirm the PUT. Neither a successful request nor an open stream proves event delivery. |
| `stateSync` | Latest state POST result on this stream, even if diagnostics started later: `unseen` (no report recorded), `queued` (submitted), `HTTP` with the final status, `result unknown` or `timeout, result unknown`. Check `commands` and the matching Event output separately. |
| `stateSyncSetEndpoint` | Did the `SynchronizeState` POST response contain a `System.SetEndpoint` directive? `unseen` (no POST recorded on this stream), `pending`, `present`, `absent` or `unknown` (error, incomplete, unsupported or over 64 KiB). This field reports presence, not whether the destination was accepted. After a switch it describes the new stream. |
| `fromSetup`, `streamSeen`, `httpStatus`, `firstDataMs` | Did observation start before this stream opened? Was a stream observed? The HTTP response code and time of the first data block (ms from `start`) are `null` if not observed. Starting late cannot recover setup. |
| `initialPing`, `pingCalls`, `pingsSent`, `pingAcks`, `pingErrors` | The initial ping is `unseen`, `pending`, `ack` or `error`. Totals include it: compare attempts, accepted sends, successful replies and reported failures. Two replies including an initial `ack` confirm a later ping. Pending replies may be lost on disconnect. Neither a reply nor `connected` proves event delivery. |
| `dataBytes`, `dataChunks` → `parserCalls` | Stream data can include framing and fragments. HTTP/2 pings do not count. A multipart boundary can send a truncated fragment to the parser. |
| `messages`, `invalidMessages` → `commands` | The first two counts distinguish valid outer JSON objects from invalid or truncated input passed to the parser. A valid object can yield several commands or none (`withoutCommand`). |
| `unexpectedResponses`, `pushErrors` | The first counts only explicit `unexpected-response` events, which may overlap other counts. Missing metadata can be skipped silently, even alongside a valid update. The second counts connection errors. |
| `rawEvents`, `volumeEvents`, `activityEvents` → corresponding `rawSends`, `volumeSends`, `activitySends` | The library emits events; each matching **Alexa Event** node sends its own output. No matching node means zero sends. For raw events the option is **All Events (raw data)**. |

Counters cover the observed part of each attempt, not a particular device. Activity lookups can complete on a later attempt. `autoQueryActivities` shows whether the extra activity check is enabled. Results can arrive later than the triggering command.

</details>

<details>
<summary>Why are devices missing or shown as ???</summary>

**Why this happens:** Each list shows devices that fit the task. A light won’t appear in a list of speakers. `???` means the editor can’t match the selection to an entry in the list.

Check the account and wait for `ready`. For speakers, try **Alexa Echo** or **Speak**. In **Alexa Smarthome**, **Query** lists devices you can read and **Action** lists devices you can control.

**Is there a warning?** The account can be `ready` even if one list didn’t load.

- **Alexa Routine** lists what’s missing, for example `Warning: Could not load smarthome appliances.` In **Alexa Smarthome**, look for `Loading appliances failed` followed by `Data unavailable`. For either message, search the Node-RED log for `Failed to load smarthome devices.`
- **`Could not load account data. Check the account and reopen this node.`** Make sure you selected the right account, deployed it and waited for `ready`. Then reopen the node.

**Retry a missing list:** While the account is `ready`, run **Alexa Init → Update Cached State** once. In **Alexa Routine** and **Alexa Other**, the warning for each list clears when that list loads successfully. Reopen the node and select the device again.

**`Account update failed.`** Reconnect with **Alexa Init → Initialise** and wait for `ready`. If the warning persists, include it in your [issue report](#before-opening-an-issue).

</details>

<details>
<summary>“Too many requests” — which commands have a five-minute limit?</summary>

**Why this happens:** Two steps in a flow can send the same request. `Too many request. Try again in 5 minutes.` means Applestrudel stopped a repeat **Alexa Smarthome** request before it reached Amazon.

- **Query:** asking about the same devices in the same order counts as a repeat, even for a different property. Request **All Properties** once and reuse the result.
- **Action:** the command and settings count too. For one light, **On → Off → On** can repeat the first **On**.

Wait **more than five minutes** after the last matching request that passed this check on the same account. The next one should pass. **Get** and unrelated commands aren’t covered. Amazon can set separate limits.

</details>

<details>
<summary>Why does Alexa sometimes announce “door open” after “door closed”?</summary>

**Why this happens:** By default, **Alexa Routine** retries a request once if Amazon rate-limits it or returns HTTP 503. A newer alert can play while the older one is waiting for its retry.

**Prefer a missed alert to an outdated one?** Open the **Alexa Routine** node that sends the alert, select **Disable automatic retries**, then click **Done** and **Deploy**. Other nodes using the same account keep their own settings.

Use a **Catch** node to handle failed requests. The setting prevents new retries of this kind. It doesn’t cancel retries that are already scheduled.

</details>

<details>
<summary>Why is the proxy port (default 3456) already in use or unavailable?</summary>

**Why this happens:** The sign-in page needs its own numbered connection, called a port. Applestrudel checks the port even when you have saved sign-in details.

Check **Alexa Account → Port** for the number. The default is `3456`.

- `Proxy port already in use.` means another program or sign-in is using that port. Older versions may say `port 3456 already in use`.
- `Proxy port unavailable.` means Node-RED couldn’t open the port for another reason. Check that Node-RED is allowed to use the selected port.

Finish any sign-in already in progress. If needed, choose a free **Port** that Node-RED can use. Use different ports for simultaneous sign-ins. With Docker, make sure each port is reachable on the host too. Deploy any changes and initialise the account again. You should see a sign-in link or `ready` instead of the error.

</details>

## Where to Find the Node-RED Log

[Find the Node-RED log for your installation](https://github.com/fkhr79/node-red-contrib-alexa-remote2-applestrudel/wiki/Node-RED-Logs). Choose the system running Node-RED, not the device you use to open the editor. If messages are missing, check the [logging settings](https://github.com/fkhr79/node-red-contrib-alexa-remote2-applestrudel/wiki/Logging-Settings).

## Before Opening an Issue

Search [existing issues](https://github.com/fkhr79/node-red-contrib-alexa-remote2-applestrudel/issues) first. For a new issue, choose the form that fits:

- [Question](https://github.com/fkhr79/node-red-contrib-alexa-remote2-applestrudel/issues/new?template=Question.yml) — ask how to set up or use an Alexa node.
- [Bug](https://github.com/fkhr79/node-red-contrib-alexa-remote2-applestrudel/issues/new?template=Bug.yml) — report unexpected behaviour and tell us how to reproduce it.

**Already opened an issue?** Copy the [question checklist](Question.md) or [bug checklist](Bug.md) into a comment there and fill in only the missing details.

---

## Tips

- **Avoid excessive polling.** Prefer using the **Alexa Event** node to react to push notifications instead of polling for state changes.
- **Enable push events.** Set **Events** to **On** in **Alexa Account** to receive push events with **Alexa Event**. You don’t need a separate WebSocket node.
- **Multiple accounts** are supported. Use a separate **Alexa Account** node for each Amazon account. With **Proxy**, use a different **File Path** for each account and different **Port** values for simultaneous sign-ins.
- **Device groups** are supported and visible in device dropdowns. Empty speaker groups are hidden.

---

## Contributing

Contributions are welcome! Please open an issue or pull request on [GitHub](https://github.com/fkhr79/node-red-contrib-alexa-remote2-applestrudel).

---

## License

[MIT](LICENSE)

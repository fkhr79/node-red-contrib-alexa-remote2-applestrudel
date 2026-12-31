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
  <a href="#upgrading-from-512">Upgrade</a>&nbsp;·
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

**Applestrudel 6.0.0 (unreleased) requires Node.js 22.19.0 or later.** For a new installation, use **Node.js 24 LTS**, as [recommended by Node-RED](https://nodered.org/docs/faq/node-versions).

Applestrudel 5.1.2 requires Node.js 16.0.0 or later. [Node-RED 4.1.20](https://github.com/node-red/node-red/blob/4.1.20/packages/node_modules/node-red/package.json) requires at least 18.5.0 and [Node-RED 5.x](https://nodered.org/blog/2026/06/09/version-5-0-released#nodejs-24) requires 22.9.0 or later. **Node-RED can start successfully even if its Node.js version is too old for Applestrudel 6.**

Check `Node.js` and `Node-RED version` in the latest [Node-RED startup log](#where-to-find-the-node-red-log). A terminal on the host may use a different Node.js version.

- **Docker:** check the Node-RED container logs. The image tag alone may not tell you the exact Node.js version.
- **Home Assistant:** open **Settings → Apps → Node-RED → Logs** (formerly **Add-ons**), not the Home Assistant Core log.

If the Palette Manager says `Install failed`, check the log for `EBADENGINE`. The Palette Manager uses npm’s `--engine-strict` check by default. It rejects 6.0.0 even on Node.js **22.18.0**. [Check the versions](https://github.com/fkhr79/node-red-contrib-alexa-remote2-applestrudel/wiki/Versions-and-Logs#the-three-main-versions) and update the runtime rather than forcing the installation.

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

[Check the Node.js requirements](#requirements) first. Already using Applestrudel? [Upgrade from 5.1.2](#upgrading-from-512). If you're switching from another Alexa package, [migrate first](#migration-from-older-packages).

For a **first install**, open **Menu → Manage palette → Install** in Node-RED. Search for `node-red-contrib-alexa-remote2-applestrudel` and click **Install**. When the Alexa nodes appear, go to [Setup](#setup).

## Upgrading from 5.1.2

You can prepare now. Wait for the 6.0.0 release before step 4.

On managed systems, check the platform’s restore procedure **before upgrading**. For example, the [Home Assistant Node-RED app 22.2.2](https://github.com/hassio-addons/app-node-red/blob/v22.2.2/node-red/config.yaml) excludes `node_modules` from its backup. Verify that a restore brings back the right package versions before relying on it.

1. **Back up 5.1.2.** Record the working versions and stop Node-RED. Save the entire `User directory` shown in the startup log, including hidden files, flows, credentials, settings, package files and installed modules. Keep the matching runtime or image. Store the backup securely, including any external projects, credential encryption key and Alexa session file. A flow export alone is not enough.
2. **Update the runtime if needed.** Use Node.js **22.19.0 or later**, or a Docker image or Home Assistant app that includes it. Keep the existing data volume. Some nodes may [need rebuilding](https://nodered.org/docs/faq/node-versions#upgrading-nodejs) after a Node.js change. Start Node-RED and recheck the [startup log](#where-to-find-the-node-red-log).
3. **Verify 5.1.2 first.** Confirm that **Menu → Manage palette → Nodes** shows 5.1.2. Check the account status and run a familiar flow. If anything fails, stop here.

   - Review the [changes to error handling](CHANGELOG.md). In 5.1.2, a failed Alexa request with an empty response body could still produce a message with `msg.payload` set to `null` or `undefined`. In 6.0.0, these errors go to **Catch** instead. Check any flow that treats a message on the normal output as confirmation.
   - **Immediately before step 4**, check that your backup matches the working installation. If the runtime, flows, settings or other files have changed, repeat step 1 with a separate backup, then restart Node-RED.

4. **Update Applestrudel in place.** Use **Manage palette → Nodes** to update `node-red-contrib-alexa-remote2-applestrudel` to 6.0.0. Do not remove the nodes from your flows.
5. **Restart Node-RED.** Check the installed version, look for missing node types or errors, and repeat the same flow. If you use events, check that one change triggers your automation only once.

### Rolling back

Stop Node-RED and keep the upgraded profile separate. Restore the complete working 5.1.2 backup into an **empty** user directory with its matching runtime and external files. Start only the restored instance. Confirm that the palette shows **5.1.2**, check the account and run the same flow. Reinstalling the old package alone does not restore your flows or settings.

**Test coverage:** On Linux x64, we replaced the published 5.1.2 package with a development build, restarted Node-RED and restored a full profile copy. The offline test passed with Node-RED **4.1.20** and **5.0.12**, each on Node.js **22.19.0** and **24.24.0**. Both packages still reported 5.1.2. The [release tests](https://github.com/fkhr79/node-red-contrib-alexa-remote2-applestrudel/issues/279) for the actual Palette Manager upgrade, Docker images, Home Assistant and ARM are still pending. The offline test does not check Amazon sign-in.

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

Leave **Push Dispatch Host** blank to enable automatic selection of the push server.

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

**Why this happens:** When reconnecting, the Alexa library checks whether your saved sign-in details are at least a day old. If it can’t renew them, you may need to sign in again. There is no fixed daily sign-out.

- **Auto Init** connects at startup. If it’s off, use **Alexa Init → Initialise** to connect using saved details if available.
- **Refresh** sets a separate timer. **Alexa Init → Refresh Cookie** does the same job manually. Both require `ready` and try to reconnect using the current proxy session first.

Check whether Node-RED restarted or your flow triggered **Initialise**. In the log, `auto refreshing cookie...` means the timer ran.

**`Account refresh failed.`** The timer stops until the account reconnects. Run **Alexa Init → Initialise**, sign in if prompted and wait for `ready`. Scheduling **Refresh Cookie** every day won’t fix a failed sign-in.

</details>

<details>
<summary>Why does Alexa Event show “listening” but no Device Activity?</summary>

**Why this happens:** `listening` means the node is waiting. Volume changes arrive directly. Finding out what you asked Alexa takes an extra check that is off by default.

Turn **Events** and **Auto Query Activities** on. Add two **Alexa Event** nodes for the same account. Set **Command** to **Volume Change** on one and **Device Activity** on the other, then **Deploy**.

Change the Echo’s volume, then ask it a question. Each received event briefly shows `event fired!`. If only volume works, events are arriving but the activity check may not have found a matching record.

With **Events** enabled, Node-RED logs `Push attempt` at info level when a connection attempt starts, even before `ready` or outside a diagnostic window. Each account node uses a random prefix and numbers attempts in order: `initial` for its first attempt, `retry` for the same push client and `replacement` for a new one. Sign-in and a token refresh after HTTP 403 do not count as attempts. A scheduled retry counts only when it starts.

**Still no events?** Add a separate **Alexa Init** node for the same account, select **Push Diagnostics** and connect only this diagnostic output to **Debug**. Other Init actions can return private sign-in data. The diagnostic option makes no extra requests and returns no message content, input fields or device IDs.

1. To capture setup, enable **Events**, turn off **Auto Init** and click **Deploy**. Inject the string `start` as `msg.payload` into **Push Diagnostics**. Wait for `armed`, then trigger **Initialise** on a separate **Alexa Init** node for the same account. A saved sign-in may skip registration (`unseen`). `connecting` waits for the stream; `running` means the stream is being observed, not that it has returned data. Starting when `ready` observes the existing stream only.
2. Inject a timestamp to read a baseline. Change the Echo's volume, wait 30 seconds and read again. Repeat with a voice request. Compare the changes, not just totals: the first block may be framing only. To check a later ping, stay in the same window for over three minutes after the first ping.
3. Inject `stop` to finish. Any other input except `start` reads the current or last result. Another `start` discards the previous window. The ten-minute limit includes waiting for sign-in. A push error before the stream opens ends the window with `setup-error`. A reset during sign-in, even while reading saved sign-in data, ends it with `reset`. Disconnects, account refreshes and account errors also end the window. An `account-error` can leave the connection open.

For `no-stream` or `not-ready`, wait for the connection and try again. `events-disabled` means **Events** is off, `busy` means another node is measuring this account and `unsupported` means the library cannot be observed safely.

| Compare | What the counts mean |
| --- | --- |
| `connectionAttempt` | Match this ID to `Push attempt` in the log. It identifies the start only and is `null` if no start was observed. A retry or replacement ends the previous window. |
| `registrationAttempts`, `registrationHttpStatus`, `registrationRedirects`, `registrationFinalStatus` | Number of push registration attempts observed during sign-in; for the last attempt, the first status, number of 3xx responses and final non-redirect status. Missing codes are `null`. |
| `registrationResult` | `unseen` (e.g. reused sign-in or late start), `pending`, `error` (no final response), `rejected` or `http-ok` (direct 200 or 204). `redirected` means a follow-up GET returned 200 or 204, not the original PUT. Neither a successful request nor an open stream proves event delivery. |
| `fromSetup`, `streamSeen`, `httpStatus`, `firstDataMs` | Was the window armed before sign-in? Was a stream observed? The HTTP response code and time of the first data block (ms from `start`) are `null` if not observed. Starting late cannot recover setup. |
| `initialPing`, `pingCalls`, `pingsSent`, `pingAcks`, `pingErrors` | The initial ping is `unseen`, `pending`, `ack` or `error`. Totals include it: compare attempts, accepted sends, successful replies and reported failures. Two replies including an initial `ack` confirm a later ping. Pending replies may be lost on disconnect. Neither a reply nor `connected` proves event delivery. |
| `dataChunks` → `parserCalls` | Stream data can include framing and fragments. HTTP/2 pings do not count. A multipart boundary can send a truncated fragment to the parser. |
| `messages`, `invalidMessages` → `commands` | The first two counts distinguish valid outer JSON objects from invalid or truncated input passed to the parser. A valid object can yield several commands or none (`withoutCommand`). |
| `unexpectedResponses`, `pushErrors` | The first counts only explicit `unexpected-response` events, which may overlap other counts. Missing metadata can be skipped silently, even alongside a valid update. The second counts connection errors. |
| `rawEvents`, `volumeEvents`, `activityEvents` → corresponding `rawSends`, `volumeSends`, `activitySends` | The library emits events; each matching **Alexa Event** node sends its own output. No matching node means zero sends. For raw events the option is **All Events (raw data)**. |

`connected` shows the state reported by the library. Counts cover the entire account during the window, not a particular attempt, device or request. A retry reuses the push client, so late signals from the previous attempt can affect both the state and the counts. `autoQueryActivities` shows whether the extra activity check is enabled. Results can arrive later than the triggering command.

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

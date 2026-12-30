Connects, updates or disconnects the Alexa account shared by the selected nodes.

### Inputs

Each message triggers the selected **Option**. A simple Inject is enough for most actions.

- **Initialise** with **Proxy**: a previous sign-in result containing `loginCookie` in `msg.payload` takes precedence over **File Path**.
- **Push Diagnostics**: send the string `start` in `msg.payload` to begin or `stop` to finish. Any other value, such as a timestamp, reads the current or last result.

### Outputs

- **Initialise**, **Fresh Authentication** and **Refresh Cookie** can return private sign-in data in `msg.payload`. Leave the output disconnected unless needed. Never send it to Debug or a log.
- **Update Cached State** and **Reset** send a message with `msg.payload` set to `undefined`, not the original payload or a list of devices.
- **Interval Info** returns `msg.payload.message` plus `start` and `end` (Unix time in milliseconds) and `interval` (duration in milliseconds). These are calculated values, not proof of an active timer.
- **Regional Diagnostics** returns a fresh `msg.payload` with the account settings (`configured`), observed servers (`detected`) and results (`verification`). No input fields are forwarded.
- **Push Diagnostics** returns a new `msg.payload` with the status and available measurements, without input fields, message content or device IDs. Use a separate Alexa Init node for this option and connect only its output to Debug.

### Details

- **Initialise** starts or reconnects the account. Proxy reuses the saved device, even if Amazon asks you to sign in again. Follow the link if prompted and wait for `ready`. Use a separate Alexa Account and **File Path** for each installation. Init nodes using the same account share one device.
- **Fresh Authentication** creates a new Proxy device (serial number and client ID). It ignores the incoming result and the saved file. A successful sign-in can replace that file. To keep it, change **File Path** first. Other methods still use the configured credentials.
- **Refresh Cookie** requires `ready`. Proxy renews the current session without opening the sign-in page or changing the device. Success restarts the refresh interval. After failure use **Initialise**, not another refresh.
- **Update Cached State** requires `ready`. It reloads data such as devices, notifications and routines without a new sign-in. On success the original refresh schedule resumes. To read devices, use Alexa Echo → Get → Device.
- **Reset** stops the session, event subscriptions and automatic refresh for all nodes using the account. It does not delete the Proxy file. Use **Initialise** to reconnect.
- **Interval Info** only reports timing. Use it while a refresh is scheduled, not to check account health.

#### Regional Diagnostics

Connect a separate Alexa Init node to Debug and inject a timestamp. This reads existing observations only. It never signs in, reconnects or sends a request.

- Compare `configured` with `detected.amazonPage` from the sign-in data and `detected.websiteApiHost` from Amazon's server assignment. Only a successful HTTP response with a device list confirms `detected.serviceHost`.
- With **Events** on, HTTP 200 confirms `detected.pushHost`. A decoded command on that stream confirms event delivery. Compare `verification.volumeEvents` before and after changing an Echo's volume. This account-wide count restarts on each new stream.
- `verification.deviceQuery`, `pushConnection` and `pushEvents` report separate results. `unseen` is not a failure. `disabled` means **Events** is off. Missing values are `null`; unrecognized settings and hosts appear as `other`.

#### Push Diagnostics

Enable **Events** in Alexa Account. The diagnostic node makes no requests and does not sign in or reconnect.

1. To observe setup, turn off **Auto Init** and send `start` before sign-in. At `armed`, trigger **Initialise** on a separate node for the same account. `connecting` waits for the stream; `running` means observation has begun. Starting at `ready` observes the existing stream without recovering earlier data.
2. Inject a timestamp, change the Echo's volume and read again after 30 seconds. Compare the changes. To check a later ping, wait over three minutes after the first ping.
3. Send `stop` for final counts. Only one node can measure per account. Another `start` on that node replaces the window. The ten minutes include the wait for sign-in. **Reset** ends the window during sign-in or while connected. A retry, move or push client replacement keeps the original deadline. An account refresh or account error ends the window. A push error before the stream opens gives `setup-error`. An `account-error` need not mean a disconnect.

With **Events** on, the Node-RED log records each `Push attempt` even outside a measurement: `initial` for the first start, `retry` for the same push client or `replacement` for a new one. `connectionAttempt` matches the logged ID or is `null` if unknown. It identifies a start, not a successful connection. The latest attempt has its own counters, `pushHost` and `dataBytes`. `previousAttempts` holds earlier snapshots.

`Push channel` records the selected server, the GET and its response, `SetEndpoint` decisions (GET or POST), readiness and closure. An accepted change is not a successful connection: match the next GET and its HTTP status to the new host. Only validated Amazon destinations are shown; other overrides appear as `other`.

During **Push Diagnostics**, `Push traffic` adds the method, destination, status, response type, body byte counts and timing for push token requests, the stream, capability requests and redirects, state POST and HTTP ping. Transport PING acknowledgements are separate. A background capability renewal has no stream ID. `Push summary` preserves the counters when observation ends. No headers, payloads, URL paths or query strings are recorded.

- `connected` is push readiness, separate from account `ready`. For a new browser sign-in it requires an open stream, a successful authenticated capability PUT and a completed 2xx response to `System.SynchronizeState`. `stateSync` shows the latest POST result for this stream or `unseen` if none was recorded. A ping alone cannot complete this sign-in. Saved sign-ins and retries without a pending PUT or endpoint change keep the initial ping check. Check `commands` and the matching Event output for delivery.
- `stateSyncSetEndpoint` reports whether the POST response contained `System.SetEndpoint`: `present`, `absent` or `unknown` (could not determine). `unseen` means no POST was recorded on this stream; `pending` means it is still in progress. Presence alone does not confirm a switch. After a switch this field describes the new stream.
- `registrationAttempts` counts observed registrations. With **Events** on, a fresh browser sign-in waits for HTTP 200 on the push stream before sending device capabilities. The account can reach `ready` first. A token refresh can send its own request earlier. For the last one, compare `registrationHttpStatus`, `registrationRedirects` and `registrationFinalStatus`. `registrationResult` distinguishes a direct 200 or 204 (`http-ok`) from 200 or 204 after a redirect (`redirected`). The account logs the method and HTTP status of each capability response even outside diagnostics. A 307 or 308 keeps the method and body; a 301, 302 or 303 switches to GET. A reused sign-in or a late start can leave it `unseen`.
- `fromSetup` means observation started before this stream opened. `streamSeen` indicates an observed stream. `httpStatus` and `firstDataMs` (milliseconds from `start` to the first block) are `null` if not observed.
- `pingCalls`, `pingsSent`, `pingAcks` and `pingErrors` count attempts, accepted sends, replies and errors, including the first ping if observed (`initialPing`). Neither a reply nor an open stream proves event delivery.
- `dataChunks` includes framing, not pings. Compare `parserCalls`, valid `messages`, `invalidMessages` and decoded `commands`. A valid message may yield no command (`withoutCommand`). `unexpectedResponses` counts only explicit warnings; `pushErrors` counts push errors.
- Compare `rawEvents`, `volumeEvents` and `activityEvents` with `rawSends`, `volumeSends` and `activitySends`. Each matching Alexa Event node counts its own sends.

### References

- [Applestrudel on npm](https://www.npmjs.com/package/node-red-contrib-alexa-remote2-applestrudel)
- [Applestrudel on GitHub](https://github.com/fkhr79/node-red-contrib-alexa-remote2-applestrudel)

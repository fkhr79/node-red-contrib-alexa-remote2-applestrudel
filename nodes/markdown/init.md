Use **Alexa Init** to control the selected account. Turn off **Auto Init** only if you want to start the account manually.

- **Initialise** connects the account using saved sign-in data if available.
- **Fresh Authentication** skips reading the saved Proxy file. A successful sign-in can still overwrite that file. Choose a new **File Path** first to keep the old one.
- **Refresh Cookie** tries to reconnect an account that is already `ready`. If the connection has failed, use **Initialise** instead.
- **Update Cached State** reloads account data, such as the device list, while the account is `ready`.
- **Push Diagnostics** observes push setup or an existing stream. It is off by default and makes no requests.

---

### **Inputs**

With **Proxy** and **Initialise**, you can supply a previous sign-in result in `msg.payload` instead of using a file.

For **Push Diagnostics**, enable **Events** and send `start` in `msg.payload`. Before manual sign-in, `armed` waits for you to initialise the account separately. `connecting` waits for the stream. `running` means the stream is being observed. Starting when `ready` joins the existing stream without recovering earlier data.

Send a timestamp to read a baseline, change the volume and read again after 30 seconds. Wait over three minutes after the first ping to check the next one. Send `stop` for final counts. Another `start` replaces the window. Any other input reads the current or last result.

One node can measure per account. The ten-minute limit includes waiting for sign-in. A push error before the stream opens ends the window with `setup-error`. A reset during sign-in, even while reading saved sign-in data, ends it with `reset`. Disconnects, account refreshes and account errors also end the window. An `account-error` does not necessarily mean a disconnect.

---

### **Outputs**

Only **Push Diagnostics** is intended for a Debug node. Use a dedicated node for this option. Other actions can return private sign-in data; never send those outputs to a Debug node or a log.

Diagnostics returns a new `msg.payload` with a status and, when measured, elapsed time, connection and activity settings, and counts. It contains no input fields, message content or device IDs.

- `connectionAttempt` matches the `Push attempt` ID in the Node-RED runtime log, or is `null` if not observed. With **Events** on, the log records starts only (`initial`, `retry` and `replacement`), even outside the window.
- `connected` shows the state reported by the library. Counts cover the window, not a single attempt. A retry reuses the push client, so late signals from the previous attempt can affect both the state and the counts.
- `registrationAttempts` counts observed push registration attempts during sign-in. For the last attempt, `registrationHttpStatus` is the first response, `registrationRedirects` counts 3xx responses and `registrationFinalStatus` is the final non-redirect response. Missing codes are `null`.
- `registrationResult` is `unseen` (including a reused sign-in or late start), `pending`, `error` (no final response), `rejected` or `http-ok` (direct HTTP 200 or 204). `redirected` means only a follow-up GET returned 200 or 204. Neither an open stream nor a successful request proves event delivery.
- `fromSetup` indicates a start before sign-in. `streamSeen` indicates a stream was observed. `httpStatus` and `firstDataMs` (ms from `start` to the first block) are `null` if not observed.
- `initialPing` is `unseen`, `pending`, `ack` or `error`. The totals `pingCalls`, `pingsSent`, `pingAcks` and `pingErrors` include the initial ping if observed. Compare attempts, accepted sends, successful replies and reported failures. Neither a reply nor `connected` proves event delivery.
- `dataChunks` counts stream data, including framing, not HTTP/2 pings. `parserCalls` includes valid outer JSON objects (`messages`) and malformed or truncated input (`invalidMessages`).
- `withoutCommand` counts valid objects that yielded no command. `commands` counts decoded commands. `unexpectedResponses` counts only explicit warning events; missing metadata may be skipped silently.
- Compare `rawEvents`, `volumeEvents` and `activityEvents` with the matching `rawSends`, `volumeSends` and `activitySends`. Each matching Alexa Event node counts its own sends.

---

### **Info**

This example stores the **Initialise** result in flow context for later use. Other nodes in the same flow can read it. Use it only in a trusted flow and check the Inject schedule before deploying.

```
[{"id":"bf44407a.c20d4","type":"alexa-remote-init","z":"c0bfc064.e8d26","name":"","account":"","option":"initialise","x":260,"y":2800,"wires":[["123e6678.5acbaa"]]},{"id":"c7f04444.fed188","type":"inject","z":"c0bfc064.e8d26","name":"","topic":"","payload":"alexa","payloadType":"flow","repeat":"","crontab":"00 12 * * 3,4,0","once":false,"onceDelay":0.1,"x":110,"y":2800,"wires":[["bf44407a.c20d4"]]},{"id":"123e6678.5acbaa","type":"change","z":"c0bfc064.e8d26","name":"","rules":[{"t":"set","p":"alexa","pt":"flow","to":"payload","tot":"msg"}],"action":"","property":"","from":"","to":"","reg":false,"x":420,"y":2800,"wires":[[]]}]
```

---

### **References**
 - [Applestrudel on npm](https://www.npmjs.com/package/node-red-contrib-alexa-remote2-applestrudel)
 - [Applestrudel on GitHub](https://github.com/fkhr79/node-red-contrib-alexa-remote2-applestrudel)
Shares a sign-in, device data and event connection across Alexa nodes.

### Setup

1. Open **Account** from an Alexa node. Choose **Proxy** and set **This IP** to the Node-RED host address reachable from the browser, without protocol or port. `localhost` means the browser’s own machine. Use a free **Port** (default `3456`). Make it reachable only from a trusted network, never from the internet.
2. Match **Service Host**, **Page** and **Language** to the Alexa marketplace. For example:
   - US: `pitangui.amazon.com`, `amazon.com`, `en-US`
   - UK: `alexa.amazon.co.uk`, `amazon.co.uk`, `en-GB`
   - Germany: `layla.amazon.de`, `amazon.de`, `de-DE`
3. To reuse a sign-in, give each account its own **File Path**, including the filename. Use a private, existing, writable folder that survives restarts. A full path avoids ambiguity. Leave blank to skip the file. Saved Proxy data can override **Page**.
4. Leave **Auto Init** on, save and deploy. If a link appears in the node status, open it and sign in. Wait for `ready`. With **Auto Init** off, trigger Alexa Init → **Initialise** manually instead.
5. To test, open Alexa Routine → **Speak** → **Regular**, enter a short text, select one Echo and connect Inject to Alexa Routine. Deploy and trigger Inject once.

### Settings

- **Refresh** schedules a reconnect after a successful connection. The value is in days (default `3`); `0` disables the timer. It does not guarantee a valid session. After failure, use Alexa Init → **Initialise**. **Reset** stops the timer but keeps the file.
- **Events** enables Alexa Event. Only **Device Activity** also needs **Auto Query Activities**, which requests voice history. Leave **Push Dispatch Host** blank to select the push server from **Page**.
- **Sync State** (experimental, default **Off**) requires **Events**. After a new browser sign-in and successful capability registration, it reports an idle virtual phone to Amazon once. It does not change Echo volume or confirm event delivery.
- **Language** applies to Alexa requests, not the editor. **"On" Keyword** connects the music search phrase to a multi-room group name, for example `on` or `auf`. Leave **User Agent** blank unless a specific client identifier is needed.
- **Cookie** takes a current Alexa cookie, not a Proxy file. Keep it private. See the [cookie guide](https://github.com/fkhr79/node-red-contrib-alexa-remote2-applestrudel/blob/master/get_cookie.md). **Email & Password** is deprecated. For repeated sign-in failures, use **Proxy** with a new **File Path**.

### References

- [Applestrudel on npm](https://www.npmjs.com/package/node-red-contrib-alexa-remote2-applestrudel)
- [Applestrudel on GitHub](https://github.com/fkhr79/node-red-contrib-alexa-remote2-applestrudel)

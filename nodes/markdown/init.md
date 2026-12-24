Connects, updates or disconnects the Alexa account shared by the selected nodes.

### Inputs

Each message triggers the selected **Option**. Only **Initialise** with **Proxy** reads `msg.payload`: a previous sign-in result containing `loginCookie` takes precedence over **File Path**. Otherwise a simple Inject is enough.

### Outputs

- **Initialise**, **Fresh Authentication** and **Refresh Cookie** can return private sign-in data in `msg.payload`. Leave the output disconnected unless needed. Never send it to Debug or a log.
- **Update Cached State** and **Reset** send a message with `msg.payload` set to `undefined`, not the original payload or a list of devices.
- **Interval Info** returns `msg.payload.message` plus `start` and `end` (Unix time in milliseconds) and `interval` (duration in milliseconds). These are calculated values, not proof of an active timer.

### Details

- **Initialise** starts or reconnects the account. To start manually, set **Auto Init** to **Off** in Alexa Account, connect Inject to Alexa Init and trigger it once. Follow the sign-in link if prompted and wait for `ready`.
- **Fresh Authentication** skips both the incoming result and the saved Proxy file. A successful sign-in can still replace the file. Set a different **File Path** first to keep the original. Other methods still use the configured credentials.
- **Refresh Cookie** requires `ready`. It reconnects, preferring current Proxy data over the file. Success restarts the refresh interval. After failure use **Initialise**, not another refresh.
- **Update Cached State** requires `ready`. It reloads data such as devices, notifications and routines without a new sign-in. On success the original refresh schedule resumes. To read devices, use Alexa Echo → Get → Device.
- **Reset** stops the session, event subscriptions and automatic refresh for all nodes using the account. It does not delete the Proxy file. Use **Initialise** to reconnect.
- **Interval Info** only reports timing. Use it while a refresh is scheduled, not to check account health.

### References

- [Applestrudel on npm](https://www.npmjs.com/package/node-red-contrib-alexa-remote2-applestrudel)
- [Applestrudel on GitHub](https://github.com/fkhr79/node-red-contrib-alexa-remote2-applestrudel)

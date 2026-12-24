Reads device states and controls smart home devices and groups through Alexa.

### Inputs

Choose an **Account** and wait for `ready`. Each message triggers the operation under **Select**.

For **Query** and **Action**, set **Appliance / Group** and **Property** or **Action** per row. Remove all rows to supply `msg.payload` as an array of objects, even for one item. Use a name (case-insensitive), `entityId` or, for devices, `applianceId` as `entity`. Prefer IDs if names repeat.

**Query** — read one value:

```json
[{"entity":"Desk lamp","property":"brightness"}]
```

Omit `property` or use `all` for **All Properties**. Other examples are `powerState` and `color`. Only `color` uses `format`: `hex` (e.g. `#ff0000`), `rgb` or `hsv` (arrays). Use `native` or omit `format` in the message to keep the original value.

**Action** — set `action` to a supported command and supply `value` if needed:

```json
[
  {"entity":"Desk lamp","action":"setBrightness","value":35},
  {"entity":"Heater","action":"setTargetTemperature","value":21,"scale":"celsius"}
]
```

- **Get** → **What**: **Devices**, **Groups**, **Entities** (routine targets) or **Definitions** (actions and parameters). **Simplified (cached)** returns the stored `Map` keyed by `entityId`.
- **Discover** starts a device search without a target.
- **Forget** removes entries from Alexa, not just the cache. For **Device** or **Group**, set **Name or Id**. **All Devices** targets every smart home device on the account without further confirmation.

### Outputs

- **Query**: `msg.topic` is the device name, `msg.id` its `applianceId` and `msg.payload` the value or an object of all reported properties. A missing property gives `undefined`.
- **Group query**: one result with `msg.type` set to `GROUP`, the group name in `msg.topic` and an array of member results in `msg.payload`. Subgroups and devices without a reply are skipped silently.
- **Action**: individual replies add fields such as `msg.entityId` and `msg.code` to the input message. Look there for confirmation, not in `msg.payload`.
- **Get**, **Discover** and **Forget** send the result in `msg.payload` on one output. **Forget** returns `{"success":true}` for HTTP 204. A `no body` error goes to **Catch** instead of the normal output.

**Outputs** routes **Query** and **Action** results in list order. One item on one output gives a single message without an extra array. With one output per item, results stay separate. Extra outputs stay silent.

If items outnumber outputs, the last output groups the remaining results. With three items and two outputs, output 1 gets the first result. Output 2 gets one message with results 2 and 3 as an array in `msg.payload`. With one output, all three share that array. The first reading is then `msg.payload[0].payload`.

**Errors:** an unknown target or invalid list stops the whole request. A missing individual reply raises a node error. Its output stays silent without shifting later results. Shared arrays omit missing replies and can be `[]`. The status counts results, e.g. `1/2 successful`.

### Details

- `turnOn` and `turnOff` need no `value`. Use numbers for `setBrightness`, `setPercentage` and `setTargetTemperature`. Only the last uses `scale`: `celsius` (default) or `fahrenheit`. For `lockAction` or `setLockState`, use a supported **Lock State**, e.g. `locked`.
- `setColor` accepts a name or six hex digits (`#FF0000` or `FF0000`). `setColorTemperature` accepts a temperature name, kelvin or a hex color. Prefix hex with `#` to distinguish it from kelvin. Names ignore case and punctuation. Hex and kelvin map to the closest available name.
- Within one list, repeated queries for a target share one read. Actions for the same ID share its last control reply.
- Avoid polling. Wait **more than five minutes** before repeating a request on the same account, even after a failed call. **Query** compares targets in order, not properties. **Action** also compares commands and settings. This limit excludes **Get**.
- **Query** lists readable targets, **Action** controllable ones. If devices are missing, run **Alexa Init → Update Cached State** on the same account and reopen the node.

### References

- [Applestrudel on npm](https://www.npmjs.com/package/node-red-contrib-alexa-remote2-applestrudel)
- [Applestrudel on GitHub](https://github.com/fkhr79/node-red-contrib-alexa-remote2-applestrudel)

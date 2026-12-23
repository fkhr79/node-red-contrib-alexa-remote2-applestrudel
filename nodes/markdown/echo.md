Reads Echo status and controls playback, Bluetooth and volume.

### Inputs

Choose an **Account** and wait for `ready`. Each input triggers the operation under **Select**. Fixed settings need no special payload. The list button next to **Device** switches between the list and an input such as `msg.device`.

Supply the exact serial number or a device name. Name matching ignores case and strips everything except A–Z, a–z and digits. If names look alike, use `serialNumber` from **Get → Device**.

### Outputs

On success, the result replaces `msg.payload`. Other fields such as `msg.topic` are preserved. For **Bluetooth** and **Delete**, HTTP 204 gives `{"success":true}`. An error such as `Alexa Echo → Bluetooth Pair: no body` goes to **Catch** instead of the normal output.

- **Get** returns one device’s data or, where available, a single array for **All Devices** (`ALEXA_ALL_DSN`).
- **Notifications** always returns an array of alarms, timers and reminders, possibly `[]`.
- **Media** and **Player Info** require one Echo. **Media** returns the full response; **Player Info** puts `playerInfo` directly in `msg.payload`.

### Details

- **Music command → Volume** sets playback volume. For example, set **Volume** to `msg.payload` and send the number `30`. **Alarm volume** controls a separate level. Both use numbers from `0` to `100`.
- **Shuffle**, **Repeat** and **Do not disturb** use **Enabled** (`true` or `false`). For **Get → Do Not Disturb** on one Echo, the current setting is in `msg.payload.enabled`.
- **TuneIn** plays a station by **Guide Id** with **Content Type** set to `station`.
- **Bluetooth**: select the Echo under **Device**. Under **Gadget**, select a paired accessory or enter its Bluetooth address. If the saved address is not in the list, the editor shows it as text. **Pair / Connect** and **Unpair** use this address. **Disconnect** still expects a string in **Gadget** but ends the Echo’s current connection regardless of that address.
- **Rename** changes the device name on the account. **Delete** requests deregistration without confirmation. Verify the serial number first.

### References

- [Applestrudel on npm](https://www.npmjs.com/package/node-red-contrib-alexa-remote2-applestrudel)
- [Applestrudel on GitHub](https://github.com/fkhr79/node-red-contrib-alexa-remote2-applestrudel)

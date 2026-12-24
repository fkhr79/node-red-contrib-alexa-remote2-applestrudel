Reads Alexa account data, adds list items and manages alarms, timers and reminders.

### Inputs

Choose an **Account** and wait for `ready`. Each input triggers the operation under **Select**. Fixed settings need no special payload. Fields such as **Count** and **Text** can read `msg.payload` instead.

For **Add Notification**, choose **Type** first. **Device** lists compatible devices and accepts an exact serial number or a name. If a list is missing, run **Alexa Init → Update Cached State** once and reopen the node.

### Outputs

The result replaces `msg.payload`. Other fields such as `msg.topic` are preserved. Errors go to **Catch** instead of the normal output.

- **Get → Notifications** returns one array across all devices. **Add Notification** and **Change Notification** return the created or updated entry. **Remove Notification** returns `{"success":true}` for HTTP 204. A `no body` error leaves the entry in the cache.
- **Check Authentication** returns `true` or `false` for the current session. It requires `ready` and does not sign in. A failed request can raise an error instead.

### Details

- **Get → Cards**: set **Count** to a number such as `2`, not the string `"2"`. For **Activities**, **Count** and **Offset** must be numbers, but alexa-remote2 9.0.0 ignores both. Filter the returned array in the flow. Keep voice history, contacts and conversations out of shared logs.
- **Get → List** reads **To-do** or **Shopping**. **Add List Item** creates a new entry from **Text** on every input. For a dynamic **List**, use `TASK` for **To-do** or `SHOPPING_ITEM` for **Shopping**.
- **Timer**: set **Label** to `Tea`, **Status** to **On** and **Countdown** to `msg.payload`. Sending the number `30` requests 30 seconds; `remainingTime` uses milliseconds.
- **Alarm** and **Reminder**: use a future **Date & Time**, for example `2030-05-01T07:30:00` in Node-RED’s local time. New entries use **Simple Alarm (default)** unless another **Sound** is selected.
- To edit or remove one entry, select **Notification** or pass one full object from **Get → Notifications**. For a cached entry, use its `notificationIndex` or label, not its `id`. Names and labels are case-insensitive; use exact identifiers to avoid ambiguity.
- **Change Notification**: for timers, set **Status** (**On**, **Off** or **Paused**) and **Date or Time** explicitly, e.g. `05:00` for five minutes. Despite **Unchanged**, a blank duration sends `remainingTime: null` and a blank status can reset `triggerTime`. **Remove Notification** deletes the entry without confirmation.

### References

- [Applestrudel on npm](https://www.npmjs.com/package/node-red-contrib-alexa-remote2-applestrudel)
- [Applestrudel on GitHub](https://github.com/fkhr79/node-red-contrib-alexa-remote2-applestrudel)

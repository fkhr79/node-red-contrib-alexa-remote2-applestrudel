Sends a message when the selected Alexa event arrives.

### Setup

Turn **Events** on in **Alexa Account**. Listening starts when the account reaches `ready`. No input or separate WebSocket node is required. **Device Activity** also needs **Auto Query Activities**: it looks for matching voice history entries and may expose private content. Leave it off for other events.

### Outputs

`msg.payload` contains the first value supplied by the selected event. For device events, use `msg.payload.deviceSerialNumber` when available to filter by device.

- **Volume Change** reports `volume` and `isMuted`. **Do Not Disturb** reports `enabled` (`true` for on, `false` for off), with `deviceSerialNumber` and `deviceType` when available.
- **Notification Change** reports `eventType` and `notificationId`. **Todo List Change** reports `listId` and `listItemId`. These are change notices, not full records.
- **Connect** has no payload value. **Disconnect** returns whether the client will retry. **Error** reports a push connection error. **Device Connection Change** concerns one device instead.
- **All Events (raw data)** forwards push commands as `msg.payload.command` and `msg.payload.payload`. It does not include every connection event. **Unknown Command** forwards just the command name, including `PUSH_DND_STATE_CHANGE` for compatibility.

### Details

Use one node per event. The brief `event fired!` status signals delivery, not a stored device state.

### Example: turning off Do Not Disturb

The same change produces different values in `msg.payload` depending on **Command**. Choose one format per automation to avoid triggering it twice.

**Unknown Command** (existing flows): `"PUSH_DND_STATE_CHANGE"` is just the name. It does not tell you whether the device turned the setting on or off.

**All Events (raw data)**: check `msg.payload.command` first, then read `msg.payload.payload.enabled`.

```json
{
  "command": "PUSH_DND_STATE_CHANGE",
  "payload": {
    "destinationUserId": "user",
    "dopplerId": {
      "deviceSerialNumber": "A",
      "deviceType": "Echo"
    },
    "enabled": false
  }
}
```

**Do Not Disturb** (new in 6.0.0): use a Switch on `msg.payload.enabled` with separate boolean rules for `true` and `false`. Here `false` means off, not a missing value.

```json
{
  "destinationUserId": "user",
  "deviceSerialNumber": "A",
  "deviceType": "Echo",
  "enabled": false
}
```

### References

- [Applestrudel on npm](https://www.npmjs.com/package/node-red-contrib-alexa-remote2-applestrudel)
- [Applestrudel on GitHub](https://github.com/fkhr79/node-red-contrib-alexa-remote2-applestrudel)

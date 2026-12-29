Sends a message when the selected Alexa event arrives.

### Setup

Turn **Events** on in **Alexa Account**. During sign-in the node holds up to 64 matching events and sends them in order at account `ready`. A failed sign-in or reset discards them. No input or separate WebSocket node is required. **Device Activity** also needs **Auto Query Activities**: it looks for matching voice history entries and may expose private content. Leave it off for other events.

### Outputs

`msg.payload` contains the first value supplied by the selected event. For device events, use `msg.payload.deviceSerialNumber` when available to filter by device.

- **Volume Change** reports `volume` and `isMuted`. **Do Not Disturb** reports `enabled` (`true` for on, `false` for off), with `deviceSerialNumber` and `deviceType` when available. Test the boolean explicitly so that turning off is not discarded.
- **Notification Change** reports `eventType` and `notificationId`. **Todo List Change** reports `listId` and `listItemId`. These are change notices, not full records.
- **Connect** signals push readiness, not event delivery. It has no payload value. **Disconnect** returns whether the client will retry. **Error** reports a push connection error. **Device Connection Change** concerns one device instead.
- **All Events (raw data)** forwards push commands as `msg.payload.command` and `msg.payload.payload`. It does not include every connection event. **Unknown Command** forwards just the command name, including `PUSH_DND_STATE_CHANGE` for compatibility.

### Details

Use one node per event. For example, choose **Do Not Disturb**, then use a Switch on `msg.payload.enabled` with separate boolean rules for `true` and `false`. A second listener for raw or unknown commands may see the same change. A brief `event fired!` status signals delivery, not a stored device state.

### References

- [Applestrudel on npm](https://www.npmjs.com/package/node-red-contrib-alexa-remote2-applestrudel)
- [Applestrudel on GitHub](https://github.com/fkhr79/node-red-contrib-alexa-remote2-applestrudel)

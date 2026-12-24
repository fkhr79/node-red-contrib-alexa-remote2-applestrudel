Runs an Alexa action, a saved routine or a sequence of steps when a message arrives.

### Inputs

Select an **Account** and wait for `ready`. With fixed settings, any message works. Try **Speak → Regular** with `Hello World!` in **Text** and one Echo under **Devices**. Connect an **Inject** node, click **Deploy** and trigger **Inject** once.

For time-sensitive announcements, select **Disable automatic retries**. By default, the node retries once if Amazon rate-limits a request or returns HTTP 503. The option skips that retry for this node only, including during sign-in checks, volume lookups and music validation. It does not cancel retries already scheduled.

With this option enabled, use **Catch** to handle non-2xx responses. On HTTP 401, the node first tries to renew the session.

To speak a different string each time, set **Text** to `msg.payload` (type `msg`, property `payload`). Typed fields also support flow and global context, JSONata and environment variables.

Use the list button next to **Devices** to enter a name, a serial number or an array of either. Names are case-insensitive. Use exact serial numbers for similar names.

### Outputs

On success, the node sends the input message once and replaces `msg.payload` with the response. Other fields such as `msg.topic` remain. HTTP 204 gives `{"success":true}`. This confirms the request, not that every step finished. The output does not contain a spoken answer.

An unknown Echo or invalid step prevents the entire sequence from being sent. Use **Catch** for errors. For example, `Alexa Routine → Custom: no body` is a failed request. The original `msg.payload` is available on **Catch**, not on the normal output.

### Details

**Check the targets.** With **Speak → Announcement** or **Speak → SSML**, an empty **Devices** list (`[]`) targets **all devices on the account**. **Regular** reads plain text; **SSML** accepts speech markup for effects such as pauses. With `[]`, **Speak → Regular**, **Speak At Volume** and **Text Command** are skipped. Used alone, a skipped step gives a `no devices` warning and no output.

**Volume.** **Set** specifies a level from 0 to 100. **Add** takes a number such as `10` or `-10` and limits the result to 0–100. **Volume → Add** and **Speak At Volume** look up each Echo’s starting level before sending the sequence. Later steps in the same message reuse that level. If no level was returned, the next step that needs it asks again.

- **Speak At Volume** adds a step to restore known levels after speech. If the media data contains no volume, speech still plays at the existing level, but **Volume → Add** skips that Echo.
- Recent music playback can make the volume available. If the lookup itself fails, the whole sequence is canceled.

**Combine steps.** Use **Node → Serial** for list order and **Node → Parallel** to start steps together. Drag to reorder steps or nest another **Node**. **Wait** pauses the serial sequence for the specified number of seconds. It is not a delay node for the flow.

**Custom** reads one step object from `msg.payload` by default. Alternatively, select JSON and enter the object directly. Supply actual values, not a JSON string or field definitions. For multiple steps, set `type` to `node` and put complete steps in `payload.children`.

Here **Sound** plays a chime while **Push Notification** sends text to the Alexa app. After **Wait** (three seconds), **Speak** reads the text aloud. Replace `Kitchen` with an Echo on the account.

```json
{"type": "node", "payload": {
  "type": "serial",
  "children": [
    {"type": "node", "payload": {
      "type": "parallel",
      "children": [
        {"type": "sound", "payload": {
          "sound": "amzn_sfx_doorbell_01",
          "devices": ["Kitchen"]
        }},
        {"type": "pushNotification", "payload": {
          "text": "Someone is at the door.",
          "title": "Node-RED"
        }}
      ]
    }},
    {"type": "wait", "payload": {"time": 3}},
    {"type": "speak", "payload": {
      "type": "regular",
      "text": "Someone is at the door.",
      "devices": ["Kitchen"]
    }}
  ]
}}
```

**More steps for Custom.** Each object works as a separate step. Adapt the targets, provider and routine to the account.

- **Speak At Volume** and **Speak** use `regular`, `announcement` or `ssml` in `payload.type`.
  `{"type": "speakAtVolume", "payload": {"type": "regular", "text": "Hello!", "mode": "set", "volume": 50, "devices": ["Kitchen"]}}`
- **Text Command** treats the text as a voice command instead of reading it aloud.
  `{"type": "textCommand", "payload": {"text": "What’s the weather?", "devices": ["Kitchen"]}}`
- **Stop** ends playback, not the sequence. **All Devices** targets the whole account.
  `{"type": "stop", "payload": {"devices": ["Kitchen"]}}`
- **Prompt** uses `payload.type`: `goodMorning`, `goodNight`, `weather`, `traffic`, `flashBriefing`, `singSong`, `joke`, `tellStory`, `calendarToday`, `calendarTomorrow`, `calendarNext`, `funFact`, `cleanUp`, `imHome`.
  `{"type": "prompt", "payload": {"type": "goodMorning", "devices": ["Kitchen"]}}`
- **Phrase** picks a random phrase from `payload.category`: `birthday`, `compliments`, `confirmations`, `goodbye`, `goodmorning`, `goodnight`, `iamhome`.
  `{"type": "phrase", "payload": {"category": "confirmations", "devices": ["Kitchen"]}}`
- **Volume** uses `value`, not `volume`.
  `{"type": "volume", "payload": {"value": 50, "mode": "set", "devices": ["Kitchen"]}}`
- **Music** takes one Echo or group. Use a provider ID such as `AMAZON_MUSIC`, `TUNEIN`, `CLOUDPLAYER` or `SPOTIFY` only if offered by the account. Alexa validates the search before the sequence is sent. Optional `duration` is in seconds; `0` omits it.
  `{"type": "music", "payload": {"provider": "AMAZON_MUSIC", "search": "Jazz", "device": "Kitchen", "duration": 300}}`
- **Smarthome** accepts an entity ID, appliance ID or case-insensitive name. Use an action the target supports, such as `turnOn`, `turnOff`, `setColor`, `setColorTemperature`, `setBrightness`, `setPercentage`, `lockAction` or `setLockState`. A hex color maps to the closest available color name. For `setTargetTemperature`, supply both `value` and `scale` (`celsius` or `fahrenheit`).
  `{"type": "smarthome", "payload": {"entity": "Lamp", "action": "setColor", "value": "#FF00FF"}}`
- **Execute Routine** takes an `automationId` or, if the first trigger is a `CustomUtterance`, its voice phrase (case-insensitive). **Device** replaces current-device placeholders, not fixed targets. The saved routine is unchanged.
  `{"type": "routine", "payload": {"routine": "hello", "device": "Kitchen"}}`
- For **Launch Skill**, set `type` to `skill`, `payload.skill` to the skill ID and `payload.device` to one Echo.

**Missing list?** If the account is `ready`, run **Alexa Init → Update Cached State** once for the same **Account**, then reopen the node.

### References

- [Applestrudel on npm](https://www.npmjs.com/package/node-red-contrib-alexa-remote2-applestrudel)
- [Applestrudel on GitHub](https://github.com/fkhr79/node-red-contrib-alexa-remote2-applestrudel)

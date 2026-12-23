Turn **Events** on in **Alexa Account** to receive push events. For **Device Activity**, also turn on **Auto Query Activities**. Other events, such as **Volume Change**, do not require this extra check.

---

### **Outputs**
 - **payload**
   - the event payload
   - **Do Not Disturb** identifies the device by `deviceSerialNumber` and `deviceType`. `msg.payload.enabled` is `true` when Do Not Disturb turns on and `false` when it turns off.

---

### **References**
 - [Applestrudel on npm](https://www.npmjs.com/package/node-red-contrib-alexa-remote2-applestrudel)
 - [Applestrudel on GitHub](https://github.com/fkhr79/node-red-contrib-alexa-remote2-applestrudel)
Use **Alexa Init** to control the selected account. Turn off **Auto Init** only if you want to start the account manually.

- **Initialise** connects the account using saved sign-in data if available.
- **Fresh Authentication** skips reading the saved Proxy file. A successful sign-in can still overwrite that file. Choose a new **File Path** first to keep the old one.
- **Refresh Cookie** tries to reconnect an account that is already `ready`. If the connection has failed, use **Initialise** instead.
- **Update Cached State** reloads account data, such as the device list, while the account is `ready`.

---

### **Inputs**

With **Proxy** and **Initialise**, you can supply a previous sign-in result in `msg.payload` instead of using a file.

---

### **Outputs**

`msg.payload` can contain private sign-in data. Leave the output unconnected unless you need it. Never send it to a Debug node or a log.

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
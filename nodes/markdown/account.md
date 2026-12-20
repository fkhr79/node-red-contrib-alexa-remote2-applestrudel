Alexa Account configuration node. 

---

### **Settings**

- **Auth Method**
  - **Proxy (recommended)**
    - Sign in to Amazon in your browser. Open the link only on a trusted network. Never expose the proxy to the internet.
    - **This IP** is the address your browser uses to reach the Node-RED host. Enter it without a protocol or port. Use a free **Port** (default `3456`).
    - To reuse your sign-in, set **File Path** to a private file in an existing, writable folder that survives restarts. Include the filename. A relative path works, but a full path makes the file easier to find.
    - Leave **File Path** blank to skip saving to disk. For manual control, see **Alexa Init**.
    - **Refresh** sets how often a connected account tries to reconnect (default: 3 days). It does not guarantee that you stay signed in.
  - **Cookie**
    - Enter a fresh Alexa cookie for this account, not a Proxy file. Keep it private. See the [cookie guide](../../get_cookie.md).
    - Older versions could save incomplete sign-in data. If sign-in keeps failing, use the current version of Applestrudel and sign in with **Proxy** using a new **File Path**.
  - **Email & Password (deprecated)**
    - Use **Proxy** instead, especially if Amazon asks for a verification code or a CAPTCHA.
- **Auto Init**: Turn this on to connect at startup. If it is off, use **Alexa Init** with **Initialise**.
- **Events**: Turn this on to receive push events with **Alexa Event**.
- **Auto Query Activities**: Enable this only for **Device Activity**. It makes extra requests.
- **Service Host, Page, Language**: Use the settings for the Amazon marketplace linked to your Alexa account. See **Setup** below.

---

### **Setup**

1. Drag an **Alexa Routine** node into your flow and open it.
2. Click the edit button next to **Account**. Choose **Proxy** and leave **Auto Init** on.
3. Set **Service Host**, **Page** and **Language** for your account. Examples:

   |     | Service Host        | Page         | Language |
   |-----|---------------------|--------------|----------|
   | USA | pitangui.amazon.com | amazon.com   | en-US    |
   | UK  | alexa.amazon.co.uk  | amazon.co.uk | en-GB    |
   | GER | layla.amazon.de     | amazon.de    | de-DE    |

4. Set **This IP** and **Port**. To save your session, give each account its own **File Path**.
5. Click **Add**, **Done**, then **Deploy**.
6. If the node shows a sign-in link, open it and sign in to Amazon. Wait for `ready`.
7. Reopen **Alexa Routine**. Choose **Speak** → **Regular**, enter `Hello World!` in **Text** and select one Echo under **Devices**.
8. Connect an **Inject** node to **Alexa Routine** and click **Deploy**. Click the Inject button once. You should hear “Hello World!” on the selected Echo.

---

### **References**
 - [Applestrudel on npm](https://www.npmjs.com/package/node-red-contrib-alexa-remote2-applestrudel)
 - [Applestrudel on GitHub](https://github.com/fkhr79/node-red-contrib-alexa-remote2-applestrudel)
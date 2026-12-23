Reads Alexa lists and adds, edits or removes individual entries.

### Inputs

Each message triggers one action. Wait for the account to be `ready`; earlier requests are not queued. In **List**, choose a list or supply its `listId` as a string. For example, select the `msg` input type and enter `payload` if the message carries the list ID there.

### Outputs

- **Get Lists** sets `msg.payload` to an array of lists with `listId`.
- **Get List Items** returns an array of entries with `id`, `value`, `completed` and `version`. An empty result is `[]`. The request uses the library’s default limit of 100.
- **Add Item** and **Edit Item** return the service’s item results, which use `itemId` rather than the `id` from **Get List Items**. **Remove Item** forwards the deletion response, not an updated list.

### Details

**Add Item** creates an entry from **Text**. To modify one, first read **Get List Items**. Set **Item Id** to the entry’s `id` (not the list ID) and **Version** to its current numeric `version`, not a string or a fixed default.

**Edit Item** replaces **Text** each time. To change only the status, reuse the existing `value` as **Text**. **Completed** = `true` marks the item done, `false` reopens it and `unchanged` preserves the status. **Remove Item** deletes the entry. If a version conflict occurs, read the entries again and check the target before retrying. A failed operation does not send a success message.

### References

- [Applestrudel on npm](https://www.npmjs.com/package/node-red-contrib-alexa-remote2-applestrudel)
- [Applestrudel on GitHub](https://github.com/fkhr79/node-red-contrib-alexa-remote2-applestrudel)

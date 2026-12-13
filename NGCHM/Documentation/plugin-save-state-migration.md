# NG-CHM panel plugins: saving current state

Update the plugin’s existing Vanodi `requestForPluginData` handler. Keep the existing registration, transport, nonce, `sendingPluginData` reply, and `savedPluginData` restore logic. The only new wire field is an optional `requestId` in the `vanodi` envelope, alongside `op` and `nonce` (not inside `pluginData`). No viewer version check or new handshake is needed.

| Viewer request | Plugin reply |
| --- | --- |
| `{ vanodi: { op: "requestForPluginData", nonce: "pane-nonce", requestId: "42" } }` | `{ vanodi: { op: "sendingPluginData", nonce: "pane-nonce", requestId: "42", pluginData: { zoom: 2 } } }` |
| `{ vanodi: { op: "requestForPluginData", nonce: "pane-nonce" } }` | `{ vanodi: { op: "sendingPluginData", nonce: "pane-nonce", pluginData: { zoom: 2 } } }` |

1. On each request, read the plugin’s **current** persistable state (for example, zoom, pan, or user-set plot options). Don’t just replay a snapshot from the last save or echo the state received during restore. Return a detached JSON value: an object, array, string, finite number, boolean, or `null` if there is intentionally no state. Don’t omit `pluginData` or send non-JSON values such as `undefined`, `NaN`, `Map`, or circular objects.
2. If `requestId` is a nonempty string, echo it **unchanged** for that request. Treat it as opaque. If none was sent, respond normally and omit `requestId` entirely. Never require or invent an ID for older viewers.
3. Capture the nonce and ID in that handler invocation, before awaiting any asynchronous work. Respond once to each request over the plugin’s existing viewer connection. Don’t replace an earlier response’s ID with a newer one. Keep the existing viewer source/origin checks and send the reply to that viewer.

The following can replace the body of an already-validated request handler. Pass the existing transport and state reader as the callbacks. The reader should capture a detached snapshot when called, even if it returns a Promise. If the read fails, report it locally and do not reply with stale state or `null` as if the read succeeded.

```js
async function replyWithPluginState(request, readCurrentPluginState, sendToViewer) {
  const { nonce, requestId } = request; // request is the inbound message's .vanodi
  const pluginData = await readCurrentPluginState();
  const reply = { op: "sendingPluginData", nonce, pluginData };
  if (typeof requestId === "string" && requestId.length > 0) {
    reply.requestId = requestId;
  }
  sendToViewer({ vanodi: reply });
}
```

## Verify a plugin update

- **Updated viewer, Save to .ngchm:** Open a disposable map and configure the plugin’s plot so its pane can be restored. Set a recognizable state, export, change the state, and export again. Inspect the second archive’s `<map-directory>/mapConfig.json` at `panel_configuration[<pane-id>].dataFromPlugin`, then reopen it and check restore. The second archive should contain the second state even if an old reply arrives while the viewer is waiting. Export waits up to three seconds; its explicit fallback can export last-known state without marking changes as saved.
- **Updated viewer, Save original:** Repeat on a disposable writable server map and inspect the persisted `mapConfig.json` and the restored pane. After three seconds the viewer asks whether to proceed, but matching replies can still arrive while the prompt is open. When the final reply arrives, the prompt updates and waits for the user to confirm. If the user saves before all replies arrive, only the unconfirmed panes use their last good state where available. Stale IDs and untagged replies do not confirm freshness in either save path.
- **Older viewer:** Confirm the plugin answers an untagged request with the original three fields (`op`, `nonce`, `pluginData`) and the exported state still restores. No plugin-side version detection is necessary. For a second check, reopen the archive in a fresh viewer session, change state, and export again. Some older viewers reuse cached replies on a repeat save in the same session; changing the plugin does not fix that viewer behavior. For compatibility with older restore handlers, keep previously supported payload shapes (typically an object); some old viewers do not send `savedPluginData` for a falsy scalar.
- **Async handler:** Issue two requests to the same instance, then complete the second state read before the first. Check each reply carries the ID from its own request, not whichever ID arrived most recently.

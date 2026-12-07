# Guest links

Share a single thread with a teammate in their browser—no account required. Guests see messages and agent activity stream live, and any message they send waits for your approval before running.

## Prerequisites and sharing

- Enable **Settings → Labs → Guest links** on the host machine (turning it off pauses all active guest links on that machine).
- Link the host to [T3 Connect](./remote-access.md), or add a guest hostname as described below. Keep the host online while the guest uses the link.

1. Open the thread and choose **Share** in the header. You can also use **Share with guest** in the thread menu.
2. Choose the hostname or **T3 Connect**. Select **Use this route by default for this project** to remember it for future invitations. You can pick a different hostname for any thread.
3. Choose **Generate link** and send the link to one person. The recipient can open it in their Android browser. Each invitation opens only its thread, works in one browser, and expires after 24 hours.
4. Guest messages appear at the end of the thread (**Request** in the sidebar). Choose **Send** to run as a normal turn (in the thread's current permission mode—review text and files first) or **Dismiss**.

Choose **Stop sharing** anytime to revoke immediately. Archiving the thread or generating a new link ends the current link on either route. Send or dismiss waiting guest messages before replacing the link. Unlinking T3 Connect only interrupts links issued through T3 Connect.

## Separate HTTPS guest route

On Windows, open **Settings → Sharing & access → Cloudflare guest hostnames**. Enter a hostname from a Cloudflare zone you manage and choose **Set up hostname**. T3 uses the existing credential in the OS keyring, sets up the tunnel and DNS, and starts the connector. When the hostname shows **Ready**, you can use it for new invitations.

Repeat for each hostname. Several projects can use the same hostname. Each guest still needs a separate invitation for each thread. Changing a project default affects future selections and preserves links you already sent.

### Manual setup

Forward a dedicated HTTPS hostname to an unused loopback port on the host, for example `http://127.0.0.1:43771`. Use a separate hostname from the owner app and T3 Connect. The proxy must support streaming responses. Point it only at the guest listener.

In the host's T3 home, create `userdata/guest-ingress.json` with the public origin and the loopback port:

```json
{ "origin": "https://guest.example.com", "port": 43771 }
```

Restart the host with the packaged web client. The guest hostname appears in the share dialog once the listener is ready. To disable it, remove the configuration file and restart the host. Guest links remain subject to the host's Labs setting and managed access policy.

## What guests can see and attach

- **Visible**: Thread messages, files, agent replies, images, reasoning, plans, questions, and command output. Anything the agent printed is visible—only share threads you're comfortable exposing.
- **Restricted**: No diffs, file browser, model switching, forking, reverting, or answering approvals/questions.
- **Attachments**: Up to 4 files (10 MB total) per message (PNG, JPEG, GIF, WebP images + other files), up to 20 MB total across pending unapproved messages. Dismissing or ending the link deletes pending files.

# Guest links

Share a single thread with a teammate in their browser. You approve their connection once. They can then follow the thread live and send prompts directly to its agent.

## Prerequisites and sharing

- Enable **Settings → Labs → Guest links** on the host machine (turning it off pauses all active guest links on that machine).
- Link the host to [T3 Connect](./remote-access.md), or add a guest hostname as described below. Keep the host online while the guest uses the link.

1. Open the thread and choose **Share** in the header. You can also use **Share with guest** in the thread menu.
2. Choose the hostname or **T3 Connect**. Select **Use this route by default for this project** to remember it for future invitations. You can pick a different hostname for any thread.
3. Choose **Generate link** and send the link to one person. The recipient can open it in their Android browser. Each invitation opens only its thread, works in one browser, and expires after 24 hours.
4. The guest enters a display name. A notification in your T3 window shows the name and the thread they want to join. Choose **Allow** to open the thread for that browser, or **Decline** to end the invitation. You can also answer from the shared thread.
5. Once admitted, the guest can send text and files. Their name appears alongside each prompt. Prompts run with the thread's current tool permissions and join the queue if the agent is busy. Reloading the page keeps the browser's approval until the share ends.

Choose **Stop sharing** to revoke access. Archiving the thread or generating a new link also ends the current share. Each new invitation requires its own approval, including invitations on the same hostname. Unlinking T3 Connect only interrupts links issued through T3 Connect.

If someone joined before you upgraded, the connection request shows how many messages are already waiting. Choosing **Allow** also sends those messages in order.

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
- Each prompt can include up to four files totaling 10 MB. The guest can send images or other files after admission.

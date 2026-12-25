---
"@pluv/platform-node": patch
---

Keep a Node room running when a send fails because the client already disconnected.

`ws` reports that write on a later callback. Throwing there used to crash the process. Disconnect races such as `EPIPE` and `ECONNRESET` are ignored. Other send errors go to the socket `error` listener.

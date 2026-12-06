---
"@pluv/client": patch
---

Reconnect when a heartbeat goes unanswered.

If the server never answered a ping, the room could stay open on a dead socket and never try again. It now opens a new connection. Focusing the tab also keeps a single heartbeat the room can stop.

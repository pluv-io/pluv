---
"@pluv/io": patch
---

Reconnect clients after a connection goes quiet.

A socket that missed its ping was closed with a normal close, which the client treats as intentional. The room then stayed disconnected until a reload. Quiet sockets are now closed in a way the client will reconnect.

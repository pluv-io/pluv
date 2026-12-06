---
"@pluv/client": patch
---

Honor `reconnectTimeoutMs` after authorization fails.

The delay before another authorization attempt was always 60 seconds, including when a shorter or longer timeout was configured. It now stays within 1–60 seconds.

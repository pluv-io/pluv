---
"@pluv/react": patch
---

Stop `useOthers` from rerendering forever when a selector returns new objects.

Selecting derived values such as `{ id, name }` compared those objects by reference. React treated every read as a store change and hit a maximum update depth. Those selections now compare by value, the same way `useMyself` does.

---
"@pluv/crdt-yjs": patch
---

Type `toJSON()` on schema Yjs arrays and maps as the schema JSON, instead of `any`.

`getStorage()`, `useStorageField()`, and storage procedure resolvers still return native `Y.Array` / `Y.Map` / `Y.Text` instances. The inferred types are `YjsSchemaArray`, `YjsSchemaMap`, and `YjsSchemaText`, so a field such as `messages.toJSON()` is `string[]` rather than `any[]`.

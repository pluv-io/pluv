---
"@pluv/crdt-loro": patch
---

Type `toJSON()` on schema Loro lists, maps, movable lists, texts, and trees from the schema, instead of `any`.

`getStorage()`, `useStorageField()`, and storage procedure resolvers still return native Loro containers. The inferred types are `LoroSchemaList`, `LoroSchemaMap`, `LoroSchemaMovableList`, `LoroSchemaText`, and `LoroSchemaTree`, so a field such as `groceries.toJSON()` is `string[]` rather than `any`.

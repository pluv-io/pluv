import { withYjs, YjsEditor } from "@slate-yjs/core";
import type { FC } from "react";
import { useEffect, useMemo } from "react";
import type { Descendant, Node } from "slate";
import { createEditor, Editor, Transforms } from "slate";
import { Editable, Slate, withReact } from "slate-react";
import { useStorageField } from "../../../pluv-io/yjs/node-redis";

const initialValue: Descendant[] = [
    {
        type: "paragraph",
        children: [{ text: "" }],
    } as Node,
];

export interface SlateEditorProps {}

export const SlateEditor: FC<SlateEditorProps> = () => {
    const [, sharedType] = useStorageField("slate");

    const editor = useMemo(() => {
        if (!sharedType) return null;

        const e = withReact(withYjs(createEditor(), sharedType));
        const { normalizeNode } = e;

        e.normalizeNode = (entry) => {
            const [node] = entry;

            if (!Editor.isEditor(node) || node.children.length > 0) {
                return normalizeNode(entry);
            }

            Transforms.insertNodes(
                e,
                {
                    type: "paragraph",
                    children: [{ text: "" }],
                } as Node,
                { at: [0] },
            );

            return;
        };

        return e;
    }, [sharedType]);

    useEffect(() => {
        if (!editor) return () => {};

        YjsEditor.connect(editor);

        return () => {
            YjsEditor.disconnect(editor);
        };
    }, [editor]);

    if (!editor) return null;

    return (
        <Slate editor={editor} initialValue={initialValue}>
            <Editable
                id="slate-editable"
                style={{
                    minHeight: 540,
                    border: "1px solid black",
                    borderRadius: 4,
                }}
            />
        </Slate>
    );
};

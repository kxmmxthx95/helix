import type { Value } from "platejs";
import { useState } from "react";
import { Plate, PlateContent, usePlateEditor } from "platejs/react";
import { examQuestionPlugins } from "./plateConfig";

/** Read-only render of a question prompt — same plugin set as QuestionEditor so formulas/images can't render differently between authoring and the live exam screen. */
export function QuestionPromptView({ value }: { value: Value }) {
  // A refetch hands over equal-but-new objects. Swapping the editor under mounted nodes made Slate throw "Unable to find the path for Slate node",
  // so each distinct content gets its own mount (own editor) instead.
  return <PromptEditor key={JSON.stringify(value)} value={value} />;
}

function PromptEditor({ value }: { value: Value }) {
  // Slate finds a node's path through module-wide WeakMaps keyed by the node object. The same cached query data rendered in two editors
  // (or by StrictMode's double render) shares those objects, the second editor overwrites the first one's entries, and findPath throws.
  // Every editor therefore gets its own copy.
  const [own] = useState(() => structuredClone(value));
  const editor = usePlateEditor({ plugins: examQuestionPlugins(), value: own });

  return (
    <Plate editor={editor} readOnly>
      <PlateContent readOnly className="outline-none" />
    </Plate>
  );
}

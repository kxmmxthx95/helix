import type { Value } from "platejs";
import { Plate, PlateContent, usePlateEditor } from "platejs/react";
import { examQuestionPlugins } from "./plateConfig";

/** Read-only render of a question prompt — same plugin set as QuestionEditor so formulas/images can't render differently between authoring and the live exam screen. */
export function QuestionPromptView({ value }: { value: Value }) {
  // A refetch hands over equal-but-new objects. Swapping the editor under mounted nodes made Slate throw "Unable to find the path for Slate node",
  // so each distinct content gets its own mount (own editor) instead.
  return <PromptEditor key={JSON.stringify(value)} value={value} />;
}

function PromptEditor({ value }: { value: Value }) {
  const editor = usePlateEditor({ plugins: examQuestionPlugins(), value });

  return (
    <Plate editor={editor} readOnly>
      <PlateContent readOnly className="outline-none" />
    </Plate>
  );
}

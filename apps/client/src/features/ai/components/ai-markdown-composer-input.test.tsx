// @vitest-environment jsdom
import type { Editor } from "@tiptap/core";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { AiMarkdownComposer } from "./ai-markdown-composer";

it("submits the last edit even before React has rendered the new value", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  const onChange = vi.fn();
  const onSubmit = vi.fn();
  let editor: Editor | null = null;
  try {
    act(() => {
      root.render(
        <AiMarkdownComposer
          value=""
          ariaLabel="Message"
          placeholder="Ask"
          onChange={onChange}
          onSubmit={onSubmit}
          onEditorChange={(instance) => {
            editor = instance;
          }}
        />,
      );
    });
    act(() => {
      editor!.commands.insertContent("Latest text");
      editor!.view.dom.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
    });
    expect(onChange).toHaveBeenCalledWith("Latest text");
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith("Latest text");
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

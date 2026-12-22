import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { Text } from "react-native";
import Markdown, { type RenderRules } from "react-native-markdown-display";
import { expect, it } from "vitest";

const sheets: unknown[] = [];
const rules: RenderRules = {
  text: (node, _children, _parents, styles) => {
    sheets.push(styles);
    return <Text key={node.key}>{node.content}</Text>;
  },
};
const red = { body: { color: "red" } };
const equalRed = { body: { color: "red" } };
const blue = { body: { color: "blue" } };

// patches/react-native-markdown-display caches the computed style sheet by the style's content.
it("shares one computed style sheet between text blocks whose styles have the same content", () => {
  const root = createRoot(document.createElement("div"));
  act(() =>
    root.render(
      <>
        <Markdown rules={rules} style={red}>
          one
        </Markdown>
        <Markdown rules={rules} style={equalRed}>
          two
        </Markdown>
        <Markdown rules={rules} style={blue}>
          three
        </Markdown>
        <Markdown rules={rules} style={red} mergeStyle={false}>
          four
        </Markdown>
      </>,
    ),
  );
  act(() => root.unmount());

  expect(sheets).toHaveLength(4);
  expect(sheets[1]).toBe(sheets[0]);
  expect(sheets[2]).not.toBe(sheets[0]);
  expect(sheets[2]).toMatchObject({ body: { color: "blue" } });
  expect(sheets[3]).not.toBe(sheets[0]);
});

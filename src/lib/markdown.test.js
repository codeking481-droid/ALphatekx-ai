import React from "react";
import test from "node:test";
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

test("GitHub-flavored Markdown renders pipe tables as semantic table elements", () => {
  const markdown = [
    "| Tool | Status |",
    "| --- | --- |",
    "| Calendar | Connected |",
    "| LinkedIn | Pending |",
  ].join("\n");
  const html = renderToStaticMarkup(
    React.createElement(ReactMarkdown, { remarkPlugins: [remarkGfm] }, markdown),
  );

  assert.match(html, /<table>/);
  assert.match(html, /<th>Tool<\/th>/);
  assert.match(html, /<td>Calendar<\/td>/);
  assert.match(html, /<td>Pending<\/td>/);
});

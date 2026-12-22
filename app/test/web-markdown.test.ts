import { expect, test } from "bun:test";
import { blocks, commandParts, lines } from "../web/src/timeline.ts";

test("fences: code stays code, a markdown fence becomes formatted prose in a box", () => {
  const text = "Te propongo:\n\n```markdown\n## Objetivo\nHacer X\n```\n\nY corre:\n```bash\nls -la\n```\nListo";
  expect(blocks(text)).toEqual([
    { code: false, text: "Te propongo:" },
    { code: false, text: "## Objetivo\nHacer X", boxed: true },
    { code: false, text: "Y corre:" },
    { code: true, text: "ls -la" },
    { code: false, text: "Listo" },
  ]);
  // An unclosed fence still shows its code.
  expect(blocks("a\n```\nx = 1")).toEqual([{ code: false, text: "a" }, { code: true, text: "x = 1" }]);
});

test("lines: headings, nested lists, numbers, quotes and paragraphs", () => {
  const got = lines("## Alcance\n1. **Catálogo**\n   - Agregar 14 países\n- uno\n> nota\nPárrafo\nsigue\n\nOtro\n---");
  expect(got.map((l) => [l.kind, l.level, l.mark ?? "", l.text])).toEqual([
    ["heading", 2, "", "Alcance"],
    ["number", 0, "1", "**Catálogo**"],
    ["bullet", 1, "", "Agregar 14 países"],
    ["bullet", 0, "", "uno"],
    ["quote", 0, "", "nota"],
    ["text", 0, "", "Párrafo\nsigue"],
    ["text", 0, "", ""],
    ["text", 0, "", "Otro"],
  ]);
});

test("a command's long markdown argument becomes its own formatted part; short ones stay in the command", () => {
  const body = "## Objetivo\nCompletar los requisitos del ticket #59.\n\n## Alcance\n1. **Catálogo**\n   - Agregar 14 países";
  const cmd = `.agflow/crew ticket new 'Completar ajustes (#59 / PR #71)' '${body}'`;
  expect(commandParts(cmd)).toEqual([
    { text: ".agflow/crew ticket new 'Completar ajustes (#59 / PR #71)' " },
    { text: body, markdown: true },
  ]);
  expect(commandParts('gh pr comment 71 --body "short \\"note\\""')).toEqual([{ text: 'gh pr comment 71 --body "short \\"note\\""' }]);
  expect(commandParts("ls -la")).toEqual([{ text: "ls -la" }]);
});

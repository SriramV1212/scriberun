import { describe, expect, it } from "vitest";
import { languageOf, tokenizeLine, tokenizeLines, type Token } from "./highlight";

const kinds = (tokens: Token[]) => tokens.filter((t) => t.kind).map((t) => [t.kind, t.text.trim()]);
const text = (tokens: Token[]) => tokens.map((t) => t.text).join("");

describe("languageOf", () => {
  it("recognises common files and leaves others plain", () => {
    expect(languageOf("src/app.py")).toBe("python");
    expect(languageOf("web/App.tsx")).toBe("js");
    expect(languageOf("styles.css")).toBe("css");
    expect(languageOf("docker/Dockerfile")).toBe("shell");
    expect(languageOf("README.md")).toBe("markdown");
    expect(languageOf("notes.txt")).toBeNull();
    expect(languageOf("LICENSE")).toBeNull();
  });
});

describe("tokenizeLine", () => {
  it("never changes the text", () => {
    const lines = [
      'def greet(name: str) -> str:  # say hello',
      "const x = `a ${b}` + 'c' // done",
      "  color: #fff !important; /* x */",
      'SELECT id FROM runs WHERE state = \'running\' -- live',
      '<a href="x">link</a> <!-- note -->',
      "it's an apostrophe",
    ];
    for (const lang of ["python", "js", "css", "sql", "markup", "shell", "go"]) {
      for (const line of lines) expect(text(tokenizeLine(line, lang).tokens)).toBe(line);
    }
  });

  it("colours Python keywords, functions, strings, numbers and comments", () => {
    const { tokens } = tokenizeLine('def greet(name, n=3): return f"hi {name}"  # say', "python");
    expect(kinds(tokens)).toEqual([
      ["kw", "def"],
      ["fn", "greet"],
      ["num", "3"],
      ["kw", "return"],
      ["str", 'f"hi {name}"'],
      ["com", "# say"],
    ]);
  });

  it("colours TypeScript types, literals and decorators", () => {
    const { tokens } = tokenizeLine("export const ok: Result = null;", "js");
    expect(kinds(tokens)).toEqual([
      ["kw", "export"],
      ["kw", "const"],
      ["type", "Result"],
      ["lit", "null"],
    ]);
  });

  it("does not treat an apostrophe as an open string", () => {
    const { tokens, state } = tokenizeLine("// it's fine", "js");
    expect(kinds(tokens)).toEqual([["com", "// it's fine"]]);
    expect(state).toBeNull();
    expect(tokenizeLine("let it's = 1", "rust").state).toBeNull();
  });

  it("marks property names in CSS, JSON-like YAML and TOML", () => {
    expect(kinds(tokenizeLine("  margin-top: 4px;", "css").tokens)).toEqual([
      ["attr", "margin-top"],
      ["num", "4px"],
    ]);
    expect(kinds(tokenizeLine("retries: 3  # max", "yaml").tokens)).toEqual([
      ["attr", "retries"],
      ["num", "3"],
      ["com", "# max"],
    ]);
    expect(kinds(tokenizeLine('name = "scriberun"', "toml").tokens)).toEqual([
      ["attr", "name"],
      ["str", '"scriberun"'],
    ]);
  });

  it("keeps a shell parameter length from becoming a comment", () => {
    expect(kinds(tokenizeLine('echo ${#items} # count', "shell").tokens)).toEqual([
      ["attr", "${#items}"],
      ["com", "# count"],
    ]);
  });

  it("shows unknown languages and very long lines plain", () => {
    expect(tokenizeLine("anything = 1", null).tokens).toEqual([{ text: "anything = 1", kind: null }]);
    const long = "x".repeat(3000);
    expect(tokenizeLine(long, "js").tokens).toEqual([{ text: long, kind: null }]);
  });
});

describe("tokenizeLines", () => {
  it("carries block comments and multi-line strings across lines", () => {
    const lines = tokenizeLines(['"""Start of a docstring', "still inside", 'end""" + x', "y = 1"], "python");
    expect(lines[0]).toEqual([{ text: '"""Start of a docstring', kind: "str" }]);
    expect(lines[1]).toEqual([{ text: "still inside", kind: "str" }]);
    expect(lines[2][0]).toEqual({ text: 'end"""', kind: "str" });
    expect(kinds(lines[3])).toEqual([["num", "1"]]);

    const js = tokenizeLines(["/* open", " * middle", " */ const a = 1;"], "js");
    expect(js[1]).toEqual([{ text: " * middle", kind: "com" }]);
    expect(kinds(js[2])).toEqual([
      ["com", "*/"],
      ["kw", "const"],
      ["num", "1"],
    ]);
  });

  it("colours fenced code in Markdown as code until the fence closes", () => {
    const lines = tokenizeLines(["# Title", "```sh", "npm test", "```", "Use `pytest`."], "markdown");
    expect(lines.map((tokens) => tokens.map((t) => t.kind))).toEqual([["head"], ["str"], ["str"], ["str"], [null, "str", null]]);
  });
});

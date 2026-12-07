import { describe, expect, it } from "vitest";
import { contentSecurityPolicy, escapeInlineScript, scriptHash } from "./inlineScript";

/** Code that mentions the sequences an HTML parser reacts to in every place JavaScript allows. */
const SAMPLE = [
  'const a = "</script>";',
  "const b = '<!-- not a comment -->';",
  "const c = `<script>${1 + 1}</script>`;",
  "const d = /<!--/.test('x <!-- y') && /<\\/script/i.test('</SCRIPT>');",
  "const e = '<SCRIPT src=x>';",
  "const f = /<script/iu.test('<Script');",
  "return [a, b, c, d, e, f];",
].join("\n");

describe("escapeInlineScript", () => {
  it("leaves no sequence an HTML parser reacts to", () => {
    const safe = escapeInlineScript(SAMPLE);
    expect(safe).not.toMatch(/<\/script/i);
    expect(safe).not.toContain("<!--");
    expect(safe).not.toMatch(/<script/i);
  });

  it("does not change what the code does", () => {
    const run = (code: string) => new Function(code)();
    expect(run(escapeInlineScript(SAMPLE))).toEqual(run(SAMPLE));
    expect(run(SAMPLE)[0]).toBe("</script>");
  });

  it("leaves ordinary code alone", () => {
    const code = "const x = a < b && c > d; // 1 < 2\nconst s = '<div></div>';";
    expect(escapeInlineScript(code)).toBe(code);
  });
});

describe("the page's security policy", () => {
  it("hashes the script the way a browser does", async () => {
    // The standard SHA-256 test vector for "abc".
    expect(await scriptHash("abc")).toBe("'sha256-ungWv48Bz+pBQUDeXa4iI7ADYaOWF3qctBD/YfIAFa0='");
    // Browsers hash the text after line endings are normalised.
    expect(await scriptHash("a\r\nb\rc")).toBe(await scriptHash("a\nb\nc"));
  });

  it("allows only that script and blocks every request", async () => {
    const policy = await contentSecurityPolicy("abc");
    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain("script-src 'sha256-ungWv48Bz+pBQUDeXa4iI7ADYaOWF3qctBD/YfIAFa0='");
    expect(policy).not.toContain("unsafe-eval");
    expect(policy).not.toMatch(/script-src[^;]*unsafe-inline/);
    expect(policy).not.toMatch(/connect-src|http|\*/);
    expect(policy).toContain("form-action 'none'");
    expect(policy).toContain("base-uri 'none'");
  });
});

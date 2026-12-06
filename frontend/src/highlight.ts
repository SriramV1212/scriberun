/**
 * Syntax colouring for captured diffs: a small tokenizer for the languages coding agents touch
 * most, with no dependency. It only splits text into tokens and names their kind; rendering keeps
 * every token a text node, so file contents are never parsed as HTML.
 *
 * Accuracy is deliberately modest. A diff section can start inside a comment or string the
 * tokenizer never saw open, and constructs such as regular expressions or nested template strings
 * are not parsed. Comments and multi-line strings are followed across the lines of one side of a
 * section, which covers what usually matters when reading a change.
 */

export type TokenKind = "kw" | "str" | "num" | "com" | "fn" | "type" | "lit" | "attr" | "tag" | "head";

export interface Token {
  text: string;
  kind: TokenKind | null;
}

/** What is still open at the end of a line: a block comment or multi-line string, by its end. */
export type HighlightState = { kind: "com" | "str"; end: string } | null;

interface Spec {
  /** Line comment starts. In shell, `#` only counts at the start of a word (`${#x}` is not a comment). */
  line: string[];
  /** Block comments as [start, end]. */
  block: [string, string][];
  /** String delimiters, longest first; those in `multiline` may span lines. */
  quotes: string[];
  multiline: string[];
  keywords: Set<string>;
  literals: Set<string>;
  /** Case-insensitive keywords (SQL). */
  caseless?: boolean;
  /** Capitalised names are types. */
  types?: boolean;
  /** `@name` is a decorator or at-rule. */
  at?: boolean;
  /** One-letter prefixes that may come straight before a string (Python f"", Rust b""). */
  prefixes?: RegExp;
  /** A `key:` or `key =` at the start of a line is a property name. */
  keys?: RegExp;
  /** `$name` is a variable. */
  dollar?: boolean;
}

const words = (text: string) => new Set(text.split(/\s+/).filter(Boolean));

const C_COMMENTS = { line: ["//"], block: [["/*", "*/"]] as [string, string][] };

const SPECS: Record<string, Spec> = {
  python: {
    line: ["#"],
    block: [],
    quotes: ['"""', "'''", '"', "'"],
    multiline: ['"""', "'''"],
    keywords: words(
      "and as assert async await break class continue def del elif else except finally for from global if import in is lambda match case nonlocal not or pass raise return try while with yield type",
    ),
    literals: words("True False None self cls"),
    types: true,
    at: true,
    prefixes: /^[rRbBfFuU]{1,2}$/,
  },
  js: {
    ...C_COMMENTS,
    quotes: ["`", '"', "'"],
    multiline: ["`"],
    keywords: words(
      "abstract as async await break case catch class const continue debugger declare default delete do else enum export extends finally for from function get if implements import in instanceof interface keyof let new of private protected public readonly return satisfies set static super switch throw try type typeof var void while with yield",
    ),
    literals: words("true false null undefined this NaN Infinity"),
    types: true,
    at: true,
  },
  go: {
    ...C_COMMENTS,
    quotes: ["`", '"', "'"],
    multiline: ["`"],
    keywords: words(
      "break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var",
    ),
    literals: words("true false nil iota"),
    types: true,
  },
  rust: {
    ...C_COMMENTS,
    quotes: ['"'],
    multiline: ['"'],
    keywords: words(
      "as async await break const continue crate dyn else enum extern fn for if impl in let loop match mod move mut pub ref return static struct super trait type unsafe use where while",
    ),
    literals: words("true false self Self None Some Ok Err"),
    types: true,
    prefixes: /^[bBrR]{1,2}$/,
  },
  clike: {
    ...C_COMMENTS,
    quotes: ['"""', '"', "'"],
    multiline: ['"""'],
    keywords: words(
      "abstract async await break case catch class const continue default do else enum extends final finally for fun func guard if implements import in interface internal let namespace new object open override package private protected public return sealed static struct switch this throw throws try typealias using val var virtual void when where while include define",
    ),
    literals: words("true false null nil this self super"),
    types: true,
    at: true,
  },
  shell: {
    line: ["#"],
    block: [],
    quotes: ['"', "'"],
    multiline: [],
    keywords: words("if then else elif fi for while until do done case esac in function return local export readonly set unset source exit"),
    literals: words("true false"),
    dollar: true,
  },
  css: {
    ...C_COMMENTS,
    line: [],
    quotes: ['"', "'"],
    multiline: [],
    keywords: words("!important"),
    literals: words(""),
    at: true,
    keys: /^(\s*)(-{0,2}[A-Za-z][\w-]*)(?=\s*:(?!:)(?![^;{]*\{))/,
  },
  json: {
    line: [],
    block: [],
    quotes: ['"'],
    multiline: [],
    keywords: words(""),
    literals: words("true false null"),
  },
  yaml: {
    line: ["#"],
    block: [],
    quotes: ['"', "'"],
    multiline: [],
    keywords: words(""),
    literals: words("true false null yes no on off ~"),
    keys: /^(\s*(?:-\s+)?)([\w.-]+|"[^"]*"|'[^']*')(?=\s*:(?:\s|$))/,
  },
  toml: {
    line: ["#", ";"],
    block: [],
    quotes: ['"""', "'''", '"', "'"],
    multiline: ['"""', "'''"],
    keywords: words(""),
    literals: words("true false"),
    keys: /^(\s*)([\w.-]+|"[^"]*")(?=\s*=)/,
  },
  sql: {
    line: ["--"],
    block: [["/*", "*/"]],
    quotes: ["'", '"'],
    multiline: [],
    keywords: words(
      "add all alter and as asc begin between by case check column commit constraint create cross default delete desc distinct drop else end exists foreign from full group having if in index inner insert into is join key left like limit not null offset on or order outer primary references returning right rollback select set table then transaction union unique update using values view when where with",
    ),
    literals: words("true false null"),
    caseless: true,
  },
};

/** Which tokenizer suits a file, from its name; null for anything not recognised. */
export function languageOf(path: string): string | null {
  const name = path.split("/").pop()?.toLowerCase() ?? "";
  if (name === "dockerfile" || name === "makefile" || name.startsWith(".env") || /^\.(bash|zsh)rc$/.test(name)) return "shell";
  const ext = name.includes(".") ? name.split(".").pop()! : "";
  const byExt: Record<string, string> = {
    py: "python",
    pyi: "python",
    js: "js",
    jsx: "js",
    mjs: "js",
    cjs: "js",
    ts: "js",
    tsx: "js",
    mts: "js",
    cts: "js",
    go: "go",
    rs: "rust",
    java: "clike",
    kt: "clike",
    kts: "clike",
    scala: "clike",
    swift: "clike",
    c: "clike",
    h: "clike",
    cc: "clike",
    cpp: "clike",
    hpp: "clike",
    cs: "clike",
    dart: "clike",
    sh: "shell",
    bash: "shell",
    zsh: "shell",
    css: "css",
    scss: "css",
    less: "css",
    json: "json",
    jsonc: "json",
    yml: "yaml",
    yaml: "yaml",
    toml: "toml",
    ini: "toml",
    cfg: "toml",
    sql: "sql",
    md: "markdown",
    mdx: "markdown",
    html: "markup",
    htm: "markup",
    xml: "markup",
    svg: "markup",
    vue: "markup",
  };
  return byExt[ext] ?? null;
}

const IDENT = /^[A-Za-z_$][\w$]*/;
const CSS_IDENT = /^-?[A-Za-z_][\w-]*/;
const NUMBER = /^(?:0[xX][\da-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|(?:\d[\d_]*)?\.?\d[\d_]*(?:[eE][+-]?\d+)?)[a-zA-Z%]*/;

/** Tokens of one line, merging neighbours of the same kind. */
class Out {
  tokens: Token[] = [];
  push(text: string, kind: TokenKind | null) {
    if (!text) return;
    const last = this.tokens[this.tokens.length - 1];
    if (last && last.kind === kind) last.text += text;
    else this.tokens.push({ text, kind });
  }
}

/** Scan a string from `from` (just after its opening delimiter) to its closing delimiter. */
function closeAt(text: string, from: number, end: string, escapes: boolean): number {
  for (let i = from; i < text.length; i++) {
    if (escapes && text[i] === "\\") {
      i++;
      continue;
    }
    if (text.startsWith(end, i)) return i + end.length;
  }
  return -1;
}

function tokenizeCode(text: string, spec: Spec, state: HighlightState): { tokens: Token[]; state: HighlightState } {
  const out = new Out();
  let i = 0;
  // Finish whatever the previous line left open.
  if (state) {
    const end = state.kind === "com" ? text.indexOf(state.end) : closeAt(text, 0, state.end, true);
    if (end === -1) return { tokens: [{ text, kind: state.kind }], state };
    const stop = state.kind === "com" ? end + state.end.length : end;
    out.push(text.slice(0, stop), state.kind);
    i = stop;
  } else if (spec.keys) {
    const key = spec.keys.exec(text);
    if (key) {
      out.push(key[1], null);
      out.push(key[2], "attr");
      i = key[0].length;
    }
  }
  let plain = "";
  const flush = () => {
    out.push(plain, null);
    plain = "";
  };
  while (i < text.length) {
    const rest = text.slice(i);
    const ch = text[i];
    const prev = i > 0 ? text[i - 1] : " ";
    const line = spec.line.find((start) => rest.startsWith(start) && (start !== "#" || spec !== SPECS.shell || /[\s([{;]/.test(prev) || i === 0));
    if (line) {
      flush();
      out.push(rest, "com");
      return { tokens: out.tokens, state: null };
    }
    const block = spec.block.find(([start]) => rest.startsWith(start));
    if (block) {
      flush();
      const end = text.indexOf(block[1], i + block[0].length);
      if (end === -1) {
        out.push(rest, "com");
        return { tokens: out.tokens, state: { kind: "com", end: block[1] } };
      }
      out.push(text.slice(i, end + block[1].length), "com");
      i = end + block[1].length;
      continue;
    }
    const quote = spec.quotes.find((q) => rest.startsWith(q));
    if (quote) {
      const end = closeAt(text, i + quote.length, quote, true);
      if (end === -1) {
        if (spec.multiline.includes(quote)) {
          flush();
          out.push(rest, "str");
          return { tokens: out.tokens, state: { kind: "str", end: quote } };
        }
        // An unmatched single-line quote (an apostrophe, a Rust lifetime): plain text.
        plain += ch;
        i++;
        continue;
      }
      flush();
      out.push(text.slice(i, end), "str");
      i = end;
      continue;
    }
    if (spec.at && ch === "@" && !/[\w$]/.test(prev)) {
      const name = (spec === SPECS.css ? CSS_IDENT : /^[A-Za-z_][\w.]*/).exec(text.slice(i + 1));
      if (name) {
        flush();
        out.push(`@${name[0]}`, spec === SPECS.css ? "kw" : "attr");
        i += 1 + name[0].length;
        continue;
      }
    }
    if (spec.dollar && ch === "$") {
      const name = /^(?:\{[^}]*\}|[A-Za-z_]\w*|[0-9@#?*!$-])/.exec(text.slice(i + 1));
      if (name) {
        flush();
        out.push(`$${name[0]}`, "attr");
        i += 1 + name[0].length;
        continue;
      }
    }
    if (spec === SPECS.css && ch === "#" && /^#[\da-fA-F]{3,8}\b/.test(rest)) {
      const hex = /^#[\da-fA-F]{3,8}/.exec(rest)![0];
      flush();
      out.push(hex, "num");
      i += hex.length;
      continue;
    }
    if (/\d/.test(ch) || (ch === "." && /\d/.test(text[i + 1] ?? ""))) {
      if (!/[\w$]/.test(prev)) {
        const number = NUMBER.exec(rest);
        if (number) {
          flush();
          out.push(number[0], "num");
          i += number[0].length;
          continue;
        }
      }
    }
    const ident = (spec === SPECS.css ? CSS_IDENT : IDENT).exec(rest);
    if (ident && !/[\w$]/.test(prev)) {
      const word = ident[0];
      const after = text.slice(i + word.length);
      // A string prefix: f"…", rb'…'
      if (spec.prefixes?.test(word) && spec.quotes.some((q) => after.startsWith(q))) {
        flush();
        out.push(word, "str");
        i += word.length;
        continue;
      }
      const key = spec.caseless ? word.toLowerCase() : word;
      let kind: TokenKind | null = null;
      if (spec.keywords.has(key)) kind = "kw";
      else if (spec.literals.has(key)) kind = "lit";
      else if (/^\s*\(/.test(after) && spec !== SPECS.css) kind = "fn";
      else if (spec.types && /^[A-Z][a-z0-9]/.test(word)) kind = "type";
      if (kind) {
        flush();
        out.push(word, kind);
      } else {
        plain += word;
      }
      i += word.length;
      continue;
    }
    if (spec === SPECS.css && ch === "!" && rest.toLowerCase().startsWith("!important")) {
      flush();
      out.push(rest.slice(0, 10), "kw");
      i += 10;
      continue;
    }
    plain += ch;
    i++;
  }
  flush();
  return { tokens: out.tokens, state: null };
}

function tokenizeMarkdown(text: string, state: HighlightState): { tokens: Token[]; state: HighlightState } {
  const fence = /^\s*(```|~~~)/.exec(text);
  if (state) {
    // Inside a fenced code block until the closing fence.
    return { tokens: [{ text, kind: "str" }], state: fence && fence[1] === state.end ? null : state };
  }
  if (fence) return { tokens: [{ text, kind: "str" }], state: { kind: "str", end: fence[1] } };
  if (/^\s{0,3}#{1,6}\s/.test(text)) return { tokens: [{ text, kind: "head" }], state: null };
  const out = new Out();
  const parts = text.split(/(`[^`]+`)/);
  parts.forEach((part, i) => out.push(part, i % 2 === 1 ? "str" : null));
  return { tokens: out.tokens, state: null };
}

function tokenizeMarkup(text: string, state: HighlightState): { tokens: Token[]; state: HighlightState } {
  const out = new Out();
  let i = 0;
  if (state) {
    const end = text.indexOf(state.end);
    if (end === -1) return { tokens: [{ text, kind: "com" }], state };
    out.push(text.slice(0, end + state.end.length), "com");
    i = end + state.end.length;
  }
  let inTag = false;
  while (i < text.length) {
    const rest = text.slice(i);
    if (!inTag && rest.startsWith("<!--")) {
      const end = text.indexOf("-->", i + 4);
      if (end === -1) {
        out.push(rest, "com");
        return { tokens: out.tokens, state: { kind: "com", end: "-->" } };
      }
      out.push(text.slice(i, end + 3), "com");
      i = end + 3;
      continue;
    }
    const open = !inTag && /^<\/?[A-Za-z][\w:.-]*/.exec(rest);
    if (open) {
      out.push(open[0], "tag");
      i += open[0].length;
      inTag = true;
      continue;
    }
    if (inTag) {
      const close = /^\/?>/.exec(rest);
      if (close) {
        out.push(close[0], "tag");
        i += close[0].length;
        inTag = false;
        continue;
      }
      const quote = rest[0] === '"' || rest[0] === "'" ? rest[0] : null;
      if (quote) {
        const end = text.indexOf(quote, i + 1);
        const stop = end === -1 ? text.length : end + 1;
        out.push(text.slice(i, stop), "str");
        i = stop;
        continue;
      }
      const attr = /^[A-Za-z_:@#][\w:.-]*/.exec(rest);
      if (attr) {
        out.push(attr[0], "attr");
        i += attr[0].length;
        continue;
      }
    }
    out.push(text[i], null);
    i++;
  }
  return { tokens: out.tokens, state: null };
}

/** The tokens of one line, given what the previous line left open. */
export function tokenizeLine(text: string, lang: string | null, state: HighlightState = null): { tokens: Token[]; state: HighlightState } {
  if (!lang || !text) return { tokens: [{ text, kind: null }], state };
  // Very long lines (minified files) are shown plain: colour would not help reading them.
  if (text.length > 2000) return { tokens: [{ text, kind: null }], state };
  if (lang === "markdown") return tokenizeMarkdown(text, state);
  if (lang === "markup") return tokenizeMarkup(text, state);
  const spec = SPECS[lang];
  return spec ? tokenizeCode(text, spec, state) : { tokens: [{ text, kind: null }], state };
}

/**
 * Tokens for a run of consecutive lines of one file (one side of a diff section), carrying
 * comments and multi-line strings from each line to the next.
 */
export function tokenizeLines(lines: string[], lang: string | null): Token[][] {
  let state: HighlightState = null;
  return lines.map((text) => {
    const result = tokenizeLine(text, lang, state);
    state = result.state;
    return result.tokens;
  });
}

/**
 * Making the application's own code safe to inline in the viewer page (build time only).
 *
 * Code inside a `<script>` element is cut short by `</script`, and `<!--` followed by `<script`
 * changes how the parser reads the rest. The built code can contain such text in strings or
 * regular expressions (the Markdown and HTML syntax colouring does), so each is written as an
 * equivalent escape: the same value, but not the characters the HTML parser looks for. Then the
 * page's Content-Security-Policy lets exactly this script run and nothing else.
 */
/** The same JavaScript with the sequences an HTML parser reacts to written as escapes. */
export function escapeInlineScript(code: string): string {
  return code
    .replace(/<\/(script)/gi, (_m, name: string) => `<\\/${name}`)
    .replace(/<!--/g, "<\\x21--")
    .replace(/<(script)/gi, (_m, name: string) => `<\\x${name.charCodeAt(0).toString(16)}${name.slice(1)}`);
}

/** The CSP source for one inline script: a hash of its text as the HTML parser will read it. */
export async function scriptHash(code: string): Promise<string> {
  // The parser turns CRLF and CR into LF before the browser hashes the text.
  const text = new TextEncoder().encode(code.replace(/\r\n?/g, "\n"));
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", text));
  return `'sha256-${btoa(String.fromCharCode(...digest))}'`;
}

/**
 * The policy for an exported page: nothing may load or connect, only the one inline script runs,
 * and styles are the page's own. The page cannot reach the network even if something went wrong.
 */
export async function contentSecurityPolicy(code: string): Promise<string> {
  return [
    "default-src 'none'",
    `script-src ${await scriptHash(code)}`,
    "style-src 'unsafe-inline'",
    "img-src data:",
    "font-src data:",
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");
}

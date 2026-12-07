import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";
import { contentSecurityPolicy, escapeInlineScript } from "./src/inlineScript.ts";

/**
 * The export viewer: the same application as the dashboard, built as one HTML file with its code
 * and styles inlined. The exporter later puts a run into the empty data element at the top of the
 * page (see src/embed.ts). Built into `dist` beside the dashboard, which serves it as the template.
 */
const PAGE = "viewer.html";

/**
 * After the code is inlined: make it safe to sit inside a script element, then add a
 * Content-Security-Policy that lets exactly that script run and blocks every network request.
 */
function sealViewer(): Plugin {
  return {
    name: "scriberun-seal-viewer",
    enforce: "post",
    generateBundle: {
      order: "post",
      async handler(_options, bundle) {
        const page = bundle[PAGE];
        if (!page || page.type !== "asset") throw new Error(`${PAGE} was not built.`);
        const html = String(page.source);
        // The application code is the last script on the page, after the empty data element.
        const open = html.lastIndexOf('<script type="module"');
        const start = html.indexOf(">", open) + 1;
        const end = html.lastIndexOf("</script>");
        if (open < 0 || end < start || html.slice(end).includes("<script", 1)) throw new Error("Cannot find the inlined application script.");
        const code = escapeInlineScript(html.slice(start, end));
        const policy = await contentSecurityPolicy(code);
        const meta = `\n    <meta http-equiv="Content-Security-Policy" content="${policy}" />`;
        const sealed = html.slice(0, start) + code + html.slice(end);
        const charset = sealed.indexOf("<meta charset");
        if (charset < 0) throw new Error("The viewer page lost its charset declaration.");
        const after = sealed.indexOf(">", charset) + 1;
        page.source = sealed.slice(0, after) + meta + sealed.slice(after);
      },
    },
  };
}

export default defineConfig({
  plugins: [react(), viteSingleFile(), sealViewer()],
  build: {
    outDir: "dist",
    // The dashboard's own build is already in `dist`.
    emptyOutDir: false,
    rollupOptions: { input: PAGE },
  },
});

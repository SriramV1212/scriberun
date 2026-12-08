---
name: ScribeRun
description: A local review workspace for what a coding agent changed, why, and what it affects.
colors:
  accent-dark: "#8ea2ff"
  accent-light: "#3b4fd8"
  ink-dark: "#eceef2"
  ink-light: "#16181d"
  body-dark: "#c9ced7"
  body-light: "#2f3542"
  muted-dark: "#a7aeba"
  muted-light: "#4a5261"
  subtle-dark: "#8a92a1"
  subtle-light: "#5a6373"
  canvas-dark: "#0b0c0f"
  canvas-light: "#fbfbfc"
  sidebar-dark: "#0e1014"
  sidebar-light: "#f3f4f7"
  surface-dark: "#121419"
  surface-light: "#ffffff"
  hover-dark: "#1d212a"
  hover-light: "#e8ebf0"
  border-dark: "#21252d"
  border-light: "#e2e5ea"
  border-strong-dark: "#303641"
  border-strong-light: "#c8cdd7"
  ok-dark: "#58c78a"
  ok-light: "#106b3c"
  warn-dark: "#e2b44c"
  warn-light: "#8a5a00"
  bad-dark: "#f0756d"
  bad-light: "#b02e25"
  syn-keyword-dark: "#c9a8ff"
  syn-keyword-light: "#5f24ad"
  syn-string-dark: "#9fd0ff"
  syn-string-light: "#0a4b8f"
  syn-number-dark: "#f5b97f"
  syn-number-light: "#823800"
  syn-comment-dark: "#a3aab6"
  syn-comment-light: "#474f5e"
  syn-function-dark: "#ecd58c"
  syn-function-light: "#5e4400"
  syn-type-dark: "#7ed6cf"
  syn-type-light: "#005a61"
typography:
  title:
    fontFamily: "Inter Variable, Inter, ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, sans-serif"
    fontSize: "28px"
    fontWeight: 640
    lineHeight: 1.22
    letterSpacing: "-0.024em"
  heading:
    fontFamily: "Inter Variable, Inter, ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, sans-serif"
    fontSize: "20px"
    fontWeight: 620
    lineHeight: 1.4
    letterSpacing: "-0.01em"
  subheading:
    fontFamily: "Inter Variable, Inter, ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, sans-serif"
    fontSize: "17px"
    fontWeight: 620
    lineHeight: 1.4
  body:
    fontFamily: "Inter Variable, Inter, ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, sans-serif"
    fontSize: "15px"
    fontWeight: 400
    lineHeight: 1.6
  lead:
    fontFamily: "Inter Variable, Inter, ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, sans-serif"
    fontSize: "17px"
    fontWeight: 400
    lineHeight: 1.65
  label:
    fontFamily: "Inter Variable, Inter, ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, sans-serif"
    fontSize: "14px"
    fontWeight: 500
    lineHeight: 1.5
  code:
    fontFamily: "JetBrains Mono, ui-monospace, SFMono-Regular, SF Mono, Menlo, Consolas, monospace"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: 1.55
rounded:
  sm: "5px"
  md: "8px"
  pill: "999px"
spacing:
  "1": "4px"
  "2": "8px"
  "3": "12px"
  "4": "16px"
  "5": "24px"
  "6": "36px"
  "7": "56px"
components:
  button-quiet:
    backgroundColor: "{colors.surface-dark}"
    textColor: "{colors.muted-dark}"
    rounded: "{rounded.sm}"
    height: "32px"
    padding: "0 12px"
  input-field:
    backgroundColor: "{colors.surface-dark}"
    textColor: "{colors.ink-dark}"
    rounded: "{rounded.sm}"
    height: "32px"
    padding: "0 10px"
  nav-item-current:
    backgroundColor: "{colors.hover-dark}"
    textColor: "{colors.ink-dark}"
    rounded: "6px"
    padding: "6px 8px"
---

# Design System: ScribeRun

## Overview

**Creative North Star: "The Review Desk"**

ScribeRun is where a developer sits down to understand work a coding agent already finished. The interface is a quiet desk under good light: the change itself is the subject, and everything else (navigation, labels, frames) steps back so the change can be read. It is a working tool used for long stretches, in both themes, so it favours steady contrast, dense but legible lists and a small number of type sizes over expression.

Hierarchy comes from type weight, size and space before it comes from boxes. A page has one clear title, sections introduced by plain headings, and frames only where a frame separates items in a list. Colour carries meaning, not decoration: one accent for links, selection and the agent's voice, and three status colours that always come with a word.

ScribeRun keeps two sources apart everywhere: what its hooks observed (file diffs, tool outcomes) and what the agent claims in its report. The visual language must never blur them.

**Key Characteristics:**
- Linear-like density and alignment: columns line up across rows, metadata sits on one line, numbers are tabular.
- Notion-like clarity: plain headings, readable prose at a measured width, nothing explained twice.
- Apple-like interaction quality: immediate feedback, short ease-out motion that answers an action, stable positions for repeated controls.
- Local-first: system fonts (Inter when installed), no remote assets.

## Colors

A restrained neutral palette, slightly cool, with a single periwinkle accent; the dark and light themes are tuned separately rather than inverted.

### Primary
- **Periwinkle Accent** (dark {colors.accent-dark} / light {colors.accent-light}): links, text buttons, the current selection, focus rings, the pulsing dot of a running run, and anything written in the agent's voice. Tints of it (12% in dark, 9% in light) mark the selected item and search matches.

### Neutral
- **Ink** (ink-dark / ink-light): titles, headings, primary text in lists.
- **Body** (body-dark / body-light): long explanatory text.
- **Muted** (muted-dark / muted-light): secondary text, summaries under a title.
- **Subtle** (subtle-dark / subtle-light): metadata, counts, timestamps, hints. Never used for anything a reader must act on.
- **Canvas, Sidebar, Surface** (canvas, sidebar, surface): three tonal layers. The sidebar is a second neutral layer; framed lists sit on surface.
- **Border and Strong Border** (border, border-strong): hairlines between rows and around controls.

### Status
- **Ok, Warn, Bad** (ok / warn / bad): observed outcomes and diffs (added and removed lines, exit codes, failed tool calls, high-priority items). A reported "Completed" stays neutral grey: it is the agent's claim, not a verified result.

### Named Rules
**The Word-and-Colour Rule.** A status colour never appears alone: every coloured dot or tint carries a text label, so meaning survives colour blindness and greyscale.

**The One Accent Rule.** The accent marks what is interactive, selected or agent-written. It is not used for decoration, headings or illustrations.

## Typography

**Body Font:** Inter Variable, falling back to the platform UI sans (system-ui, -apple-system, Segoe UI, Roboto).
**Code Font:** JetBrains Mono, falling back to the platform monospace.

**Character:** one well-tuned sans carries everything; monospace appears only for code, paths, commands and diff lines.

### Hierarchy
The scale is sized to stay comfortable at 90% browser zoom, the developer's default, and is the same on every page: four steps carry the hierarchy. Every size is a token (`--text-xs` 14, `--text-sm` 15, `--text-base` 16, `--text-md` 18, `--text-read` 18, `--text-lg` 20, `--text-section` 24, `--text-xl` 28, `--text-code` 15); no component uses a raw pixel or rem size.

- **Title** (640, 28px, 1.22, -0.024em): the page title, one per page. Run titles wrap to at most two lines.
- **Header** (650, 24px, `--text-section`): the Overview's five sections, the Details panel title, and in Files the file name, "Explanation" and "Code diff".
- **Subheader** (620, 20px, `--text-lg`): an impact area on the Overview, each part of a file's explanation (What this file does, What changed, Why, Logic changes, What to check, Related files) and each part of the Details panel.
- **Reading text** (400, 18px, 1.55, `--text-read`): every explanation the reader reads: the Overview's summary, impact points, steps, caveats and per-file lines; in Files, the explanation, each logic change (its title in weight 580, Before and After, Effect, Why) and related files; the Details panel's prose. One size, so a page never mixes text sizes.
- **Body and controls** (400, 16px, 1.6, `--text-base`): navigation, inputs, buttons, the run list and everything else.
- **Small** (400, 15px, `--text-sm`): file names, status words, line counts, paths, tags, hints, the file tree, the activity log and test commands. 14px (`--text-xs`) is the floor, used for marks and counts.
- **Code** (400, 15px, `--text-code`): diff lines, commands, paths and file names.

### Named Rules
**The Few Sizes Rule.** Hierarchy is carried by the tokens above. A new size needs a reason that none of them can serve.

**The 90% Rule.** Every page is checked at 90% zoom: nothing a reader needs falls below 14px, and code is never smaller than the small text.

**The No Eyebrow Rule.** No uppercase tracked labels above headings, and no decorative numbering. Numbers appear only where order is information (steps, review priority).

## Layout

A persistent left sidebar holds the brand, primary navigation (Runs), the run's views (Overview, Files) and, on Files, the file tree. The theme switch sits at its foot. It is 288px wide from 1081px and 236px down to 861px, the same on every page so content never jumps when switching views; below 861px it becomes a bar across the top.

The content area uses the available width; no page is capped at a narrow column. Each page caps itself where lines would get too long: the run list at 1600px, the Overview dashboard at 1560px, Files not at all because diffs need the width. Inside those, prose keeps a reading measure (summary points 80ch, explanations 80–90ch), so wide screens get more columns and wider code, not longer lines.

- **Runs:** a toolbar (search, repository filter, sort) above one framed table with column headings (Status, Run, Repository when there are several, Files changed, Updated). Below 1180px each row stacks title and summary above a line of facts; on phones the repository column goes.
- **Overview:** one column up to 1120px, top to bottom: Summary, System impact, Next steps, Caveats and limitations, Changed files (and Latest activity under the summary while a run is live). Sections with nothing to say are not rendered, heading included. The run header (title, status line, Export, Details and the shortcuts button) stays at the top of the window while the Overview scrolls, on a solid background with a hairline below it (from 861px; below that the sidebar is a top bar and nothing sticks). Files keeps the header in the flow, since its file header is the sticky one.
- **Files:** explorer in the sidebar; the file header, explanation and diff across the page.

Spacing follows a 4px base (4, 8, 12, 16, 24, 36, 48, 56). Groups are tight (4–8px), dashboard sections are separated by 48px, and there is more space above a heading than below it. The keyboard shortcuts button stays in the top-right corner of the content area on every page; on run pages the Details button sits beside it.

## Elevation & Depth

Flat by default. Depth comes from the three tonal layers (canvas, sidebar, surface) and hairline borders. The only shadow is on floating panels (the shortcuts popover): `0 16px 40px` at 45% black in dark and 16% slate in light.

### Named Rules
**The Flat-By-Default Rule.** Surfaces are flat at rest. Lists are framed by a single border, never by shadowed cards, and cards are never nested.

## Shapes

Gently rounded, never soft: 8px for framed lists and panels, 5px for controls, inputs, tags and kbd keys, 6px for sidebar items, fully round only for small count pills and status dots. Borders are 1px; a stronger border marks controls.

## Components

### Buttons
- **Shape:** 5px corners, 32px tall in toolbars, 26px for icon buttons.
- **Quiet (default):** surface background, strong border, muted text; hover moves to the hover surface and full ink.
- **Segmented:** two or three options in one frame (theme, diff layout); the pressed option takes the hover surface.
- **Text buttons:** accent text without a frame for in-flow actions ("Show all 6", "Clear search").

### Inputs and Selects
- **Style:** 32px tall, surface background, strong border, 5px corners, 15px text. Native selects are kept for accessibility and styled only at the frame.
- **Focus:** 2px accent outline with 2px offset, the same ring used everywhere.
- **Shortcut hint:** a kbd key inside the right edge of a filter input ("/").

### Status
- **Style:** a 7px coloured dot followed by a word (Running, Completed, Incomplete, Failed, Analysis unavailable). One status per run: "Running" while the session is live, afterwards the agent's reported outcome, or "Analysis unavailable" without a report. A normal stop is never shown. An abnormal ending (Interrupted, Errored, No recent activity) or "Report only" is added as a quieter note, never as a second pill. In the list an ordinary outcome recedes to muted text; problems and running runs keep full ink. The tooltip says where the status comes from.

### Lists
- **Run list:** one framed list, rows separated by hairlines, columns aligned across rows (status, title and summary, repository when there is more than one, files changed, time). The title is one line, the summary one muted line that continues the title rather than repeating it; a title taken from the prompt is marked "Prompt". The whole row is the link; hover takes the surface tint; j and k move between rows. Search, the repository filter and the sort live above the list and in the URL.
- **Changed files (Overview):** hairline-separated rows with 12px inner padding: status, path, the agent's one line on what changed, line counts.

### Navigation
- **Sidebar items:** 16px, weight 520, muted; hover and the current item take the hover surface and ink; the current view is marked by a sliding accent tint. View numbers (1, 2) appear as kbd hints on hover.

### Run header
Title, then one line of facts separated by a trailing middot (status and note, repository, files changed with line counts, observed failures in bad red, time). On phones the facts are spaced without dots.

To the right of the title sit the Export and Details buttons (quiet, framed, 32px; icon only on phones), then the shortcuts button.

### Overview dashboard
No boxes, rails, chips, tables or tinted panels: type, space and hairlines carry the hierarchy, and every section has the same shape: a heading (24px/650, full ink) with a quiet count beside it, and its content under it, divided from the next section by a strong hairline (`--border-strong`) with 28px above and 32px below. Four sizes only: section headings 24px, area names 20px, all running text 18px (`--text-read`, high contrast), and 15px (`--text-sm`) for the small things (file names, status words, counts, Copy). Nothing is cut off with an ellipsis: every text is whole.
- **Points:** the one list pattern: a plain bulleted (or numbered) list, one idea per bullet, capped at 84ch so lines stay readable.
- **Summary:** the report's outcome points, at the same size as every other text (18px) in full ink. A one-sentence summary is the title and is not printed again. An info button says what is the agent's report and what ScribeRun observed.
- **System impact:** one block per affected area, in the agent's order: the area's name (20px/620), a few concise technical points (what changed, then what it means), then the files to open as links. No risk or reach labels, no nested headings, nothing to expand.
- **Next steps:** a numbered list of what the developer has to do; routine steps (commit, review, continue) are never listed. No checkboxes. A command in backticks is shown as code in a frame with its own Copy button (a span of more than one word, or an assignment); a name or a file is plain code. Hidden when empty.
- **Caveats and limitations:** separate from Next steps: test commands that failed or could not run with no later run shown to cover them (marked Observed, full command), an abnormal ending, the agent's own verdict, checks it reports as failed (when ScribeRun saw the same tests fail, the agent's words follow that Observed line as one entry), work it did not finish, then its stated limitations in its order. Statements, never orders. The first six show; the rest are one control away ("Show N more"). Hidden when empty.
- **Changed files:** every changed file: Added / Modified / Deleted (the word, Added in the ok colour and Deleted in the bad colour), the path, the agent's one line on what changed in it, fixed-width line counts; the row links to the file in Files. A file whose note has no `change` says "No explanation of what changed"; its responsibility is never put in the place of that.
- **File links:** file names in mono, accent coloured, no frame; the full path is in the tooltip. A file this run did not change is muted with a dotted underline and says so to screen readers.
- **Test status:** one phrase with a dot in the run header ("2 test commands succeeded", "1 of 3 test commands failed, 1 could not run", "Test result unclear", "2 checks reported passed", "No tests run"). Each test command counts once, by its last run. Observed results say "succeeded" or "failed" only when the exit code belongs to the tests; a piped or chained command whose exit code another command decides is "unclear". A command the shell could not start (exit 126 or 127) is "could not run", not a failed test, and gets a warning dot. A failure counts as resolved only when a later passing run demonstrably covers it (same runner, directory and variables, no narrowing flag, the same or a wider target); then the label says "failed earlier" and Details names the covering run. Otherwise it stays listed as "no later run is shown to cover it": recovery is neither assumed nor denied, and the wording is a statement, not an instruction. The agent's results always say "reported". Passing never claims a whole suite. It opens the Details panel.

### Details panel
A right-side panel (up to 820px) over a dimmed page, opened by the header's Details button or `d`, closed by Escape, the close button or a click outside; focus stays inside while open and returns afterwards. It holds the prompt, tests and checks, the activity log, decisions, what the change relies on, run metadata, token usage and the raw report, in that order, divided by hairlines. Its state is in the URL (`?details=1`).

### Export dialog
A small centered dialog (up to 560px) over the same dimmed page as the Details panel, opened by the header's Export button; Escape, Cancel, the close button or a click outside close it, focus stays inside and returns to Export. It opens with a two-way segmented control for the format (Markdown, Interactive HTML), then one sentence about what that file is and that nothing is uploaded, two checkboxes with a muted hint each ("Include the agent's analysis", on; "Include the activity log, shell commands and local paths", off), a warning notice (warning tint, full-ink text) saying the prompt, the captured diffs and the agent's analysis are copied as they are and can contain sensitive code, credentials, commands or local paths whichever options are chosen, and a footer with the estimated size (and, for Markdown, tokens) and Download ("Download Markdown" or "Download HTML"). The run is read once when the dialog opens; changing an option or the format rebuilds the file without another request for the run. The HTML format also fetches the viewer page once, when first chosen. Download stays disabled until everything it needs has loaded, and a failed load is stated in the dialog.

### Saved copy (export viewer)
The exported HTML file is the same application, so every view, token and component above applies unchanged. What differs is only what a copy cannot do. A **banner** is the first element on the page: a quiet framed strip with "Saved copy" in accent weight, when it was exported, that it does not update and holds only this run, and a second muted line naming what was left out. It keeps the same right-hand clearance as the run header so it never runs under the shortcuts button. There is no Runs link, no Export button and no live updating; a run that was still going shows "In progress when exported" instead of "Running"; a copy without the agent's analysis shows "Analysis not included" and says so in place of a missing report; a copy without the activity log says so in the Details panel. Links to earlier runs of the session are not shown.

### Info buttons
Background that helps but is not needed to act (where a summary comes from, what "changed in this run" means) sits behind a small "i" button next to the heading it explains. It opens on click, tap or keyboard, never on hover alone, and closes with Escape or a click elsewhere. Messages about the current state stay visible and short.

### File explorer
The default list is only the files this run changed, with their count; the left and right arrow keys and the "x of N" pager step through them (arrows that scroll a diff section stay with it). Files the report explains without a change captured in this run, and unchanged files read for context, sit in their own collapsed groups ("Not changed in this run", "Read for context") with a one-line hint. A file is linked to an earlier run only when that run's stored capture includes it.

When the agent gave files a functional group, a two-way segmented control ("Folders" / "By function") with an info button sits under the filter; files without a group are listed under "Not grouped", so every changed file is in both views. Truncated names show the full path in a tooltip. On wide screens the sidebar can be dragged wider (or set with the arrow keys on its edge); double-click resets it.

### A file
The sticky header (name, path, observed change, pager), then two major sections under the same 24px heading row, separated by a strong divider: **Explanation** and **Code diff**. The whole explanation (responsibility, what changed, why, logic changes, what to check and related files) opens and closes with one full-width control (also `e`); it starts open and the choice is kept from file to file. Closed, the row says what it holds.

Inside the explanation every part has the same heading: 20px, weight 620, full ink, never muted. Parts come in three blocks divided by hairlines, always in this order:
- **Rows:** What this file does, What changed and Why, one under another. On wide containers (760px and up) each heading sits in a 13rem label column with its content beside it; narrower, the heading sits above its content.
- **Logic changes:** heading above, cards across the full content width so Before and After can sit side by side. Under the pair: Effect (the effect on behavior), Why and Code (the functions or classes responsible), each only when it says something the rest does not. Card titles are 15px at weight 540, one step below the heading; "Show in diff" follows the title on the same line, never pushed to the far edge.
- **Rows again:** What to check (only when it adds something the logic changes do not say), then Related files: files this one really works with, each with what passes between them. Sharing an operation does not make two files related.

Each part says what the ones before it do not: a change line, reason or check that only repeats an earlier part is left out.

Prose keeps a 76ch measure everywhere (rows, card text, Why lines); only the Before/After pair and the cards themselves take more width. Once the reader is half a screen into the diff, a floating "Back to explanation" pill appears at the bottom right.

### Diffs
Side by side by default, inline on request or when narrow. Code is coloured by language (keywords, strings, numbers, comments in italic, functions, types and property names) with `--syn-*` tokens that avoid red and green, the colours of removed and added lines, and keep 4.5:1 on added, removed and highlighted lines in both themes. Unknown languages and very long lines stay plain.

### Logic changes
Framed cards that open with a chevron; "Show in diff" is a small framed accent button with an arrow and the line it jumps to, placed right after the change's title.

### Disclosure rows
Long secondary material (token usage, raw JSON) sits in quiet disclosure rows: a chevron, a label and an optional count, closed by default.

### Observed mark
A small square and the word "Observed" in subtle text marks anything ScribeRun recorded itself on a page that is otherwise the agent's report.

## Do's and Don'ts

### Do:
- **Do** keep repeated controls (pagers, tabs, view switches, the shortcuts button) in exactly the same position whatever the content.
- **Do** say what can be clicked, filtered or expanded; never rely on discovery by accident.
- **Do** show a label, legend, tag or control only when it carries information on the current screen (a repository filter only when there is more than one repository).
- **Do** keep observed evidence and agent claims visually distinct, and say "unknown" or "not reported" instead of inventing content.
- **Do** align metadata in columns and use tabular numbers for counts, sizes and times.
- **Do** design empty, loading, error, no-results and still-running states for every list and section.
- **Do** check every change in both themes, at 90% zoom, and at narrow and wide widths before calling it done.
- **Do** render a section only when it has something to say; a minimal run gets a short page, not empty headings.
- **Do** put general explanations (how changes are captured, who wrote what) behind an info button or in Details, and keep state messages one short, specific sentence.

### Don't:
- **Don't** repeat the same fact twice in one view (a summary in the title and again in the body, the same status as two pills).
- **Don't** use ambiguous one-word labels whose meaning depends on context the reader does not have.
- **Don't** add shadows, gradients, glass or decorative colour to make a section stand out.
- **Don't** stretch prose across the full width of a wide screen, and don't cap whole pages at a narrow column either: use columns.
- **Don't** arrange What this file does, What changed and Why side by side; they stay stacked, close together.
- **Don't** present a file the report mentions as a captured change unless ScribeRun observed it.
- **Don't** load fonts, icons or scripts from outside the machine.
- **Don't** use motion except to answer an action (opening, selecting, sliding to the current view), and keep it under 250ms with reduced motion respected.

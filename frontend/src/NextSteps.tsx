/**
 * Next steps: what the developer has to do for the change to work (run a migration, rebuild a
 * container, set a variable, check something by hand). A plain numbered list: nothing to tick off.
 * A command the agent put in backticks is easy to see and has its own Copy button. With nothing to
 * do, the section is not shown.
 */
import { useEffect, useRef, useState } from "react";
import { Section } from "./Section";

/** Copy text to the clipboard; the older selection route is the fallback (a saved copy opens from file://). */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Fall through to the older route.
  }
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    const done = document.execCommand("copy");
    area.remove();
    return done;
  } catch {
    return false;
  }
}

function CopyButton({ text }: { text: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const copy = async () => {
    setState((await copyText(text)) ? "copied" : "failed");
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setState("idle"), 2000);
  };
  return (
    <button type="button" className="link-button cmd__copy" onClick={copy} aria-label={`Copy command: ${text}`}>
      {state === "copied" ? "Copied" : state === "failed" ? "Copy failed" : "Copy"}
    </button>
  );
}

/** A span that is a command: more than one word, or an assignment such as FOO=bar. */
const isCommand = (text: string) => /\s/.test(text.trim()) || text.includes("=");

/** The text of a step with each backticked part as code, and a Copy button after each command. */
function StepText({ text }: { text: string }) {
  const parts = text.split(/`([^`\n]+)`/);
  return (
    <>
      {parts.map((part, i) => {
        if (i % 2 === 0) return part;
        return isCommand(part) ? (
          <span key={i} className="cmd">
            <code>{part}</code>
            <CopyButton text={part} />
          </span>
        ) : (
          <code key={i}>{part}</code>
        );
      })}
    </>
  );
}

export function NextSteps({ steps }: { steps: string[] }) {
  if (steps.length === 0) return null;
  return (
    <Section labelledBy="steps-title" title="Next steps">
      <ol className="points points--steps" aria-label="Next steps">
        {steps.map((step, i) => (
          <li key={i}>
            <StepText text={step} />
          </li>
        ))}
      </ol>
    </Section>
  );
}

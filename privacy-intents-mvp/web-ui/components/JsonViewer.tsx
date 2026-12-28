"use client";

import { useMemo } from "react";
import { cx } from "@/lib/cn";

interface Token {
  text: string;
  className?: string;
}

const TOKEN_RE =
  /("(?:\\.|[^"\\])*")(\s*:)?|\b(true|false|null)\b|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g;

function tokenizeJson(text: string): Token[] {
  const tokens: Token[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  TOKEN_RE.lastIndex = 0;
  while ((match = TOKEN_RE.exec(text)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({ text: text.slice(lastIndex, match.index) });
    }
    if (match[2]) {
      tokens.push({ text: match[1], className: "text-sky-300" });
      tokens.push({ text: match[2], className: "text-zinc-500" });
    } else if (match[3]) {
      const value = match[3];
      tokens.push({
        text: value,
        className: value === "null" ? "text-zinc-500" : "text-indigo-300",
      });
    } else if (match[4]) {
      tokens.push({ text: match[4], className: "text-amber-300" });
    } else {
      tokens.push({ text: match[0], className: "text-emerald-300" });
    }
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < text.length) {
    tokens.push({ text: text.slice(lastIndex) });
  }
  return tokens;
}

export function JsonViewer({
  value,
  className,
  maxHeightClass = "max-h-72",
}: {
  value: unknown;
  className?: string;
  maxHeightClass?: string;
}) {
  const text = useMemo(() => {
    if (typeof value === "string") return value;
    try {
      return JSON.stringify(value, null, 2) ?? "null";
    } catch {
      return "[unserializable payload]";
    }
  }, [value]);
  const tokens = useMemo(() => tokenizeJson(text), [text]);

  return (
    <pre
      className={cx(
        "thin-scrollbar overflow-auto rounded-lg border border-white/[0.06] bg-[#060910]/90 p-3 font-mono text-[11px] leading-relaxed tabular-nums",
        maxHeightClass,
        className,
      )}
    >
      <code>
        {tokens.map((token, index) => (
          <span key={index} className={token.className}>
            {token.text}
          </span>
        ))}
      </code>
    </pre>
  );
}

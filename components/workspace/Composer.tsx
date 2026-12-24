"use client";

import { Sender } from "@ant-design/x";
import { PencilLine } from "lucide-react";
import { cn } from "./utils";

type Props = {
  value: string;
  onChange: (value: string) => void;
  onSubmit: (text: string) => void;
  busy: boolean;
  onStop: () => void;
  mode: "create" | "modify" | "waiting";
  placeholder: string;
  hint: string;
  suggestions?: string[];
  activeVersionSeq?: number | null;
  maxLength?: number;
  loadingLabel?: string;
};

export default function Composer({
  value,
  onChange,
  onSubmit,
  busy,
  onStop,
  mode,
  placeholder,
  hint,
  suggestions = [],
  activeVersionSeq,
  maxLength = 2000,
  loadingLabel = "停止生成",
}: Props) {
  const waiting = mode === "waiting";
  return (
    <div className="shrink-0 border-t border-line bg-panel/95 px-3 pb-3 pt-2.5 backdrop-blur sm:px-4 sm:pb-4">
      {activeVersionSeq && !waiting && (
        <div className="mb-2 flex items-center gap-1.5">
          <span className="inline-flex items-center gap-1 rounded-full bg-brand-soft px-2 py-0.5 text-[11px] font-medium text-brand">
            <PencilLine size={11} aria-hidden="true" />
            修改当前应用 · v{activeVersionSeq}
          </span>
        </div>
      )}

      {!busy && !value && suggestions.length > 0 && !waiting && (
        <div className="mb-2 flex flex-wrap gap-1.5">
          {suggestions.map((text) => (
            <button
              key={text}
              type="button"
              onClick={() => onChange(text)}
              className="rounded-full border border-line bg-subtle px-2.5 py-1 text-xs text-muted transition hover:border-brand/40 hover:bg-brand-soft hover:text-brand"
            >
              {text}
            </button>
          ))}
        </div>
      )}

      <div
        className={cn(
          "rounded-2xl border bg-panel p-1.5 shadow-[0_2px_12px_rgba(15,23,42,0.06)] transition",
          waiting && !busy
            ? "border-line"
            : "border-line focus-within:border-brand/45 focus-within:shadow-[0_2px_16px_rgba(15,118,110,0.12)]",
        )}
      >
        <Sender
          className="composer-sender"
          value={value}
          onChange={(v) => onChange(String(v ?? "").slice(0, maxLength))}
          onSubmit={(message) => {
            if (typeof message === "string") onSubmit(message);
          }}
          onCancel={onStop}
          loading={busy}
          disabled={waiting && !busy}
          readOnly={waiting || busy}
          placeholder={placeholder}
          autoSize={{ minRows: 1, maxRows: 6 }}
          submitType="enter"
          suffix={(_, { components }) =>
            busy ? (
              <components.LoadingButton aria-label={loadingLabel} title={loadingLabel} />
            ) : (
              <components.SendButton aria-label="发送" title="发送" />
            )
          }
          footer={
            <div className="flex items-center justify-between gap-3 text-[11px] text-faint">
              <span className="min-w-0 truncate">{hint}</span>
              <span className="shrink-0 tabular-nums">
                {value.length}/{maxLength}
              </span>
            </div>
          }
        />
      </div>
    </div>
  );
}

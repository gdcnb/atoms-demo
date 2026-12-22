"use client";

import { Conversations } from "@ant-design/x";
import { Atom, MessageSquare, Plus, X } from "lucide-react";
import type { Project } from "./types";
import { formatRelative } from "./utils";

type Props = {
  projects: Project[];
  activeId: string | null;
  busy: boolean;
  onNew: () => void;
  onOpen: (id: string) => void;
  onClose?: () => void;
};

export default function Sidebar({ projects, activeId, busy, onNew, onOpen, onClose }: Props) {
  const items = projects.map((p) => ({
    key: p.id,
    label: (
      <div className="flex min-w-0 flex-col gap-0.5 py-0.5">
        <span className="truncate text-sm font-medium">{p.title}</span>
        <span className="text-[11px] font-normal text-faint">
          {p.version_count ?? 0} 个版本 · {formatRelative(p.updated_at ?? p.created_at)}
        </span>
      </div>
    ),
    icon: <MessageSquare size={15} className="mt-0.5 shrink-0" aria-hidden="true" />,
  }));

  return (
    <div className="flex h-full min-h-0 flex-col bg-panel">
      <div className="flex h-14 shrink-0 items-center gap-2.5 border-b border-line px-4">
        <div className="grid size-8 shrink-0 place-items-center rounded-xl bg-ink text-white" aria-hidden="true">
          <Atom size={17} />
        </div>
        <div className="min-w-0 flex-1">
          <div className="truncate text-[15px] font-semibold tracking-tight">Atoms Demo</div>
          <div className="truncate text-[11px] text-faint">AI 应用工作台</div>
        </div>
        {onClose && (
          <button
            type="button"
            aria-label="关闭侧栏"
            onClick={onClose}
            className="grid size-8 place-items-center rounded-lg text-muted hover:bg-subtle lg:hidden"
          >
            <X size={16} />
          </button>
        )}
      </div>

      <div className="p-3">
        <button
          type="button"
          disabled={busy}
          onClick={onNew}
          className="flex w-full items-center justify-center gap-2 rounded-xl border border-line bg-white px-3 py-2.5 text-sm font-medium text-ink shadow-[0_1px_2px_rgba(15,23,42,0.04)] transition hover:border-line-strong hover:bg-subtle disabled:opacity-40"
        >
          <Plus size={16} aria-hidden="true" />
          新建应用
        </button>
      </div>

      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto px-2 pb-4">
        {projects.length > 0 ? (
          <>
            <div className="px-2 pb-1.5 pt-1 text-[11px] font-medium uppercase tracking-wide text-faint">我的应用</div>
            <Conversations
              items={items}
              activeKey={activeId ?? undefined}
              onActiveChange={(key) => {
                if (!busy) onOpen(String(key));
              }}
              className="ws-conversations"
              styles={{
                root: { background: "transparent", padding: 0 },
                item: { borderRadius: 10, padding: "8px 10px", marginBottom: 4 },
              }}
            />
          </>
        ) : (
          <div className="px-3 py-6 text-center text-xs leading-relaxed text-faint">
            还没有应用
            <br />
            从预置项目开始，或描述一个想法
          </div>
        )}
      </div>

      <div className="border-t border-line px-4 py-3 text-[11px] leading-relaxed text-faint">
        无需注册 · 数据保存在当前浏览器身份下
      </div>
    </div>
  );
}

"use client";

import { Prompts, Welcome } from "@ant-design/x";
import { ArrowUpRight, CalendarCheck, Lightbulb, Sparkles, Timer, Wallet } from "lucide-react";
import type { Seed } from "./types";
import { EXAMPLES } from "./utils";

type Props = {
  seeds: Seed[];
  busy: boolean;
  onOpenSeed: (slug: string) => void;
  onPickExample: (text: string) => void;
};

const SEED_ICONS: Record<string, React.ReactNode> = {
  ledger: <Wallet size={19} aria-hidden="true" />,
  pomodoro: <Timer size={19} aria-hidden="true" />,
  habit: <CalendarCheck size={19} aria-hidden="true" />,
};

export default function HomeWelcome({ seeds, busy, onOpenSeed, onPickExample }: Props) {
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-7 px-5 py-8 sm:px-8 sm:py-10">
      <Welcome
        variant="borderless"
        icon={
          <div className="grid size-12 place-items-center rounded-2xl bg-brand-soft text-brand">
            <Sparkles size={22} aria-hidden="true" />
          </div>
        }
        title="今天想做点什么应用？"
        description="描述你的想法，我会先规划步骤，再生成可直接使用的网页应用；之后还能随时修改，改坏了可以回退，数据不会丢。"
        styles={{ title: { fontSize: 24, fontWeight: 650, letterSpacing: "-0.02em" } }}
      />

      {seeds.length > 0 && (
        <section aria-labelledby="seeds-heading">
          <div className="mb-3 flex items-baseline justify-between gap-3">
            <h2 id="seeds-heading" className="text-sm font-semibold text-ink">预置项目</h2>
            <span className="text-xs text-faint">打开即可使用，每位访客独立副本</span>
          </div>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {seeds.map((seed) => (
              <button
                key={seed.slug}
                type="button"
                disabled={busy}
                onClick={() => onOpenSeed(seed.slug)}
                className="group flex flex-col rounded-2xl border border-line bg-panel p-4 text-left shadow-[0_1px_2px_rgba(15,23,42,0.04)] transition hover:-translate-y-0.5 hover:border-brand/40 hover:shadow-[0_6px_20px_rgba(15,23,42,0.07)] disabled:pointer-events-none disabled:opacity-50"
              >
                <div className="flex w-full items-start justify-between gap-3">
                  <span className="grid size-10 place-items-center rounded-xl bg-brand-soft text-brand">
                    {SEED_ICONS[seed.slug] ?? <Sparkles size={18} aria-hidden="true" />}
                  </span>
                  <ArrowUpRight size={16} className="text-faint transition group-hover:text-brand" aria-hidden="true" />
                </div>
                <span className="mt-3 text-[15px] font-semibold text-ink">{seed.title}</span>
                <span className="mt-1 text-xs leading-relaxed text-muted">{seed.description}</span>
              </button>
            ))}
          </div>
        </section>
      )}

      <section aria-labelledby="examples-heading">
        <h2 id="examples-heading" className="sr-only">示例需求</h2>
        <Prompts
          title={
            <span className="flex items-center gap-1.5 text-sm font-semibold text-ink">
              <Lightbulb size={15} className="text-warn" aria-hidden="true" />
              示例需求
              <span className="ml-1 text-xs font-normal text-faint">点击填入输入框</span>
            </span>
          }
          vertical
          items={EXAMPLES.map((text, i) => ({
            key: `example-${i}`,
            label: text,
          }))}
          onItemClick={({ data }) => {
            const index = Number(String(data.key).replace("example-", ""));
            const text = EXAMPLES[index];
            if (text) onPickExample(text);
          }}
          styles={{
            list: { gap: 8 },
            item: { borderRadius: 12, border: "1px solid var(--color-line)", background: "var(--color-panel)" },
            itemContent: { padding: "9px 12px" },
          }}
        />
      </section>
    </div>
  );
}

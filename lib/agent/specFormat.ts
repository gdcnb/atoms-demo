export type GenerationSpec = {
  title: string;
  views: { id: string; name: string; purpose?: string }[];
  data: { key: string; shape?: string; default?: unknown }[];
  controls: { id: string; label: string; action?: string }[];
  states: string[];
  interactions: { trigger: string; feedback: string }[];
  design: { direction?: string; palette?: string[]; font?: string };
};

const clean = (value: unknown, max: number) => (typeof value === "string" ? value.trim().slice(0, max) : "");
const list = (value: unknown) => (Array.isArray(value) ? value : []);
const ID_RE = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/;
const KEY_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,59}$/;

function sanitizeSpec(raw: unknown): GenerationSpec | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const title = clean(obj.title, 60);
  if (!title) return null;

  const seenView = new Set<string>();
  const views = list(obj.views)
    .map((item) => {
      if (!item || typeof item !== "object") return null;
      const v = item as Record<string, unknown>;
      const id = clean(v.id, 40);
      const name = clean(v.name, 40);
      if (!ID_RE.test(id) || !name || seenView.has(id)) return null;
      seenView.add(id);
      const purpose = clean(v.purpose, 80);
      return { id, name, ...(purpose ? { purpose } : {}) };
    })
    .filter((v): v is NonNullable<typeof v> => Boolean(v))
    .slice(0, 4);

  const seenKey = new Set<string>();
  const data = list(obj.data)
    .map((item) => {
      if (!item || typeof item !== "object") return null;
      const d = item as Record<string, unknown>;
      const key = clean(d.key, 60);
      if (!KEY_RE.test(key) || seenKey.has(key)) return null;
      seenKey.add(key);
      const shape = clean(d.shape, 80);
      let fallback: unknown;
      if ("default" in d && d.default !== undefined) {
        try {
          if (JSON.stringify(d.default)?.length <= 200) fallback = d.default;
        } catch {}
      }
      return { key, ...(shape ? { shape } : {}), ...(fallback !== undefined ? { default: fallback } : {}) };
    })
    .filter((d): d is NonNullable<typeof d> => Boolean(d))
    .slice(0, 6);

  const seenControl = new Set<string>();
  const controls = list(obj.controls)
    .map((item) => {
      if (!item || typeof item !== "object") return null;
      const c = item as Record<string, unknown>;
      const id = clean(c.id, 40);
      if (!ID_RE.test(id) || seenControl.has(id)) return null;
      seenControl.add(id);
      const label = clean(c.label, 40) || id;
      const action = clean(c.action, 80);
      return { id, label, ...(action ? { action } : {}) };
    })
    .filter((c): c is NonNullable<typeof c> => Boolean(c))
    .slice(0, 12);

  const states = Array.from(new Set(list(obj.states).map((s) => clean(s, 20)).filter(Boolean))).slice(0, 8);
  const interactions = list(obj.interactions)
    .map((item) => {
      if (!item || typeof item !== "object") return null;
      const i = item as Record<string, unknown>;
      const trigger = clean(i.trigger, 60);
      const feedback = clean(i.feedback, 140);
      return trigger && feedback ? { trigger, feedback } : null;
    })
    .filter((i): i is NonNullable<typeof i> => Boolean(i))
    .slice(0, 8);

  const designRaw = obj.design && typeof obj.design === "object" && !Array.isArray(obj.design)
    ? obj.design as Record<string, unknown>
    : {};
  const direction = clean(designRaw.direction, 80);
  const palette = list(designRaw.palette)
    .map((c) => clean(c, 16))
    .filter((c) => /^#[0-9a-fA-F]{3,8}$/.test(c))
    .slice(0, 6);
  const font = clean(designRaw.font, 30);

  return {
    title,
    views,
    data,
    controls,
    states,
    interactions,
    design: { ...(direction ? { direction } : {}), ...(palette.length ? { palette } : {}), ...(font ? { font } : {}) },
  };
}

export function parseGenerationSpec(text: string): GenerationSpec | null {
  if (!text) return null;
  const body = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
  const start = body.indexOf("{");
  const end = body.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return sanitizeSpec(JSON.parse(body.slice(start, end + 1)));
  } catch {
    return null;
  }
}

export function formatSpecForPrompt(spec: GenerationSpec) {
  return `\n\n页面实现规格（必须逐项实现：控件 id 原样写入对应元素的 id 属性，按钮/输入文案与规格一致，数据键用于 appStorage；视觉方向与交互反馈按规格设计）：\n${JSON.stringify(spec, null, 2)}`;
}

export function formatSpecBlock(spec: GenerationSpec) {
  return `页面实现规格（生成代码已按此实现；编写验收流程时优先使用规格里的控件 id 与文案，规格未覆盖的行为以当前 HTML 为准）：\n${JSON.stringify(spec)}`;
}

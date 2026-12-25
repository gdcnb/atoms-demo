export type ChatMessage = { role: "system" | "user" | "assistant"; content: string };
export type ModelTier = "default" | "strong";
export type Completion = {
  text: string;
  finishReason: string;
  promptTokens: number;
  completionTokens: number;
  model?: string;
  tier?: ModelTier;
};

export type ResolvedModel = {
  requested: ModelTier;
  tier: ModelTier;
  model: string;
  effort: string;
};

// 默认模型来自 LLM_MODEL；强模型用于困难重试（LLM_ESCALATION_MODEL，DeepSeek 接口默认 deepseek-v4-pro，off/none 可关闭）
export function resolveModelTier(requested: ModelTier = "default"): ResolvedModel {
  const baseModel = process.env.LLM_MODEL ?? "";
  const baseUrl = process.env.LLM_BASE_URL ?? "";
  const baseEffort = process.env.LLM_REASONING_EFFORT ?? (baseUrl.includes("deepseek") ? "none" : "");
  let model = baseModel;
  let tier: ModelTier = "default";
  if (requested === "strong") {
    const raw = (process.env.LLM_ESCALATION_MODEL ?? "").trim();
    const disabled = /^(off|none|false|0)$/i.test(raw);
    let candidate = disabled ? "" : raw;
    if (!candidate && !disabled && baseUrl.includes("deepseek")) candidate = "deepseek-v4-pro";
    if (candidate && candidate !== baseModel) {
      model = candidate;
      tier = "strong";
    }
  }
  const effort = tier === "strong"
    ? (process.env.LLM_ESCALATION_REASONING_EFFORT ?? baseEffort)
    : baseEffort;
  return { requested, tier, model, effort };
}

export function escalationAvailable() {
  return resolveModelTier("strong").tier === "strong";
}

// OpenAI 兼容接口的流式调用
export async function streamChat(
  messages: ChatMessage[],
  onDelta: (chunk: string) => void,
  signal?: AbortSignal,
  options?: { tier?: ModelTier; maxTokens?: number },
): Promise<Completion> {
  const { LLM_BASE_URL, LLM_API_KEY } = process.env;
  const resolved = resolveModelTier(options?.tier ?? "default");
  if (!LLM_BASE_URL || !LLM_API_KEY || !resolved.model) throw new Error("服务器未配置模型接口");

  const timeout = AbortSignal.timeout(240_000);
  const res = await fetch(`${LLM_BASE_URL.replace(/\/$/, "")}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${LLM_API_KEY}` },
    body: JSON.stringify({
      model: resolved.model,
      messages,
      stream: true,
      stream_options: { include_usage: true },
      max_tokens: options?.maxTokens ?? 16000,
      ...(resolved.effort ? { reasoning_effort: resolved.effort } : {}),
    }),
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (!res.ok || !res.body) throw new Error(`模型接口返回 ${res.status}`);

  const result: Completion = {
    text: "", finishReason: "", promptTokens: 0, completionTokens: 0,
    model: resolved.model, tier: resolved.tier,
  };
  let buffer = "";
  for await (const chunk of res.body.pipeThrough(new TextDecoderStream()) as unknown as AsyncIterable<string>) {
    buffer += chunk;
    const lines = buffer.split("\n");
    buffer = lines.pop()!;
    for (const line of lines) {
      const data = line.startsWith("data:") ? line.slice(5).trim() : "";
      if (!data || data === "[DONE]") continue;
      const json = JSON.parse(data);
      const choice = json.choices?.[0];
      const delta: string = choice?.delta?.content ?? "";
      if (delta) { result.text += delta; onDelta(delta); }
      if (choice?.finish_reason) result.finishReason = choice.finish_reason;
      if (json.usage) {
        result.promptTokens = json.usage.prompt_tokens;
        result.completionTokens = json.usage.completion_tokens;
      }
    }
  }
  return result;
}

export type ChatMessage = { role: "system" | "user" | "assistant"; content: string };
export type Completion = { text: string; finishReason: string; promptTokens: number; completionTokens: number };

// OpenAI 兼容接口的流式调用
export async function streamChat(messages: ChatMessage[], onDelta: (chunk: string) => void, signal?: AbortSignal): Promise<Completion> {
  const { LLM_BASE_URL, LLM_API_KEY, LLM_MODEL } = process.env;
  if (!LLM_BASE_URL || !LLM_API_KEY || !LLM_MODEL) throw new Error("服务器未配置模型接口");

  // DeepSeek 默认开启高强度思考，生成慢且占输出额度；默认关闭，可用环境变量调整
  const effort = process.env.LLM_REASONING_EFFORT ?? (LLM_BASE_URL.includes("deepseek") ? "none" : "");
  const timeout = AbortSignal.timeout(240_000);

  const res = await fetch(`${LLM_BASE_URL.replace(/\/$/, "")}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${LLM_API_KEY}` },
    body: JSON.stringify({ model: LLM_MODEL, messages, stream: true, stream_options: { include_usage: true }, max_tokens: 16000, ...(effort && { reasoning_effort: effort }) }),
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (!res.ok || !res.body) throw new Error(`模型接口返回 ${res.status}`);

  const result: Completion = { text: "", finishReason: "", promptTokens: 0, completionTokens: 0 };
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

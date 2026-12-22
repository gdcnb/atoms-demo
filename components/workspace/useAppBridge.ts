"use client";

import { useEffect, useRef, type RefObject } from "react";
import { APP_KEY_MAX, APP_VALUE_MAX } from "@/lib/preview";

type Options = {
  iframeRef: RefObject<HTMLIFrameElement | null>;
  dataRef: RefObject<Record<string, unknown>>;
  enabled: boolean;
  putUrl: string;
  onAppError: (message: string) => void;
};

// 父页面的 postMessage 桥接：校验 event.source，只处理 appStorage get/set 与运行时报错
export function useAppBridge({ iframeRef, dataRef, enabled, putUrl, onAppError }: Options) {
  const writes = useRef<Promise<void>>(Promise.resolve());

  useEffect(() => {
    if (!enabled) return;
    const reply = (id: unknown, payload: object) => {
      iframeRef.current?.contentWindow?.postMessage({ type: "app-storage-result", id, ...payload }, "*");
    };
    async function onMessage(event: MessageEvent) {
      const frame = iframeRef.current;
      if (!frame || event.source !== frame.contentWindow) return;
      const msg = event.data;
      if (!msg || typeof msg !== "object") return;

      if (msg.type === "app-error") {
        const text = typeof msg.message === "string" && msg.message.trim() ? msg.message.trim().slice(0, 500) : "脚本执行出错";
        onAppError(text);
        return;
      }

      if (msg.type === "app-storage-get") {
        const key = msg.key;
        if (typeof key !== "string" || !key || key.length > APP_KEY_MAX) return reply(msg.id, { ok: false, error: "无效的数据键" });
        const value = Object.prototype.hasOwnProperty.call(dataRef.current, key) ? dataRef.current[key] : null;
        return reply(msg.id, { ok: true, value });
      }

      if (msg.type === "app-storage-set") {
        const { id, key, value } = msg;
        if (typeof key !== "string" || !key || key.length > APP_KEY_MAX) return reply(id, { ok: false, error: "无效的数据键" });
        let serialized: string | undefined;
        try { serialized = JSON.stringify(value); } catch {}
        if (serialized === undefined) return reply(id, { ok: false, error: "数据无法保存" });
        if (serialized.length > APP_VALUE_MAX) return reply(id, { ok: false, error: "单条数据过大" });
        const task = writes.current.then(async () => {
          try {
            const res = await fetch(putUrl, {
              method: "PUT",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ key, value }),
            });
            if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? "保存失败");
            dataRef.current[key] = JSON.parse(serialized!);
            reply(id, { ok: true, value: null });
          } catch (e) {
            reply(id, { ok: false, error: e instanceof Error ? e.message : "保存失败" });
          }
        });
        writes.current = task.catch(() => {});
      }
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [enabled, putUrl, iframeRef, dataRef, onAppError]);
}

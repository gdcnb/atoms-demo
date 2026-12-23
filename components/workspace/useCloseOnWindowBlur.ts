"use client";

import { useEffect } from "react";

// 预览 iframe 内的点击不会冒泡到父文档，antd Popover 的 document 级
// outside-click 监听收不到，弹层不会关闭。焦点移入 iframe（或切走窗口）
// 时父窗口触发 blur，借此补上关闭逻辑。
export function useCloseOnWindowBlur(open: boolean, close: () => void) {
  useEffect(() => {
    if (!open) return;
    const onBlur = () => close();
    window.addEventListener("blur", onBlur);
    return () => window.removeEventListener("blur", onBlur);
  }, [open, close]);
}

"use client";

import { XProvider } from "@ant-design/x";

export default function Providers({ children }: { children: React.ReactNode }) {
  return (
    <XProvider
      theme={{
        token: {
          colorPrimary: "#0f766e",
          colorInfo: "#0f766e",
          borderRadius: 10,
          fontFamily: "inherit",
          fontSize: 14,
        },
      }}
    >
      {children}
    </XProvider>
  );
}

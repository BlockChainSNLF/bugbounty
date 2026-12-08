"use client";

import "@rainbow-me/rainbowkit/styles.css";

import { RainbowKitProvider, darkTheme, lightTheme } from "@rainbow-me/rainbowkit";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { useState } from "react";
import { WagmiProvider } from "wagmi";

import { wagmiConfig } from "../lib/wagmi";

const walletTheme = {
  lightMode: lightTheme({ accentColor: "#0b5d63", accentColorForeground: "#ffffff", borderRadius: "small", overlayBlur: "small" }),
  darkMode: darkTheme({ accentColor: "#5fb3ad", accentColorForeground: "#061a1b", borderRadius: "small", overlayBlur: "small" }),
};

export function Providers({ children }: { children: ReactNode }) {
  const [queryClient] = useState(() => new QueryClient());

  return (
    <WagmiProvider config={wagmiConfig}>
      <QueryClientProvider client={queryClient}>
        <RainbowKitProvider
          theme={walletTheme}
          modalSize="compact"
          appInfo={{ disclaimer: () => null }}
        >
          {children}
        </RainbowKitProvider>
      </QueryClientProvider>
    </WagmiProvider>
  );
}

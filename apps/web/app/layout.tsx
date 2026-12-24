import type { Metadata } from "next";
import type { ReactNode } from "react";
import MotionBoot from "@/components/MotionBoot";
import "./globals.css";

export const metadata: Metadata = {
  title: "Passport 402 — cross-chain payment gate for agent APIs",
  description:
    "An AI agent pays 0.25 test USDC on Arbitrum Sepolia. A Stellar API checks the payment on-chain and answers. Testnet only.",
  icons: { icon: "/favicon.svg" },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        {children}
        <MotionBoot />
      </body>
    </html>
  );
}

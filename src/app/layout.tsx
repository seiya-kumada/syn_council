import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "SynCouncil",
  description: "複数の生成AIによる議論を司会AIが進行するローカルアプリ",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="ja">
      <body>{children}</body>
    </html>
  );
}

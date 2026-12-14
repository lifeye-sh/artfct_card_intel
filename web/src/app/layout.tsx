import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "ARTFCT Card-Intel · 卡库 Web 管理系统",
  description: "ARTFCT 独立卡库数据底座、图鉴所见即所得维护工作台、OSS 媒体中心与 SQLite 迁移控制台",
};

const THEME_INIT_SCRIPT = `
(function() {
  try {
    var saved = localStorage.getItem('card-intel-theme');
    if (saved === 'dark' || (!saved && window.matchMedia('(prefers-color-scheme: dark)').matches)) {
      document.documentElement.classList.add('dark');
    }
  } catch (e) {}
})();
`;

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-CN" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body className="min-h-screen antialiased">{children}</body>
    </html>
  );
}

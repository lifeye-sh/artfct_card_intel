import type { Metadata } from "next";
import { AdminLocaleProvider } from "@/components/AdminLocaleProvider";
import "./globals.css";

export const metadata: Metadata = {
  title: "ARTFCT Card-Intel · 卡庫管理中台",
  description: "ARTFCT 獨立卡庫數據底座、單卡與原封卡盒圖鑑所見即所得維護工作台、OSS 媒體中心與 PG18 遷移控制台",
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
    <html lang="zh-HK" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body className="min-h-screen antialiased">
        <AdminLocaleProvider>{children}</AdminLocaleProvider>
      </body>
    </html>
  );
}

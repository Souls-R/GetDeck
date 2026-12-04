import type { Metadata, Viewport } from "next";
import "./globals.css";
import { I18nProvider } from "./i18n";

export const metadata: Metadata = {
  title: "GetDeck - Master Duel 卡组识别",
  description: "上传Master Duel卡组截图，自动识别卡组内容",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-CN">
      <body className="antialiased">
        <script
          dangerouslySetInnerHTML={{
            __html: `
              (function(){
                try {
                  var l = localStorage.getItem('getdeck-locale');
                  if (l && l !== 'zh') {
                    var m = { ja: 'ja', en: 'en' };
                    if (m[l]) document.documentElement.lang = m[l];
                    document.body.dataset.i18nHide = '1';
                  }
                } catch (e) {}
              })();
            `,
          }}
        />
        <I18nProvider>{children}</I18nProvider>
      </body>
    </html>
  );
}

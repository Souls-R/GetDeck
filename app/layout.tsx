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
      <body className="antialiased" suppressHydrationWarning>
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
                try {
                  document.addEventListener('pointerdown', function(e) {
                    if (window.__getdeckHydrated) return;
                    var t = e.target;
                    if (!t || !t.closest || !t.closest('label[for="deck-upload-input"]')) return;
                    var ua = navigator.userAgent || '';
                    if (/iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) {
                      var inp = document.getElementById('deck-upload-input');
                      if (inp) inp.removeAttribute('accept');
                    }
                  }, true);
                  document.addEventListener('change', function(e) {
                    var t = e.target;
                    if (!t || t.id !== 'deck-upload-input' || window.__getdeckHydrated) return;
                    var f = t.files && t.files[0];
                    if (f) {
                      window.__getdeckPendingFile = f;
                      document.body.dataset.pendingUpload = '1';
                    }
                  }, true);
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

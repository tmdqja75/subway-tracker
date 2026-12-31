import type { Metadata, Viewport } from "next";
import "./tokens.css";
import "./globals.css";
import "./panels.css";

export const metadata: Metadata = {
  title: "Subway Tracker",
  description: "서울·부산 지하철 이동을 차분하게 안내하는 라이더 여정 서비스",
  appleWebApp: {
    capable: true,
    title: "Subway Tracker",
    statusBarStyle: "default",
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#E8EDF0" },
    { media: "(prefers-color-scheme: dark)", color: "#16212D" },
  ],
};

// Sets the theme before the first paint; hooks/use-display-settings.ts keeps it current.
const themeScript = `try{var t=JSON.parse(localStorage.getItem("display")||"{}").theme}catch(e){}
document.documentElement.dataset.theme=t==="light"||t==="dark"?t:matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light"`;

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="ko" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body>{children}</body>
    </html>
  );
}

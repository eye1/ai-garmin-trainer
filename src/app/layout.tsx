import type { Metadata } from "next";
import "./style.css";

export const metadata: Metadata = {
  title: "Outbeat — AI trainer for Garmin Connect",
  description: "Local private AI trainer grounded in normalized Garmin data",
  icons: {
    icon: [{ url: "/icon.png", type: "image/png" }],
  },
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}

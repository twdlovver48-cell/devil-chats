import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "DEVIL CHATS — Anonymous conversations",
  description: "Meet someone new. Chat without sharing your identity."
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}

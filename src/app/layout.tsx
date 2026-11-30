import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import Link from "next/link";
import { ReviewerIdentity } from "@/components/reviewer";
import { Toaster } from "@/components/ui/sonner";
import "./globals.css";

const geistSans = Geist({ variable: "--font-geist-sans", subsets: ["latin"] });
const geistMono = Geist_Mono({ variable: "--font-geist-mono", subsets: ["latin"] });

export const metadata: Metadata = {
  title: "Support Operations Console",
  description: "Review what the support agent decided, and approve or reject guarded actions.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    // Browser extensions inject attributes on <html> before hydration; this ignores only this element's attributes.
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
      suppressHydrationWarning
    >
      <body className="flex min-h-full flex-col bg-zinc-50">
        <header className="flex items-center justify-between border-b bg-white px-6 py-3">
          <Link href="/" className="font-semibold">
            Support Operations Console
          </Link>
          <ReviewerIdentity />
        </header>
        <main className="flex-1 p-6">{children}</main>
        <Toaster richColors position="top-right" />
      </body>
    </html>
  );
}

import type { Metadata } from 'next';
import { IBM_Plex_Sans, IBM_Plex_Mono } from 'next/font/google';
import './globals.css';
import { ThemeProvider } from '@/components/providers/ThemeProvider';
import { HydrationProvider } from '@/components/providers/HydrationProvider';
import { ServiceWorkerRegistrar } from '@/components/providers/ServiceWorkerRegistrar';
import { ConfigProvider } from '@/lib/config/ConfigProvider';
import { withBasePath } from '@/lib/config/target';

// Default body font — IBM Plex Sans — is exposed via two CSS vars so existing
// `var(--font-inter)` references in globals.css continue to resolve.
const ibmPlexSans = IBM_Plex_Sans({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-inter',
});

// Mono font — IBM Plex Mono — used for pills, dates, durations, shortcut chips.
const ibmPlexMono = IBM_Plex_Mono({
  subsets: ['latin'],
  weight: ['400', '500'],
  variable: '--font-mono',
});

export const metadata: Metadata = {
  title: 'Tallyx',
  description: 'Personal task management application',
  icons: {
    icon: withBasePath('/icon.svg'),
    apple: withBasePath('/apple-icon.png'),
  },
  manifest: withBasePath('/manifest.json'),
  appleWebApp: {
    capable: true,
    statusBarStyle: 'black-translucent',
    title: 'Tallyx',
  },
  formatDetection: {
    telephone: false,
  },
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <link rel="icon" href={withBasePath('/icon.svg')} type="image/svg+xml" />
        <link rel="apple-touch-icon" href={withBasePath('/icon.svg')} />
      </head>
      <body
        className={`${ibmPlexSans.variable} ${ibmPlexMono.variable} font-sans antialiased`}
        data-row-density="compact"
      >
        <ServiceWorkerRegistrar />
        <ThemeProvider
          attribute="class"
          defaultTheme="system"
          enableSystem
          disableTransitionOnChange
        >
          <HydrationProvider>
            <ConfigProvider>{children}</ConfigProvider>
          </HydrationProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}

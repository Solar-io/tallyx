import { Metadata } from 'next';
import Link from 'next/link';
import { X } from 'lucide-react';
import { SettingsNav } from '@/components/settings/SettingsNav';

export const metadata: Metadata = {
  title: 'Settings - Tallyx',
};

export default function SettingsLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <div data-settings-page className="w-full flex items-start justify-center py-8 min-h-screen bg-muted/20">
      <div
        className="w-full max-w-4xl bg-background"
        style={{
          border:
            '1px solid color-mix(in oklch, var(--border) 55%, transparent)',
          borderRadius: '8px',
          boxShadow: '0 1px 2px rgba(0,0,0,0.03)',
        }}
      >
        <div
          className="flex items-center justify-between px-6 py-4"
          style={{
            borderBottom:
              '1px solid color-mix(in oklch, var(--border) 55%, transparent)',
          }}
        >
          <h1
            className="text-foreground"
            style={{
              fontFamily: "Georgia, 'Times New Roman', serif",
              fontSize: '19px',
              fontWeight: 300,
              textTransform: 'lowercase',
              letterSpacing: '-0.01em',
            }}
          >
            settings
          </h1>
          <Link href="/" aria-label="Close settings">
            <button
              type="button"
              className="inline-flex items-center justify-center rounded-[5px] text-muted-foreground hover:text-foreground transition-colors"
              style={{
                width: '26px',
                height: '26px',
                background: 'transparent',
              }}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </Link>
        </div>
        <div className="px-6 py-6">
          <SettingsNav />
          {children}
        </div>
      </div>
    </div>
  );
}

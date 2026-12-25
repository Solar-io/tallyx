import { Metadata } from 'next';
import { LayoutSettings } from '@/components/settings/LayoutSettings';

export const metadata: Metadata = {
  title: 'Layout - Settings - Tallyx',
};

export default function LayoutPage() {
  return <LayoutSettings />;
}

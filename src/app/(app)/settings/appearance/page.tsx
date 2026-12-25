import { Metadata } from 'next';
import { AppearanceSettings } from '@/components/settings/AppearanceSettings';

export const metadata: Metadata = {
  title: 'Appearance - Settings - Tallyx',
};

export default function AppearancePage() {
  return <AppearanceSettings />;
}

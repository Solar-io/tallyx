import { BackupSettings } from '@/components/settings/BackupSettings';

export default function BackupPage() {
  return (
    <div className="space-y-6">
      <div>
        <h2
          className="text-foreground"
          style={{
            fontFamily: "Georgia, 'Times New Roman', serif",
            fontSize: '19px',
            fontWeight: 300,
            textTransform: 'lowercase',
            letterSpacing: '-0.01em',
          }}
        >
          backup & restore
        </h2>
        <p
          className="text-muted-foreground mt-1"
          style={{ fontFamily: 'var(--font-inter)', fontSize: '13px' }}
        >
          Export your tasks to a spreadsheet, keep backups, or restore one.
        </p>
      </div>

      <BackupSettings />
    </div>
  );
}

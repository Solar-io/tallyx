import { ImportSettings } from '@/components/settings/ImportSettings';

export default function ImportPage() {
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
          import
        </h2>
        <p
          className="text-muted-foreground mt-1"
          style={{ fontFamily: 'var(--font-inter)', fontSize: '13px' }}
        >
          Bring your tasks from another app. You see what will be added before anything is saved,
          and nothing you already have is changed.
        </p>
      </div>

      <ImportSettings />
    </div>
  );
}

import { DISCLAIMER_ACCEPTANCE, DISCLAIMER_SECTIONS, DISCLAIMER_SIGN_OFF } from '@/lib/disclaimer';

export function DisclaimerText() {
  return (
    <div className="space-y-3 text-sm leading-relaxed text-foreground">
      {DISCLAIMER_SECTIONS.map((s) => (
        <p key={s.title}>
          <strong>{s.title}</strong> {s.formal}
          {s.light && <em className="block text-muted-foreground">{s.light}</em>}
        </p>
      ))}
      <p>
        {DISCLAIMER_ACCEPTANCE}
        <em className="block text-muted-foreground">{DISCLAIMER_SIGN_OFF}</em>
      </p>
    </div>
  );
}

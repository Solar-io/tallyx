import { DisclaimerText } from '@/components/legal/DisclaimerText';
import { ThirdPartyLicences } from '@/components/legal/ThirdPartyLicences';
import { ReportProblemButton } from '@/components/report/ReportProblemDialog';
import { APP_VERSION } from '@/lib/changelogBundle';

const HEADING = {
  fontFamily: "Georgia, 'Times New Roman', serif",
  fontSize: '19px',
  fontWeight: 300,
  textTransform: 'lowercase',
  letterSpacing: '-0.01em',
} as const;

export default function AboutPage() {
  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-foreground" style={HEADING}>about</h2>
        <p className="mt-1 text-muted-foreground" style={{ fontSize: '13px' }}>
          Tallyx {APP_VERSION}
        </p>
      </div>
      <ReportProblemButton />
      <div className="space-y-3">
        <h3 className="text-sm font-semibold">About using Tallyx</h3>
        <DisclaimerText />
      </div>
      <ThirdPartyLicences />
    </div>
  );
}

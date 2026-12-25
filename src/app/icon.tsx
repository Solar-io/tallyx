import { ImageResponse } from 'next/og';

export const runtime = 'nodejs';
// Pure image, no request data: the static build needs it prerendered (the server build already does).
export const dynamic = 'force-static';

export default function Icon() {
  return new ImageResponse(
    (
      <div
        style={{
          fontSize: 88,
          background: '#2563eb',
          width: '100%',
          height: '100%',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          borderRadius: '100%',
          position: 'relative',
        }}
      >
        {/* Clipboard/checklist icon in white */}
        <svg
          xmlns="http://www.w3.org/2000/svg"
          viewBox="0 0 100 100"
          width="70"
          height="70"
          style={{ fill: 'white' }}
        >
          {/* Clipboard body */}
          <rect x="25" y="35" width="50" height="50" rx="2" fill="none" stroke="white" strokeWidth="2" />

          {/* Clipboard clip */}
          <rect x="38" y="15" width="24" height="15" rx="2" fill="white" />
          <circle cx="45" cy="28" r="2" fill="#2563eb" />
          <circle cx="55" cy="28" r="2" fill="#2563eb" />

          {/* Checkmark lines */}
          <line x1="33" y1="45" x2="40" y2="52" stroke="white" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          <line x1="40" y1="52" x2="55" y2="35" stroke="white" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />

          {/* Additional checklist lines */}
          <line x1="33" y1="62" x2="67" y2="62" stroke="white" strokeWidth="2" strokeLinecap="round" />
          <line x1="33" y1="75" x2="67" y2="75" stroke="white" strokeWidth="2" strokeLinecap="round" />
        </svg>
      </div>
    ),
    {
      width: 192,
      height: 192,
    }
  );
}

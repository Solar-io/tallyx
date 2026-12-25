import { NotificationSettings } from '@/components/settings/NotificationSettings';

export default function NotificationsPage() {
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
          notifications
        </h2>
        <p
          className="text-muted-foreground mt-1"
          style={{ fontFamily: 'var(--font-inter)', fontSize: '13px' }}
        >
          Manage how you receive task reminders and notifications.
        </p>
      </div>

      <NotificationSettings />
    </div>
  );
}

'use client';

import { isDeviceMode } from '@/lib/localdb/device/mode';
import { useState, useEffect } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Bell, Webhook, Loader2, XCircle } from 'lucide-react';
import { toast } from 'sonner';
import { usePushSubscription } from '@/hooks/usePushSubscription';
import { useHasServer } from '@/hooks/useHasServer';
import { useIsDesktop } from '@/hooks/useIsDesktop';
import { ReminderPermissionStatus } from './ReminderPermissionStatus';

export function NotificationSettings() {
  const queryClient = useQueryClient();
  const hasServer = useHasServer();
  const desktop = useIsDesktop();
  const {
    isSupported: pushSupported,
    isSubscribed: pushSubscribed,
    isLoading: pushLoading,
    subscribe: subscribePush,
    unsubscribe: unsubscribePush,
  } = usePushSubscription();

  const [discordUrl, setDiscordUrl] = useState('');

  const { data, isLoading } = useQuery({
    queryKey: ['notification-settings'],
    enabled: !isDeviceMode(), // server-side settings: none in a device library
    queryFn: async () => {
      const res = await fetch('/api/notifications/settings');
      if (!res.ok) throw new Error('Failed to fetch settings');
      return res.json();
    },
  });

  const updateSettings = useMutation({
    mutationFn: async (updates: { desktopEnabled?: boolean; discordEnabled?: boolean; discordWebhookUrl?: string | null }) => {
      const res = await fetch('/api/notifications/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(updates),
      });
      if (!res.ok) throw new Error('Failed to update settings');
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['notification-settings'] });
      toast.success('Settings updated');
    },
    onError: () => {
      toast.error('Failed to update settings');
    },
  });

  useEffect(() => {
    if (data?.settings?.discordWebhookUrl) {
      setDiscordUrl(data.settings.discordWebhookUrl);
    }
  }, [data]);

  const handlePushToggle = async () => {
    if (pushSubscribed) {
      await unsubscribePush();
    } else {
      const success = await subscribePush();
      if (!success) {
        toast.error('Failed to enable push notifications');
      }
    }
  };

  const handleDiscordToggle = async (enabled: boolean) => {
    if (enabled && !discordUrl) {
      toast.error('Please enter a Discord webhook URL first');
      return;
    }
    updateSettings.mutate({
      discordEnabled: enabled,
      discordWebhookUrl: enabled ? discordUrl : null,
    });
  };

  const handleDiscordSave = () => {
    if (!discordUrl) {
      toast.error('Please enter a webhook URL');
      return;
    }
    updateSettings.mutate({
      discordWebhookUrl: discordUrl,
      discordEnabled: true,
    });
  };

  if (isLoading) {
    return (
      <Card>
        <CardContent className="flex items-center justify-center py-8">
          <Loader2 className="h-6 w-6 animate-spin" />
        </CardContent>
      </Card>
    );
  }

  const settings = data?.settings || {};

  // Push and Discord are both sent by a server; without one, say how reminders do arrive.
  if (!hasServer) {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Bell className="h-5 w-5" />
            Reminders
          </CardTitle>
          <CardDescription>
            {desktop
              ? 'Reminders appear as Mac notifications while Tallyx is running, even with its window closed.'
              : 'Reminders appear while Tallyx is open in this browser.'}
          </CardDescription>
        </CardHeader>
        <ReminderPermissionStatus />
      </Card>
    );
  }

  return (
    <div className="space-y-6">
      {/* Push Notifications */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Bell className="h-5 w-5" />
            Push Notifications
          </CardTitle>
          <CardDescription>
            Receive notifications even when the app is closed
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {!pushSupported ? (
            <div className="flex items-center gap-2 text-muted-foreground">
              <XCircle className="h-4 w-4" />
              Push notifications are not supported in this browser
            </div>
          ) : (
            <div className="flex items-center justify-between">
              <div>
                <p className="font-medium">Enable Push Notifications</p>
                <p className="text-sm text-muted-foreground">
                  {pushSubscribed
                    ? 'You will receive push notifications'
                    : 'Enable to receive notifications when the app is closed'}
                </p>
              </div>
              <Switch
                checked={pushSubscribed}
                onCheckedChange={handlePushToggle}
                disabled={pushLoading}
              />
            </div>
          )}
        </CardContent>
      </Card>

      {/* Discord Integration */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Webhook className="h-5 w-5" />
            Discord Integration
          </CardTitle>
          <CardDescription>
            Send task reminders to a Discord channel
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <p className="font-medium">Enable Discord Notifications</p>
              <p className="text-sm text-muted-foreground">
                Reminders will be sent to your Discord webhook
              </p>
            </div>
            <Switch
              checked={settings.discordEnabled || false}
              onCheckedChange={handleDiscordToggle}
              disabled={updateSettings.isPending}
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="discord-webhook">Webhook URL</Label>
            <div className="flex gap-2">
              <Input
                id="discord-webhook"
                type="url"
                placeholder="https://discord.com/api/webhooks/..."
                value={discordUrl}
                onChange={(e) => setDiscordUrl(e.target.value)}
              />
              <Button
                variant="outline"
                onClick={handleDiscordSave}
                disabled={updateSettings.isPending || !discordUrl}
              >
                Save
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              Create a webhook in your Discord server settings
            </p>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

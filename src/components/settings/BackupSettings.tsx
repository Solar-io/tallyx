'use client';

import { useState, useRef } from 'react';
import { Download, Upload, AlertTriangle, CheckCircle, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { toast } from 'sonner';
import { logEvent } from '@/lib/log/appLog';
import { problemText } from '@/lib/problemText';
import { LocalBackupFolder } from './LocalBackupFolder';
import { SpreadsheetExport } from './SpreadsheetExport';
import { useHasServer } from '@/hooks/useHasServer';

class RestoreError extends Error {}

export function BackupSettings() {
  const [isExporting, setIsExporting] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const [replaceExisting, setReplaceExisting] = useState(false);
  const [showConfirmDialog, setShowConfirmDialog] = useState(false);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const hasServer = useHasServer();

  /** Downloads the current data; false (with a message) when that failed. */
  const handleExport = async (): Promise<boolean> => {
    try {
      setIsExporting(true);

      const response = await fetch('/api/backup');
      if (!response.ok) {
        throw new Error('Failed to create backup');
      }

      // Get the blob and create download link
      const blob = await response.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;

      // Get filename from Content-Disposition header or use default
      const contentDisposition = response.headers.get('Content-Disposition');
      const filenameMatch = contentDisposition?.match(/filename="(.+)"/);
      a.download = filenameMatch?.[1] || `tallyx-backup-${new Date().toISOString().split('T')[0]}.csv`;

      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.URL.revokeObjectURL(url);

      toast.success('Backup created successfully', {
        description: 'Your data has been exported to a CSV file.',
      });
      return true;
    } catch (error) {
      console.error('Export error:', error);
      logEvent('backup-failed', { error });
      toast.error('Failed to create backup', {
        description: 'Check your connection and that you are signed in, then try again.',
      });
      return false;
    } finally {
      setIsExporting(false);
    }
  };

  const handleFileSelect = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (file) {
      if (!file.name.endsWith('.csv')) {
        toast.error('Invalid file type', {
          description: 'Please select a CSV backup file.',
        });
        return;
      }
      setSelectedFile(file);
      setShowConfirmDialog(true);
    }
  };

  const handleImport = async () => {
    if (!selectedFile) return;

    try {
      setIsImporting(true);
      setShowConfirmDialog(false);

      // Replacing removes what is there: keep a copy the person holds first, or stop.
      if (replaceExisting && !(await handleExport())) {
        toast.error('Restore stopped', { description: 'The safety backup could not be saved, so nothing was changed.' });
        return;
      }

      const formData = new FormData();
      formData.append('file', selectedFile);
      formData.append('replaceExisting', String(replaceExisting));

      const response = await fetch('/api/restore', {
        method: 'POST',
        body: formData,
      });

      if (!response.ok) {
        const error = await response.json();
        throw new RestoreError(error.error || 'The restore was refused. Nothing was changed.');
      }

      const result = await response.json();
      logEvent('restore-done', { count: result.imported.tasks });

      toast.success('Backup restored successfully', {
        description: `Imported ${result.imported.tasks} tasks, ${result.imported.categories} categories, ${result.imported.tags} tags.`,
      });

      // Reload page to refresh data
      window.location.reload();
    } catch (error) {
      console.error('Restore error:', error);
      logEvent('restore-failed', { error });
      // A RestoreError carries the server's own sentence, written for the person.
      toast.error('Failed to restore backup', {
        description: error instanceof RestoreError ? error.message : problemText(error, 'Your tasks were not changed.'),
      });
    } finally {
      setIsImporting(false);
      setSelectedFile(null);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  return (
    <div className="space-y-6">
      <SpreadsheetExport />

      <LocalBackupFolder />

      {/* CSV export and restore are server routes. */}
      {hasServer && (
      <>
      {/* Export Section */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Download className="h-5 w-5" />
            Server backup file
          </CardTitle>
          <CardDescription>
            Everything the server holds, settings too, in the form Restore Backup below reads back. To read your tasks in a spreadsheet, use Export CSV above.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Button onClick={() => void handleExport()} disabled={isExporting}>
            {isExporting ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                Exporting...
              </>
            ) : (
              <>
                <Download className="mr-2 h-4 w-4" />
                Download Backup
              </>
            )}
          </Button>
        </CardContent>
      </Card>

      {/* Import Section */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Upload className="h-5 w-5" />
            Restore Backup
          </CardTitle>
          <CardDescription>
            Restore your data from a previously exported CSV backup file.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center justify-between">
            <div className="space-y-0.5">
              <Label htmlFor="replace-existing">Replace existing data</Label>
              <p className="text-sm text-muted-foreground">
                Delete all current data before importing. If disabled, backup data will be merged.
              </p>
            </div>
            <Switch
              id="replace-existing"
              checked={replaceExisting}
              onCheckedChange={setReplaceExisting}
            />
          </div>

          <div className="flex items-center gap-4">
            <input
              ref={fileInputRef}
              type="file"
              accept=".csv"
              onChange={handleFileSelect}
              className="hidden"
              id="backup-file"
            />
            <Button
              variant="outline"
              onClick={() => fileInputRef.current?.click()}
              disabled={isImporting}
            >
              {isImporting ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  Restoring...
                </>
              ) : (
                <>
                  <Upload className="mr-2 h-4 w-4" />
                  Select Backup File
                </>
              )}
            </Button>
          </div>

          {replaceExisting && (
            <div className="flex items-start gap-2 p-3 bg-amber-50 dark:bg-amber-950/50 rounded-lg border border-amber-200 dark:border-amber-800">
              <AlertTriangle className="h-5 w-5 text-amber-600 dark:text-amber-400 flex-shrink-0 mt-0.5" />
              <div className="text-sm text-amber-800 dark:text-amber-200">
                <strong>Warning:</strong> Replacing existing data will permanently delete all your current tasks, categories, and tags before importing the backup.
              </div>
            </div>
          )}
        </CardContent>
      </Card>
      </>
      )}

      {/* Confirm Dialog */}
      <AlertDialog open={showConfirmDialog} onOpenChange={setShowConfirmDialog}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {replaceExisting ? 'Replace All Data?' : 'Import Backup Data?'}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {replaceExisting ? (
                <>
                  This will <strong>replace</strong> all your current data with the backup. A safety backup of what
                  you have now is downloaded first, and nothing changes if the restore fails.
                </>
              ) : (
                <>
                  This will merge the backup data with your existing data. Duplicate items may be created.
                </>
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => setSelectedFile(null)}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleImport}
              className={replaceExisting ? 'bg-destructive text-destructive-foreground hover:bg-destructive/90' : ''}
            >
              {replaceExisting ? 'Replace & Import' : 'Import'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Info Section: describes the CSV export. */}
      {hasServer && (
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <CheckCircle className="h-5 w-5 text-green-600" />
            Backup Information
          </CardTitle>
        </CardHeader>
        <CardContent>
          <ul className="text-sm text-muted-foreground space-y-2">
            <li className="flex items-start gap-2">
              <span className="text-foreground">•</span>
              <span>Backups include: tasks, subtasks, categories, tags, and notification settings</span>
            </li>
            <li className="flex items-start gap-2">
              <span className="text-foreground">•</span>
              <span>Backups are exported in CSV format for compatibility and readability</span>
            </li>
            <li className="flex items-start gap-2">
              <span className="text-foreground">•</span>
              <span>Store backups securely - they contain all your task data</span>
            </li>
            <li className="flex items-start gap-2">
              <span className="text-foreground">•</span>
              <span>Regular backups are recommended before major changes</span>
            </li>
          </ul>
        </CardContent>
      </Card>
      )}
    </div>
  );
}

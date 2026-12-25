'use client';

import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

interface KeyboardShortcutsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

const SHORTCUT_SECTIONS = [
  {
    title: 'GLOBAL',
    shortcuts: [
      { keys: ['n'], description: 'New task' },
      { keys: ['/'], description: 'Search' },
      { keys: ['?'], description: 'Show shortcuts' },
      { keys: ['['], description: 'Toggle sidebar' },
      { keys: ['esc'], description: 'Clear selection' },
    ],
  },
  {
    title: 'NAVIGATION',
    shortcuts: [
      { keys: ['g', 'h'], description: 'Go to All Tasks' },
      { keys: ['g', 't'], description: 'Go to My Day' },
      { keys: ['g', 'i'], description: 'Go to Important' },
      { keys: ['g', 'p'], description: 'Go to Planned' },
      { keys: ['j', '↓'], description: 'Next task', either: true },
      { keys: ['k', '↑'], description: 'Previous task', either: true },
    ],
  },
  {
    title: 'TASK ACTIONS',
    shortcuts: [
      { keys: ['c'], description: 'Toggle complete' },
      { keys: ['i'], description: 'Toggle important' },
      { keys: ['a'], description: 'Archive' },
      { keys: ['del'], description: 'Delete' },
      { keys: ['↵'], description: 'Open details' },
    ],
  },
  {
    title: 'PRIORITY',
    shortcuts: [
      { keys: ['p', '1'], description: 'High' },
      { keys: ['p', '2'], description: 'Medium' },
      { keys: ['p', '3'], description: 'Low' },
      { keys: ['p', '0'], description: 'None' },
    ],
  },
  {
    title: 'DIFFICULTY',
    shortcuts: [
      { keys: ['d', 'e'], description: 'Easy' },
      { keys: ['d', 'm'], description: 'Medium' },
      { keys: ['d', 'h'], description: 'Hard' },
      { keys: ['d', '0'], description: 'None' },
    ],
  },
];

export function KeyboardShortcutsDialog({
  open,
  onOpenChange,
}: KeyboardShortcutsDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-w-2xl max-h-[80vh] overflow-y-auto"
        style={{ borderRadius: '8px' }}
      >
        <DialogHeader>
          <DialogTitle
            style={{
              fontFamily: "Georgia, 'Times New Roman', serif",
              fontSize: '19px',
              fontWeight: 300,
              textTransform: 'lowercase',
              letterSpacing: '-0.01em',
            }}
          >
            keyboard shortcuts
          </DialogTitle>
        </DialogHeader>
        <div className="grid grid-cols-2 gap-x-8 gap-y-6 mt-4">
          {SHORTCUT_SECTIONS.map((section) => (
            <div key={section.title}>
              <h3
                className="text-muted-foreground mb-3"
                style={{
                  fontFamily: 'var(--font-mono)',
                  fontSize: '9.5px',
                  letterSpacing: '0.1em',
                  textTransform: 'uppercase',
                }}
              >
                {section.title}
              </h3>
              <div className="space-y-1.5">
                {section.shortcuts.map((shortcut, idx) => (
                  <div
                    key={idx}
                    className="flex items-center justify-between"
                  >
                    <span
                      className="text-foreground"
                      style={{
                        fontFamily: 'var(--font-inter)',
                        fontSize: '13px',
                      }}
                    >
                      {shortcut.description}
                    </span>
                    <div className="flex items-center gap-1">
                      {shortcut.keys.map((key, keyIdx) => (
                        <span
                          key={keyIdx}
                          className="inline-flex items-center gap-1"
                        >
                          {keyIdx > 0 && (
                            <span
                              className="text-muted-foreground"
                              style={{
                                fontFamily: 'var(--font-mono)',
                                fontSize: '11px',
                              }}
                            >
                              {'either' in shortcut ? 'or' : 'then'}
                            </span>
                          )}
                          <span className="kbd-chip">{key}</span>
                        </span>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}

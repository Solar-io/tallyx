'use client';

import { LexicalComposer } from '@lexical/react/LexicalComposer';
import { RichTextPlugin } from '@lexical/react/LexicalRichTextPlugin';
import { ContentEditable } from '@lexical/react/LexicalContentEditable';
import { HistoryPlugin } from '@lexical/react/LexicalHistoryPlugin';
import { ListPlugin } from '@lexical/react/LexicalListPlugin';
import { LinkPlugin } from '@lexical/react/LexicalLinkPlugin';
import { MarkdownShortcutPlugin } from '@lexical/react/LexicalMarkdownShortcutPlugin';
import { TRANSFORMERS } from '@lexical/markdown';
import { LexicalErrorBoundary } from '@lexical/react/LexicalErrorBoundary';

import { HeadingNode, QuoteNode } from '@lexical/rich-text';
import { ListNode, ListItemNode } from '@lexical/list';
import { LinkNode, AutoLinkNode } from '@lexical/link';
import { CodeNode, CodeHighlightNode } from '@lexical/code';

import { ToolbarPlugin } from './plugins/ToolbarPlugin';
import { OnChangePlugin } from './plugins/OnChangePlugin';
import { cn } from '@/lib/utils';

const theme = {
  paragraph: 'mb-1 leading-relaxed',
  heading: {
    h1: 'text-xl font-bold mb-2',
    h2: 'text-lg font-semibold mb-2',
    h3: 'text-base font-medium mb-1',
  },
  list: {
    ul: 'list-disc ml-4 mb-2',
    ol: 'list-decimal ml-4 mb-2',
    listitem: 'mb-0.5',
  },
  quote: 'border-l-4 border-muted-foreground/30 pl-3 italic text-muted-foreground',
  link: 'text-primary underline cursor-pointer',
  text: {
    bold: 'font-bold',
    italic: 'italic',
    underline: 'underline',
    strikethrough: 'line-through',
    code: 'bg-muted px-1 py-0.5 rounded font-mono text-sm',
  },
  code: 'bg-muted p-2 rounded font-mono text-sm block mb-2 overflow-x-auto',
};

interface LexicalEditorProps {
  initialState?: string;
  onChange?: (state: string) => void;
  placeholder?: string;
  editable?: boolean;
  className?: string;
}

export function LexicalEditor({
  initialState,
  onChange,
  placeholder = 'Add notes...',
  editable = true,
  className,
}: LexicalEditorProps) {
  const initialConfig = {
    namespace: 'TallyxEditor',
    theme,
    onError: (error: Error) => console.error('[LexicalEditor Error]', error),
    nodes: [
      HeadingNode,
      QuoteNode,
      ListNode,
      ListItemNode,
      LinkNode,
      AutoLinkNode,
      CodeNode,
      CodeHighlightNode,
    ],
    editorState: initialState || undefined,
    editable,
  };

  return (
    <LexicalComposer initialConfig={initialConfig}>
      <div className={cn('border rounded-lg bg-background', className)}>
        {editable && <ToolbarPlugin />}
        <div className="relative p-3 min-h-[120px] max-h-[300px] overflow-y-auto">
          <RichTextPlugin
            contentEditable={
              <ContentEditable
                className="outline-none text-sm prose prose-sm dark:prose-invert max-w-none"
              />
            }
            placeholder={
              <div className="absolute top-3 left-3 text-muted-foreground/50 pointer-events-none text-sm">
                {placeholder}
              </div>
            }
            ErrorBoundary={LexicalErrorBoundary}
          />
          <HistoryPlugin />
          <ListPlugin />
          <LinkPlugin />
          <MarkdownShortcutPlugin transformers={TRANSFORMERS} />
          {onChange && <OnChangePlugin onChange={onChange} />}
        </div>
      </div>
    </LexicalComposer>
  );
}

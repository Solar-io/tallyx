'use client';

import { useRef, useEffect, useState, KeyboardEvent, useCallback, useMemo, forwardRef, useImperativeHandle } from 'react';
import { detectTokens, parseQuickAdd, type DetectedToken, type ParsedQuickAdd } from '@/lib/quickAddParser';
import type { Category } from '@/types';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Check, X } from 'lucide-react';

export interface QuickAddInputHandle {
  focus: () => void;
}

export interface QuickAddInputProps {
  value: string;
  onChange: (value: string, parsed: ParsedQuickAdd) => void;
  categories: Category[];
  placeholder?: string;
  onSubmit: () => void;
  disabled?: boolean;
  onFocus?: () => void;
  onBlur?: () => void;
}

interface PillData extends DetectedToken {
  id: string;
}

interface AutocompleteOption {
  value: string;
  display: string;
  color?: string;
  data?: unknown;
}

export const QuickAddInput = forwardRef<QuickAddInputHandle, QuickAddInputProps>(function QuickAddInput({
  value,
  onChange,
  categories,
  placeholder = 'Add a task',
  onSubmit,
  disabled = false,
  onFocus,
  onBlur,
}, ref) {
  const inputRef = useRef<HTMLInputElement>(null);

  useImperativeHandle(ref, () => ({
    focus: () => inputRef.current?.focus(),
  }));
  const containerRef = useRef<HTMLDivElement>(null);
  const [pills, setPills] = useState<PillData[]>([]);
  const [isFocused, setIsFocused] = useState(false);

  // Autocomplete state
  const [autocompleteOpen, setAutocompleteOpen] = useState(false);
  const [autocompleteType, setAutocompleteType] = useState<string | null>(null);
  const [autocompleteQuery, setAutocompleteQuery] = useState('');
  const [selectedOptionIndex, setSelectedOptionIndex] = useState(0);
  const [triggerPos, setTriggerPos] = useState<number>(0);

  // Update pills when value changes
  useEffect(() => {
    const tokens = detectTokens(value, categories);
    const newPills: PillData[] = tokens.map((token, idx) => ({
      ...token,
      id: `${token.type}-${token.start}-${idx}`,
    }));
    setPills(newPills);
  }, [value, categories]);

  // Build the visual representation with inline pills
  // Shows pills for recognized tokens, plain text for everything else
  const renderFormattedContent = useCallback(() => {
    if (!value) {
      // Show placeholder only when not focused
      if (!isFocused) {
        return <span className="text-muted-foreground">{placeholder}</span>;
      }
      return null;
    }

    if (pills.length === 0) {
      return <span>{value}</span>;
    }

    const elements: React.ReactNode[] = [];
    let currentPos = 0;

    // Sort pills by start position
    const sortedPills = [...pills].sort((a, b) => a.start - b.start);

    sortedPills.forEach((pill) => {
      // Add text before this pill
      if (pill.start > currentPos) {
        const textBefore = value.slice(currentPos, pill.start);
        elements.push(<span key={`text-${currentPos}`}>{textBefore}</span>);
      }

      // Add the pill (inline styled)
      elements.push(
        <span
          key={pill.id}
          className="inline-flex items-center gap-0.5 px-1.5 py-0.5 mx-0.5 rounded text-xs font-medium align-middle"
          style={{
            backgroundColor: `${pill.color}20`,
            color: pill.color,
          }}
        >
          {pill.display}
          <X
            className="w-3 h-3 cursor-pointer hover:opacity-70 pointer-events-auto"
            onClick={(e) => {
              e.stopPropagation();
              e.preventDefault();
              handleRemovePill(pill.id);
            }}
          />
        </span>
      );

      currentPos = pill.end;
    });

    // Add remaining text after last pill
    if (currentPos < value.length) {
      elements.push(<span key={`text-${currentPos}`}>{value.slice(currentPos)}</span>);
    }

    return elements;
  }, [value, pills, placeholder, isFocused]);

  // Get autocomplete options based on trigger type
  const getAutocompleteOptions = useCallback((type: string, query: string): AutocompleteOption[] => {
    const lowerQuery = query.toLowerCase();

    switch (type) {
      case '!': // Priority
        return [
          { value: 'h', display: 'High', color: '#ef4444' },
          { value: 'm', display: 'Medium', color: '#f59e0b' },
          { value: 'l', display: 'Low', color: '#22c55e' },
        ].filter(opt => opt.display.toLowerCase().startsWith(lowerQuery));

      case '^': // Difficulty
        return [
          { value: 'h', display: 'Hard', color: '#ef4444' },
          { value: 'm', display: 'Medium', color: '#f59e0b' },
          { value: 'e', display: 'Easy', color: '#22c55e' },
        ].filter(opt => opt.display.toLowerCase().startsWith(lowerQuery));

      case '*': // Duration
        return [
          { value: '15m', display: '15 minutes', color: '#a855f7', data: 15 },
          { value: '30m', display: '30 minutes', color: '#a855f7', data: 30 },
          { value: '1h', display: '1 hour', color: '#a855f7', data: 60 },
          { value: '2h', display: '2 hours', color: '#a855f7', data: 120 },
        ].filter(opt => opt.display.toLowerCase().includes(lowerQuery));

      case '@': // Reminder
        return [
          { value: 'tomorrow 9am', display: 'Tomorrow 9am', color: '#3b82f6' },
          { value: 'tomorrow 6pm', display: 'Tomorrow 6pm', color: '#3b82f6' },
        ].filter(opt => opt.display.toLowerCase().includes(lowerQuery));

      case '#': // Category
        return categories
          .filter(c => c.name.toLowerCase().includes(lowerQuery))
          .map(c => ({ value: c.name, display: c.name, color: c.color, data: c }));

      default:
        return [];
    }
  }, [categories]);

  // Compute filtered options for current autocomplete
  const filteredOptions = useMemo(() => {
    if (!autocompleteType) return [];
    return getAutocompleteOptions(autocompleteType, autocompleteQuery);
  }, [autocompleteType, autocompleteQuery, getAutocompleteOptions]);

  const handleRemovePill = useCallback((pillId: string) => {
    const pill = pills.find(p => p.id === pillId);
    if (!pill) return;

    // Remove the pill's text from the value
    const newValue = value.slice(0, pill.start) + value.slice(pill.end);
    const parsed = parseQuickAdd(newValue.trim(), categories);
    onChange(newValue.trim(), parsed);

    // Refocus input
    setTimeout(() => inputRef.current?.focus(), 0);
  }, [pills, value, categories, onChange]);

  const handleInput = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const text = e.target.value;
    const caretPos = e.target.selectionStart || 0;
    const textBeforeCaret = text.slice(0, caretPos);

    // Check for trigger characters: !, ^, *, @, #
    const triggerMatch = textBeforeCaret.match(/([!^*@#])(\w*)$/);

    if (triggerMatch) {
      const trigger = triggerMatch[1];
      const query = triggerMatch[2];

      setAutocompleteType(trigger);
      setAutocompleteQuery(query);
      setAutocompleteOpen(true);
      setSelectedOptionIndex(0);
      setTriggerPos(textBeforeCaret.length - triggerMatch[0].length);
    } else {
      setAutocompleteOpen(false);
    }

    // Parse and trigger onChange
    const parsed = parseQuickAdd(text, categories);
    onChange(text, parsed);
  }, [categories, onChange]);

  const handleSelectOption = useCallback((option: AutocompleteOption) => {
    if (!inputRef.current || !autocompleteType) return;

    const input = inputRef.current;
    const text = value;
    const caretPos = input.selectionStart || 0;

    // Build replacement text based on token type
    let replacement = '';
    switch (autocompleteType) {
      case '!':
        replacement = `!${option.value}`;
        break;
      case '^':
        replacement = `^${option.value}`;
        break;
      case '*':
        replacement = `*${option.value}`;
        break;
      case '@':
        replacement = `@${option.value}`;
        break;
      case '#':
        replacement = `#${option.value}`;
        break;
    }

    // Replace from trigger position to current caret
    const beforeTrigger = text.slice(0, triggerPos);
    const afterCaret = text.slice(caretPos).trimStart(); // Only trim leading space from after

    // Always add a space after the token, then add any remaining text
    const newValue = afterCaret
      ? `${beforeTrigger}${replacement} ${afterCaret}`
      : `${beforeTrigger}${replacement} `; // Keep trailing space!

    // Parse and update - pills will update via useEffect
    const parsed = parseQuickAdd(newValue, categories);
    onChange(newValue, parsed);

    setAutocompleteOpen(false);

    // Restore focus and move cursor after the space
    setTimeout(() => {
      input.focus();
      const newCaretPos = beforeTrigger.length + replacement.length + 1; // +1 for the space
      input.setSelectionRange(newCaretPos, newCaretPos);
    }, 0);
  }, [autocompleteType, categories, onChange, triggerPos, value]);

  const handleKeyDown = useCallback((e: KeyboardEvent<HTMLInputElement>) => {
    // Handle autocomplete navigation
    if (autocompleteOpen) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSelectedOptionIndex(prev =>
          prev < filteredOptions.length - 1 ? prev + 1 : prev
        );
        return;
      }

      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSelectedOptionIndex(prev => prev > 0 ? prev - 1 : 0);
        return;
      }

      if (e.key === 'Enter' && filteredOptions.length > 0) {
        e.preventDefault();
        handleSelectOption(filteredOptions[selectedOptionIndex]);
        return;
      }

      if (e.key === 'Escape') {
        e.preventDefault();
        setAutocompleteOpen(false);
        return;
      }

      if (e.key === 'Tab' && filteredOptions.length > 0) {
        e.preventDefault();
        handleSelectOption(filteredOptions[selectedOptionIndex]);
        return;
      }
    }

    // Handle Enter for submit
    if (e.key === 'Enter' && !e.shiftKey && !autocompleteOpen) {
      e.preventDefault();
      onSubmit();
      return;
    }
  }, [autocompleteOpen, onSubmit, selectedOptionIndex, filteredOptions, handleSelectOption]);

  const handleFocus = useCallback(() => {
    setIsFocused(true);
    onFocus?.();
  }, [onFocus]);

  const handleBlur = useCallback(() => {
    setIsFocused(false);
    onBlur?.();
  }, [onBlur]);

  const handleContainerClick = useCallback(() => {
    inputRef.current?.focus();
  }, []);

  return (
    <div
      ref={containerRef}
      className="relative flex-1 cursor-text"
      onClick={handleContainerClick}
    >
      {/* Visual layer - always visible, shows formatted content with pills */}
      <div
        className="text-sm flex items-center flex-wrap min-h-[24px]"
        style={{ pointerEvents: 'none' }}
      >
        {/* Blinking cursor on left when focused and empty */}
        {isFocused && !value && (
          <span className="inline-block w-0.5 h-4 bg-foreground animate-pulse mr-0.5" />
        )}
        <div style={{ pointerEvents: 'auto' }}>
          {renderFormattedContent()}
        </div>
        {/* Blinking cursor on right when focused and has content */}
        {isFocused && value && (
          <span className="inline-block w-0.5 h-4 bg-foreground animate-pulse ml-0.5" />
        )}
      </div>

      {/* Hidden input for capturing keystrokes */}
      <input
        ref={inputRef}
        type="text"
        value={value}
        onChange={handleInput}
        onKeyDown={handleKeyDown}
        onFocus={handleFocus}
        onBlur={handleBlur}
        disabled={disabled}
        className="absolute inset-0 w-full h-full opacity-0 cursor-text"
        style={{ caretColor: 'transparent' }}
      />

      {/* Autocomplete Dropdown */}
      {autocompleteOpen && filteredOptions.length > 0 && (
        <div className="absolute left-0 top-full mt-1 w-48 bg-popover border rounded-md shadow-md p-2 z-50">
          <div className="space-y-1 max-h-60 overflow-y-auto">
            {filteredOptions.map((option, index) => (
              <Button
                key={option.value}
                variant="ghost"
                size="sm"
                className={cn(
                  'w-full justify-start text-xs',
                  index === selectedOptionIndex && 'bg-accent'
                )}
                onMouseDown={(e) => {
                  e.preventDefault(); // Prevent blur
                  handleSelectOption(option);
                }}
                onMouseEnter={() => setSelectedOptionIndex(index)}
              >
                {option.color && (
                  <span
                    className="w-3 h-3 rounded-full mr-2 flex-shrink-0"
                    style={{ backgroundColor: option.color }}
                  />
                )}
                <span className="truncate">{option.display}</span>
                {index === selectedOptionIndex && (
                  <Check className="w-3 h-3 ml-auto" />
                )}
              </Button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
});

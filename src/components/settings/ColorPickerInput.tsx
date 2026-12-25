'use client';

import { useCallback, useEffect, useState, type ChangeEvent } from 'react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { cn } from '@/lib/utils';

const HEX_COLOR_PATTERN = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

interface ColorPickerInputProps {
  value: string;
  onChange: (value: string) => void;
  label?: string;
  disabled?: boolean;
}

export function ColorPickerInput({
  value,
  onChange,
  label,
  disabled = false,
}: ColorPickerInputProps) {
  const [inputValue, setInputValue] = useState<string>(value);
  const [isValid, setIsValid] = useState<boolean>(true);

  // Sync input value when prop value changes
  useEffect(() => {
    setInputValue(value);
    setIsValid(HEX_COLOR_PATTERN.test(value));
  }, [value]);

  const normalizeHex = useCallback((raw: string): string => {
    const trimmed = raw.trim();
    if (!trimmed) {
      return '';
    }
    return trimmed.startsWith('#') ? trimmed : `#${trimmed}`;
  }, []);

  const handleTextChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const raw = event.target.value.trim();
      setInputValue(raw);

      if (!raw) {
        setIsValid(false);
        return;
      }

      const normalized = normalizeHex(raw);
      const valid = HEX_COLOR_PATTERN.test(normalized);
      setIsValid(valid);

      if (valid) {
        const lower = normalized.toLowerCase();
        onChange(lower);
      }
    },
    [normalizeHex, onChange],
  );

  const handleTextBlur = useCallback(() => {
    if (!inputValue) {
      setInputValue(value);
      setIsValid(true);
      return;
    }

    const normalized = normalizeHex(inputValue);
    if (!HEX_COLOR_PATTERN.test(normalized)) {
      setInputValue(value);
      setIsValid(true);
      return;
    }

    const lower = normalized.toLowerCase();
    setInputValue(lower);
    if (lower !== value) {
      onChange(lower);
    }
  }, [inputValue, value, normalizeHex, onChange]);

  const handleColorPickerChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const hex = event.target.value.toLowerCase();
      setInputValue(hex);
      setIsValid(true);
      onChange(hex);
    },
    [onChange],
  );

  return (
    <div className="space-y-2">
      {label && <Label htmlFor={`color-picker-${label}`}>{label}</Label>}
      <div className="flex items-center gap-2">
        {/* Color swatch preview */}
        <div
          className={cn(
            'h-9 w-9 shrink-0 rounded-md border transition-all',
            isValid ? 'border-border' : 'border-destructive',
          )}
          style={{ backgroundColor: isValid ? value : '#808080' }}
          aria-label="Color preview"
        />

        {/* Native color picker */}
        <input
          type="color"
          id={`color-picker-${label}`}
          className="h-9 w-16 cursor-pointer rounded-md border border-border bg-transparent p-1"
          value={value}
          onChange={handleColorPickerChange}
          disabled={disabled}
          aria-label={label ? `Pick ${label}` : 'Pick color'}
        />

        {/* Text input for hex value */}
        <Input
          aria-label={label ? `${label} hex value` : 'Hex color value'}
          value={inputValue}
          onChange={handleTextChange}
          onBlur={handleTextBlur}
          placeholder="#2563eb"
          disabled={disabled}
          className={cn(
            'w-32',
            !isValid && 'border-destructive focus-visible:ring-destructive/20',
          )}
        />
      </div>
    </div>
  );
}

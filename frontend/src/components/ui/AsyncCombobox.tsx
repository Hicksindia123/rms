import React, { useState, useEffect, useRef, useMemo } from 'react';
import { clsx } from 'clsx';

export interface ComboboxOption {
  value: string;
  label: string;
  sublabel?: string | undefined;
}

export interface AsyncComboboxProps {
  id?: string | undefined;
  name: string;
  value?: string | undefined;
  onChange?: ((value: string) => void) | undefined;
  loadOptions?: ((query: string) => Promise<ComboboxOption[]>) | undefined;
  staticOptions?: ComboboxOption[] | undefined;
  placeholder?: string | undefined;
  error?: string | undefined;
  helperText?: string | undefined;
  disabled?: boolean | undefined;
  /** Accessible name of the text input (the `id` sits on the wrapper, so `htmlFor` cannot reach it). */
  ariaLabel?: string | undefined;
  /**
   * Label of the current `value` when it is not among the loaded options (an existing record, a
   * re-mount after a filter change, a result beyond the first page). The raw value (an id) is
   * never shown.
   */
  selectedLabel?: string | undefined;
}

export const AsyncCombobox: React.FC<AsyncComboboxProps> = ({
  id,
  value,
  onChange,
  loadOptions,
  staticOptions,
  placeholder = 'Search...',
  error,
  helperText,
  disabled = false,
  ariaLabel,
  selectedLabel,
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [query, setQuery] = useState('');
  // The option the user picked: its label stays shown when a new search no longer lists it.
  const [picked, setPicked] = useState<ComboboxOption | null>(null);
  const [asyncOptions, setAsyncOptions] = useState<ComboboxOption[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const wrapperRef = useRef<HTMLDivElement>(null);

  const filteredStatic = useMemo(() => {
    if (!staticOptions) return [];
    return staticOptions.filter((opt) => opt.label.toLowerCase().includes(query.toLowerCase()));
  }, [staticOptions, query]);

  const options = loadOptions ? asyncOptions : filteredStatic;
  const selectedOption =
    options.find((o) => o.value === value) ??
    (value && picked?.value === value ? picked : undefined);
  // Never fall back to the raw value: it is an id, meaningless (and alarming) to the user.
  const selectedText = value ? (selectedOption?.label ?? selectedLabel ?? '') : '';
  const displayValue = isOpen ? query : selectedText;

  // Load options when search term changes
  useEffect(() => {
    if (!loadOptions) return;

    let isCurrent = true;
    const timer = setTimeout(() => {
      setIsLoading(true);
      loadOptions(query)
        .then((res) => {
          if (isCurrent) {
            setAsyncOptions(res);
            setIsLoading(false);
          }
        })
        .catch(() => {
          if (isCurrent) setIsLoading(false);
        });
    }, 250);

    return () => {
      isCurrent = false;
      clearTimeout(timer);
    };
  }, [query, loadOptions]);

  // Close dropdown on outside click
  useEffect(() => {
    const handleOutsideClick = (event: MouseEvent) => {
      if (wrapperRef.current && !wrapperRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
    };
  }, []);

  const handleSelect = (option: ComboboxOption) => {
    setPicked(option);
    onChange?.(option.value);
    setQuery('');
    setIsOpen(false);
  };

  return (
    <div ref={wrapperRef} className="form-control-wrapper relative" id={id}>
      <div className="flex gap-1">
        <input
          type="text"
          className={clsx('input w-full', error && 'input--error')}
          placeholder={placeholder}
          value={displayValue}
          disabled={disabled}
          onFocus={() => {
            setIsOpen(true);
            setQuery(selectedText);
          }}
          onChange={(e) => {
            setQuery(e.target.value);
            setIsOpen(true);
            if (e.target.value === '') {
              onChange?.('');
            }
          }}
          aria-invalid={error ? 'true' : 'false'}
          aria-label={ariaLabel}
        />
        {value && !disabled ? (
          <button
            type="button"
            // `!px-2`: the .btn--sm hook rule (unlayered, loads after utilities) sets the padding.
            className="btn btn--ghost btn--sm !px-2"
            onClick={() => {
              setQuery('');
              onChange?.('');
            }}
            title="Clear selection"
          >
            ×
          </button>
        ) : null}
      </div>

      {isOpen && (
        <div
          className="combobox-dropdown absolute inset-x-0 top-full z-50 mt-1 max-h-[200px] overflow-y-auto rounded-md border border-border bg-surface shadow-elev-md"
          role="listbox"
        >
          {isLoading ? (
            <div className="p-2 text-sm text-foreground-muted">Loading...</div>
          ) : options.length === 0 ? (
            <div className="p-2 text-sm text-foreground-muted">No matches found</div>
          ) : (
            options.map((opt) => (
              <button
                type="button"
                role="option"
                aria-selected={value === opt.value}
                key={opt.value}
                onClick={() => {
                  handleSelect(opt);
                }}
                className={clsx(
                  'block min-h-[44px] w-full cursor-pointer border-b border-border px-3 py-2 text-left text-inherit [font:inherit]',
                  value === opt.value ? 'bg-brand-50' : 'bg-surface hover:bg-raised',
                )}
              >
                <div className="text-sm font-medium">{opt.label}</div>
                {opt.sublabel ? (
                  <div className="text-xs text-foreground-muted">{opt.sublabel}</div>
                ) : null}
              </button>
            ))
          )}
        </div>
      )}

      {error ? (
        <p className="form-control__error" role="alert">
          {error}
        </p>
      ) : helperText ? (
        <p className="form-control__helper">{helperText}</p>
      ) : null}
    </div>
  );
};

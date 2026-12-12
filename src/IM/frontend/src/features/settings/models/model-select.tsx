import { useEffect, useId, useMemo, useRef, useState } from 'react';
import * as Select from '@radix-ui/react-select';
import { Check, ChevronDown } from 'lucide-react';

export interface ModelSelectOption {
  value: string;
  label: string;
}

export interface ModelComboboxOption {
  id: string;
  name?: string;
}

/** Styled single-line combobox matching Crewden form inputs without native select layout glitches. */
export function ModelSelect({
  id,
  ariaLabel,
  value,
  options,
  onValueChange,
  disabled = false,
  placeholder,
  triggerClassName = '',
}: {
  id?: string;
  ariaLabel?: string;
  value: string;
  options: readonly ModelSelectOption[];
  onValueChange: (value: string) => void;
  disabled?: boolean;
  placeholder?: string;
  triggerClassName?: string;
}) {
  const safeOptions = options.filter(option => option.value.length > 0);
  const currentValue = safeOptions.some(option => option.value === value) ? value : undefined;

  return (
    <Select.Root value={currentValue} onValueChange={onValueChange} disabled={disabled}>
      <Select.Trigger
        id={id}
        aria-label={ariaLabel}
        className={`model-select-trigger${triggerClassName ? ` ${triggerClassName}` : ''}`}
      >
        <span className="model-select-value">
          <Select.Value placeholder={placeholder} />
        </span>
        <Select.Icon className="model-select-chevron" aria-hidden="true">
          <ChevronDown size={15} strokeWidth={1.8} />
        </Select.Icon>
      </Select.Trigger>
      <Select.Portal>
        <Select.Content
          className="model-select-content"
          position="popper"
          sideOffset={5}
          collisionPadding={12}
        >
          <Select.Viewport className="model-select-viewport">
            {safeOptions.map(option => (
              <Select.Item key={option.value} value={option.value} className="model-select-item">
                <Select.ItemText>{option.label}</Select.ItemText>
                <Select.ItemIndicator className="model-select-check" aria-hidden="true">
                  <Check size={14} strokeWidth={2.2} />
                </Select.ItemIndicator>
              </Select.Item>
            ))}
          </Select.Viewport>
        </Select.Content>
      </Select.Portal>
    </Select.Root>
  );
}

/** Editable Model ID input with a Crewden-styled catalog popover replacing native browser datalist. */
export function ModelIdCombobox({
  id,
  value,
  options,
  disabled = false,
  required = false,
  placeholder,
  emptyText,
  toggleAriaLabel,
  onChange,
  onSelectOption,
}: {
  id?: string;
  value: string;
  options: readonly ModelComboboxOption[];
  disabled?: boolean;
  required?: boolean;
  placeholder?: string;
  emptyText: string;
  toggleAriaLabel: string;
  onChange: (value: string) => void;
  onSelectOption: (id: string) => void;
}) {
  const listId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);

  const hasOptions = options.length > 0;
  const trimmed = value.trim().toLowerCase();
  const matchesExactOption = useMemo(
    () => options.some(item => item.id.toLowerCase() === trimmed),
    [options, trimmed],
  );

  const filtered = useMemo(() => {
    if (!hasOptions) return [];
    if (showAll || !trimmed || matchesExactOption) return options;
    return options.filter(
      item =>
        item.id.toLowerCase().includes(trimmed)
        || (item.name ?? '').toLowerCase().includes(trimmed),
    );
  }, [hasOptions, options, showAll, trimmed, matchesExactOption]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [open]);

  if (!hasOptions) {
    return (
      <input
        id={id}
        required={required}
        disabled={disabled}
        value={value}
        placeholder={placeholder}
        onChange={e => onChange(e.target.value)}
      />
    );
  }

  const pick = (optionId: string) => {
    onSelectOption(optionId);
    setOpen(false);
    setShowAll(false);
    setActiveIndex(-1);
  };

  return (
    <div className="model-combobox" ref={rootRef}>
      <div className={`model-combobox-control${open ? ' is-open' : ''}`}>
        <input
          ref={inputRef}
          id={id}
          type="text"
          role="combobox"
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          aria-autocomplete="list"
          autoComplete="off"
          required={required}
          disabled={disabled}
          value={value}
          placeholder={placeholder}
          onFocus={() => {
            setShowAll(true);
            setOpen(true);
          }}
          onChange={e => {
            setShowAll(false);
            setOpen(true);
            setActiveIndex(0);
            onChange(e.target.value);
          }}
          onKeyDown={e => {
            if (e.key === 'Escape') {
              setOpen(false);
              return;
            }
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              if (!open) { setOpen(true); setActiveIndex(0); return; }
              if (filtered.length) setActiveIndex(prev => (prev + 1) % filtered.length);
              return;
            }
            if (e.key === 'ArrowUp') {
              e.preventDefault();
              if (!open) { setOpen(true); setActiveIndex(Math.max(0, filtered.length - 1)); return; }
              if (filtered.length) setActiveIndex(prev => (prev <= 0 ? filtered.length - 1 : prev - 1));
              return;
            }
            if (e.key === 'Enter' && open && activeIndex >= 0 && filtered[activeIndex]) {
              e.preventDefault();
              pick(filtered[activeIndex]!.id);
            }
          }}
        />
        <button
          type="button"
          className="model-combobox-toggle"
          aria-label={toggleAriaLabel}
          tabIndex={-1}
          disabled={disabled}
          onMouseDown={e => e.preventDefault()}
          onClick={() => {
            setOpen(prev => {
              const next = !prev;
              if (next) {
                setShowAll(true);
                inputRef.current?.focus();
              }
              return next;
            });
          }}
        >
          <ChevronDown size={15} strokeWidth={1.8} />
        </button>
      </div>
      {open && (
        <div id={listId} role="listbox" className="model-combobox-menu">
          {filtered.length === 0 ? (
            <div className="model-combobox-empty">{emptyText}</div>
          ) : (
            filtered.map((item, idx) => {
              const selected = item.id === value.trim();
              const highlighted = idx === activeIndex;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  className={`model-combobox-option${selected ? ' is-selected' : ''}${highlighted ? ' is-highlighted' : ''}`}
                  onMouseDown={e => e.preventDefault()}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => pick(item.id)}
                >
                  <span className="model-combobox-option-text">
                    <span className="model-combobox-option-id">{item.id}</span>
                    {item.name && item.name !== item.id && (
                      <span className="model-combobox-option-name">{item.name}</span>
                    )}
                  </span>
                  {selected && (
                    <span className="model-select-check" aria-hidden="true">
                      <Check size={14} strokeWidth={2.2} />
                    </span>
                  )}
                </button>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}

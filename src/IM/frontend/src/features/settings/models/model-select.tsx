import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import * as Select from '@radix-ui/react-select';
import { Check, ChevronDown } from 'lucide-react';

export interface ModelSelectOption {
  value: string;
  label: string;
  icon?: ReactNode;
}

export interface ModelComboboxOption {
  id: string;
  name?: string;
}

const DATED_MODEL_SNAPSHOT_RE = /(?:-\d{4}-\d{2}-\d{2}|-20\d{6}|-(?:0\d|1[0-2])\d{2})(?:-[a-z0-9]+)?$/i;

/**
 * Order catalog options for human scanning:
 * 1. Canonical / non-dated models not yet added in this service
 * 2. Dated snapshot variants (e.g. `-2024-08-06`) not yet added
 * 3. Models already added in other rows of this service
 */
export function orderCatalogModelOptions(
  options: readonly ModelComboboxOption[],
  takenLowerIds: ReadonlySet<string>,
): ModelComboboxOption[] {
  const primary: ModelComboboxOption[] = [];
  const snapshots: ModelComboboxOption[] = [];
  const taken: ModelComboboxOption[] = [];
  for (const item of options) {
    if (takenLowerIds.has(item.id.trim().toLowerCase())) {
      taken.push(item);
    } else if (DATED_MODEL_SNAPSHOT_RE.test(item.id.trim())) {
      snapshots.push(item);
    } else {
      primary.push(item);
    }
  }
  return [...primary, ...snapshots, ...taken];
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
  const trigger = useRef<HTMLButtonElement>(null);
  const safeOptions = options.filter(option => option.value.length > 0);
  const selectedOption = safeOptions.find(option => option.value === value);
  const currentValue = selectedOption ? value : undefined;

  return (
    <Select.Root value={currentValue} onValueChange={onValueChange} disabled={disabled}>
      <Select.Trigger ref={trigger}
        id={id}
        aria-label={ariaLabel}
        className={`model-select-trigger${triggerClassName ? ` ${triggerClassName}` : ''}`}
      >
        {selectedOption?.icon && (
          <span className="model-select-trigger-icon" aria-hidden="true">
            {selectedOption.icon}
          </span>
        )}
        <span className="model-select-value">
          <Select.Value placeholder={placeholder} />
        </span>
        <Select.Icon className="model-select-chevron" aria-hidden="true">
          <ChevronDown size={15} strokeWidth={1.8} />
        </Select.Icon>
      </Select.Trigger>
      <Select.Portal container={trigger.current?.closest('.setup-sheet') as HTMLElement | null}>
        <Select.Content
          className="model-select-content"
          position="popper"
          sideOffset={5}
          collisionPadding={12}
        >
          <Select.Viewport className="model-select-viewport">
            {safeOptions.map(option => (
              <Select.Item key={option.value} value={option.value} className="model-select-item">
                {option.icon && (
                  <span className="model-select-item-icon" aria-hidden="true">
                    {option.icon}
                  </span>
                )}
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

/** Editable Model ID input with a portaled, viewport-aware Crewden catalog popover. */
export function ModelIdCombobox({
  id,
  value,
  options,
  takenIds = [],
  takenLabel = '已添加',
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
  takenIds?: readonly string[];
  takenLabel?: string;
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
  const menuRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [menuStyle, setMenuStyle] = useState<CSSProperties>({});

  const hasOptions = options.length > 0;
  const trimmed = value.trim().toLowerCase();
  const takenLowerSet = useMemo(
    () => new Set(takenIds.map(item => item.trim().toLowerCase()).filter(Boolean)),
    [takenIds],
  );
  const orderedOptions = useMemo(
    () => (hasOptions ? orderCatalogModelOptions(options, takenLowerSet) : []),
    [hasOptions, options, takenLowerSet],
  );
  const matchesExactOption = useMemo(
    () => orderedOptions.some(item => item.id.toLowerCase() === trimmed),
    [orderedOptions, trimmed],
  );

  const filtered = useMemo(() => {
    if (!hasOptions) return [];
    if (showAll || !trimmed || matchesExactOption) return orderedOptions;
    return orderedOptions.filter(
      item =>
        item.id.toLowerCase().includes(trimmed)
        || (item.name ?? '').toLowerCase().includes(trimmed),
    );
  }, [hasOptions, orderedOptions, showAll, trimmed, matchesExactOption]);

  const isItemTaken = (optionId: string) => takenLowerSet.has(optionId.trim().toLowerCase());

  const findExactSelectableIndex = (rawValue: string): number => {
    const key = rawValue.trim().toLowerCase();
    if (!key) return -1;
    const idx = orderedOptions.findIndex(item => item.id.toLowerCase() === key);
    if (idx < 0 || isItemTaken(orderedOptions[idx]!.id)) return -1;
    return idx;
  };

  const resolveActiveIndexForInput = (rawValue: string): number => {
    const key = rawValue.trim().toLowerCase();
    if (!key) return -1;
    const exactIdx = orderedOptions.findIndex(item => item.id.toLowerCase() === key);
    if (exactIdx >= 0) {
      return isItemTaken(orderedOptions[exactIdx]!.id) ? -1 : exactIdx;
    }
    const nextFiltered = orderedOptions.filter(
      item =>
        item.id.toLowerCase().includes(key)
        || (item.name ?? '').toLowerCase().includes(key),
    );
    return nextFiltered.findIndex(item => !isItemTaken(item.id));
  };

  const findNextSelectableIndex = (from: number, step: 1 | -1): number => {
    if (!filtered.length) return -1;
    for (let offset = 1; offset <= filtered.length; offset += 1) {
      const idx = (from + step * offset + filtered.length) % filtered.length;
      if (!isItemTaken(filtered[idx]!.id)) return idx;
    }
    return -1;
  };

  useLayoutEffect(() => {
    if (!open) return;
    const updatePosition = () => {
      const input = inputRef.current;
      if (!input) return;
      const rect = input.getBoundingClientRect();
      const viewportH = window.innerHeight || 800;
      // Leave room for sticky save bar at the bottom of the model editor
      const safeBottom = viewportH - 72;
      const spaceBelow = safeBottom - rect.bottom - 6;
      const spaceAbove = rect.top - 16;
      const openUpward = spaceBelow < 190 && spaceAbove > spaceBelow;
      const maxHeight = openUpward
        ? Math.min(272, Math.max(140, spaceAbove))
        : Math.min(272, Math.max(150, spaceBelow));

      setMenuStyle(
        openUpward
          ? {
              position: 'fixed',
              left: rect.left,
              bottom: viewportH - rect.top + 5,
              width: Math.max(rect.width, 240),
              maxHeight,
            }
          : {
              position: 'fixed',
              left: rect.left,
              top: rect.bottom + 5,
              width: Math.max(rect.width, 240),
              maxHeight,
            },
      );
    };

    updatePosition();
    const raf = window.requestAnimationFrame(updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    window.addEventListener('resize', updatePosition);
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener('scroll', updatePosition, true);
      window.removeEventListener('resize', updatePosition);
    };
  }, [open, filtered.length]);

  useEffect(() => {
    if (!open || activeIndex < 0) return;
    const optionEls = menuRef.current?.querySelectorAll<HTMLElement>('[role="option"]');
    optionEls?.[activeIndex]?.scrollIntoView?.({ block: 'nearest' });
  }, [open, activeIndex]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (rootRef.current?.contains(target) || menuRef.current?.contains(target)) {
        return;
      }
      setOpen(false);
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
    if (isItemTaken(optionId)) return;
    onSelectOption(optionId);
    setOpen(false);
    setShowAll(false);
    setActiveIndex(-1);
  };

  const menuNode = open ? (
    <div
      ref={menuRef}
      id={listId}
      role="listbox"
      className="model-combobox-menu"
      data-testid="model-id-combobox-menu"
      style={menuStyle}
    >
      {filtered.length === 0 ? (
        <div className="model-combobox-empty">{emptyText}</div>
      ) : (
        filtered.map((item, idx) => {
          const taken = isItemTaken(item.id);
          const selected = !taken && item.id === value.trim();
          const highlighted = idx === activeIndex && !taken;
          return (
            <button
              key={item.id}
              type="button"
              role="option"
              aria-selected={selected}
              aria-disabled={taken || undefined}
              disabled={taken}
              className={`model-combobox-option${selected ? ' is-selected' : ''}${
                highlighted ? ' is-highlighted' : ''
              }${taken ? ' is-taken' : ''}`}
              onMouseDown={e => e.preventDefault()}
              onMouseEnter={() => {
                if (!taken) setActiveIndex(idx);
              }}
              onClick={() => pick(item.id)}
            >
              <span className="model-combobox-option-text">
                <span className="model-combobox-option-id">{item.id}</span>
                {item.name && item.name !== item.id && (
                  <span className="model-combobox-option-name">{item.name}</span>
                )}
              </span>
              {taken ? (
                <span className="model-combobox-taken-pill">{takenLabel}</span>
              ) : selected ? (
                <span className="model-select-check" aria-hidden="true">
                  <Check size={14} strokeWidth={2.2} />
                </span>
              ) : null}
            </button>
          );
        })
      )}
    </div>
  ) : null;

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
            setActiveIndex(findExactSelectableIndex(value));
          }}
          onClick={() => {
            if (!open && !disabled) {
              setShowAll(true);
              setOpen(true);
              setActiveIndex(findExactSelectableIndex(value));
            }
          }}
          onBlur={e => {
            const next = e.relatedTarget as Node | null;
            if (next && (rootRef.current?.contains(next) || menuRef.current?.contains(next))) return;
            setOpen(false);
          }}
          onChange={e => {
            const nextVal = e.target.value;
            setShowAll(false);
            setOpen(true);
            onChange(nextVal);
            setActiveIndex(resolveActiveIndexForInput(nextVal));
          }}
          onKeyDown={e => {
            if (e.key === 'Escape') {
              setOpen(false);
              return;
            }
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              if (!open) {
                setOpen(true);
                setActiveIndex(findNextSelectableIndex(-1, 1));
                return;
              }
              setActiveIndex(prev => findNextSelectableIndex(prev < 0 ? -1 : prev, 1));
              return;
            }
            if (e.key === 'ArrowUp') {
              e.preventDefault();
              if (!open) {
                setOpen(true);
                setActiveIndex(findNextSelectableIndex(0, -1));
                return;
              }
              setActiveIndex(prev => findNextSelectableIndex(prev < 0 ? 0 : prev, -1));
              return;
            }
            if (e.key === 'Enter' && open) {
              if (activeIndex >= 0 && filtered[activeIndex] && !isItemTaken(filtered[activeIndex]!.id)) {
                e.preventDefault();
                pick(filtered[activeIndex]!.id);
                return;
              }
              e.preventDefault();
              setOpen(false);
              setShowAll(false);
              setActiveIndex(-1);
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
      {menuNode && typeof document !== 'undefined' ? createPortal(menuNode, rootRef.current?.closest('.setup-sheet') ?? document.body) : menuNode}
    </div>
  );
}

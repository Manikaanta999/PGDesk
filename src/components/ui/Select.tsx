import React, { Children, isValidElement, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';

type SelectValue = string | number;

interface SelectOption {
  value: string;
  label: React.ReactNode;
  disabled: boolean;
}

interface SelectProps {
  'aria-describedby'?: string;
  'aria-label'?: string;
  'aria-labelledby'?: string;
  children: React.ReactNode;
  className?: string;
  defaultValue?: SelectValue | SelectValue[];
  disabled?: boolean;
  id?: string;
  multiple?: boolean;
  name?: string;
  onChange?: (event: {
    currentTarget: { selectedOptions: Array<{ value: string }> };
    target: { value: string };
  }) => void;
  required?: boolean;
  title?: string;
  value?: SelectValue | SelectValue[];
}

function readOptions(children: React.ReactNode, inheritedDisabled = false): SelectOption[] {
  return Children.toArray(children).flatMap((child) => {
    if (!isValidElement(child)) return [];

    const props = child.props as {
      children?: React.ReactNode;
      disabled?: boolean;
      label?: React.ReactNode;
      value?: SelectValue;
    };

    if (child.type === 'option') {
      const label = props.label ?? props.children;
      const value = props.value ?? (typeof label === 'string' ? label : '');
      return [{ value: String(value), label, disabled: inheritedDisabled || Boolean(props.disabled) }];
    }

    if (child.type === 'optgroup' || child.type === React.Fragment) {
      return readOptions(props.children, inheritedDisabled || Boolean(props.disabled));
    }

    return [];
  });
}

export function Select({
  children,
  className = '',
  defaultValue,
  disabled = false,
  id,
  name,
  multiple = false,
  onChange,
  required,
  value,
  ...ariaProps
}: SelectProps) {
  const options = useMemo(() => readOptions(children), [children]);
  const [uncontrolledValue, setUncontrolledValue] = useState<string | string[]>(
    Array.isArray(defaultValue) ? defaultValue.map(String) : String(defaultValue ?? '')
  );
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const listboxId = useId();
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const selectedValues = (Array.isArray(value ?? uncontrolledValue)
    ? (value ?? uncontrolledValue) as SelectValue[]
    : [value ?? uncontrolledValue]
  ).map(String);
  const selectedValue = selectedValues[0] ?? '';
  const selectedOption = options.find((option) => option.value === selectedValue);
  const selectedLabels = options.filter((option) => selectedValues.includes(option.value));
  const enabledIndexes = options.flatMap((option, index) => (option.disabled ? [] : [index]));

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: Event) => {
      if (!containerRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [open]);

  useEffect(() => {
    if (open) optionRefs.current[activeIndex]?.focus();
  }, [activeIndex, open]);

  const openMenu = () => {
    const selectedIndex = options.findIndex((option) => option.value === selectedValue && !option.disabled);
    setActiveIndex(selectedIndex >= 0 ? selectedIndex : enabledIndexes[0] ?? 0);
    setOpen(true);
  };

  const chooseOption = (option: SelectOption) => {
    if (option.disabled) return;
    const nextValues = multiple
      ? selectedValues.includes(option.value)
        ? selectedValues.filter((selected) => selected !== option.value)
        : [...selectedValues, option.value]
      : [option.value];
    if (value === undefined) setUncontrolledValue(multiple ? nextValues : option.value);
    onChange?.({
      currentTarget: { selectedOptions: nextValues.map((selected) => ({ value: selected })) },
      target: { value: option.value },
    });
    if (!multiple) {
      setOpen(false);
      triggerRef.current?.focus();
    }
  };

  const moveActiveOption = (direction: 1 | -1) => {
    if (enabledIndexes.length === 0) return;
    const currentPosition = enabledIndexes.indexOf(activeIndex);
    const nextPosition =
      currentPosition < 0
        ? 0
        : (currentPosition + direction + enabledIndexes.length) % enabledIndexes.length;
    setActiveIndex(enabledIndexes[nextPosition]);
  };

  const handleTriggerKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      openMenu();
    }
  };

  const handleOptionKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      moveActiveOption(event.key === 'ArrowDown' ? 1 : -1);
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      setActiveIndex(
        event.key === 'Home' ? enabledIndexes[0] ?? 0 : enabledIndexes[enabledIndexes.length - 1] ?? 0
      );
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      const option = options[activeIndex];
      if (option) chooseOption(option);
    } else if (event.key === 'Tab') {
      setOpen(false);
    }
  };

  return (
    <div ref={containerRef} className="relative min-w-0">
      {name &&
        (multiple ? (
          selectedValues.map((selected) => <input key={selected} type="hidden" name={name} value={selected} />)
        ) : (
          <input type="hidden" name={name} value={selectedValue} />
        ))}
      <button
        {...ariaProps}
        ref={triggerRef}
        id={id}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listboxId}
        aria-required={required || undefined}
        disabled={disabled}
        onClick={() => (open ? setOpen(false) : openMenu())}
        onKeyDown={handleTriggerKeyDown}
        className={`flex min-h-11 w-full items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-3 py-2 text-left text-base text-slate-900 shadow-2xs transition-colors hover:border-emerald-500/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 disabled:cursor-not-allowed disabled:opacity-60 md:text-sm dark:border-slate-700/80 dark:bg-[#0B1220] dark:text-slate-100 dark:hover:border-emerald-400/45 dark:focus-visible:text-slate-100 dark:active:text-slate-100 ${className}`}
      >
        <span className="min-w-0 truncate">
          {multiple ? (
            selectedLabels.length ? (
              selectedLabels.map((option, index) => (
                <React.Fragment key={option.value}>
                  {index > 0 ? ', ' : ''}
                  {option.label}
                </React.Fragment>
              ))
            ) : (
              'Select options'
            )
          ) : (
            selectedOption?.label ?? 'Select an option'
          )}
        </span>
        <ChevronDown
          aria-hidden="true"
          className={`h-4 w-4 shrink-0 text-slate-500 transition-transform duration-150 dark:text-slate-300 ${open ? 'rotate-180' : ''}`}
        />
      </button>
      <div
        role="listbox"
        id={listboxId}
        aria-label={ariaProps['aria-label'] ?? ariaProps['aria-labelledby']}
        aria-labelledby={ariaProps['aria-labelledby']}
        aria-hidden={!open}
        aria-multiselectable={multiple || undefined}
        className={`${open ? 'pg-modal-panel absolute left-0 top-full z-50 mt-1.5' : 'hidden'} max-h-64 w-max min-w-full max-w-[90vw] overflow-y-auto rounded-xl border border-slate-200 bg-white p-1.5 shadow-xl dark:border-slate-700/80 dark:bg-[#0B1220]`}
      >
        {options.map((option, index) => (
          <button
            key={`${option.value}-${index}`}
            ref={(element) => {
              optionRefs.current[index] = element;
            }}
            type="button"
            role="option"
            aria-selected={selectedValues.includes(option.value)}
            disabled={option.disabled}
            tabIndex={open && activeIndex === index ? 0 : -1}
            onFocus={() => setActiveIndex(index)}
            onClick={() => chooseOption(option)}
            onKeyDown={handleOptionKeyDown}
            className="flex min-h-11 w-full items-center justify-between gap-3 rounded-lg px-3 py-2.5 text-left text-sm text-slate-700 active:bg-slate-100 hover:bg-slate-100 focus-visible:bg-slate-100 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50 md:min-h-10 md:py-2 dark:text-slate-200 dark:active:bg-slate-800/80 dark:hover:bg-slate-800/80 dark:hover:text-slate-100 dark:focus-visible:bg-slate-800/80 dark:focus-visible:text-slate-100 dark:active:text-slate-100"
          >
            <span className="truncate">{option.label}</span>
            {selectedValues.includes(option.value) && (
              <Check aria-hidden="true" className="h-4 w-4 shrink-0 text-[#065F46] dark:text-emerald-400" />
            )}
          </button>
        ))}
      </div>
    </div>
  );
}

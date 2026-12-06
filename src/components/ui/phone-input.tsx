"use client";

import * as React from "react";
import * as Flags from "country-flag-icons/react/3x2";
import { hasFlag } from "country-flag-icons";
import { getCountryCallingCode } from "libphonenumber-js/max";
import { Check, ChevronsUpDown, Globe } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";

import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@/components/ui/command";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  buildPhoneValueFromNational,
  DEFAULT_PHONE_COUNTRY,
  getCountryOptions,
  getPhonePlaceholder,
  parsePhoneSmart,
  type CountryCode,
  type CountryOption,
} from "@/lib/phone";
import { cn } from "@/lib/utils";

type FlagComponent = (typeof Flags)["EG"];
const FLAG_MAP = Flags as unknown as Record<string, FlagComponent | undefined>;

function CountryFlag({
  code,
  title,
  className,
}: {
  code: CountryCode;
  title?: string;
  className?: string;
}) {
  const normalizedCode = code.replaceAll("-", "_");
  const Flag = hasFlag(code) ? FLAG_MAP[normalizedCode] : undefined;
  if (!Flag) {
    return (
      <Globe
        className={cn("h-3.5 w-5 shrink-0 text-muted-foreground", className)}
        aria-hidden="true"
      />
    );
  }
  return (
    <Flag
      title={title ?? code}
      className={cn(
        "h-3.5 w-5 shrink-0 rounded-[2px] object-cover shadow-xs",
        className,
      )}
    />
  );
}

export interface PhoneInputProps
  extends Omit<
    React.ComponentProps<"input">,
    "type" | "value" | "onChange" | "defaultValue"
  > {
  value?: string | null;
  onChange?: (value: string) => void;
  defaultCountry?: CountryCode;
}

function PhoneInput({
  value,
  onChange,
  onBlur,
  defaultCountry = DEFAULT_PHONE_COUNTRY,
  id,
  name,
  disabled,
  placeholder,
  className,
  autoFocus,
  required,
  ref,
  "aria-invalid": ariaInvalid,
  "aria-describedby": ariaDescribedBy,
  "aria-label": ariaLabel,
  ...restProps
}: PhoneInputProps) {
  const locale = useLocale();
  const t = useTranslations("common.phoneInput");
  const isRtl = locale.startsWith("ar");

  const [open, setOpen] = React.useState(false);
  const internalInputRef = React.useRef<HTMLInputElement | null>(null);
  const lastEmittedRef = React.useRef<string | null | undefined>(value);

  const initialParsed = React.useMemo(
    () => parsePhoneSmart(value, defaultCountry),
    // Only compute initial state on mount; external updates are handled below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const [selectedCountry, setSelectedCountry] = React.useState<CountryCode>(
    initialParsed.country,
  );
  const [displayValue, setDisplayValue] = React.useState<string>(
    initialParsed.nationalInput,
  );

  React.useEffect(() => {
    if (value === lastEmittedRef.current) {
      return;
    }
    lastEmittedRef.current = value;
    const parsed = parsePhoneSmart(value, defaultCountry);
    setSelectedCountry(parsed.country);
    setDisplayValue(parsed.nationalInput);
  }, [value, defaultCountry]);

  const setInputRef = React.useCallback(
    (node: HTMLInputElement | null) => {
      internalInputRef.current = node;
      if (typeof ref === "function") {
        ref(node);
      } else if (ref) {
        ref.current = node;
      }
    },
    [ref],
  );

  const countries = React.useMemo(() => getCountryOptions(locale), [locale]);
  const pinnedCountries = React.useMemo(
    () => countries.filter((c) => c.isPinned),
    [countries],
  );
  const otherCountries = React.useMemo(
    () => countries.filter((c) => !c.isPinned),
    [countries],
  );

  const selectedOption = React.useMemo(
    () => countries.find((c) => c.code === selectedCountry),
    [countries, selectedCountry],
  );
  const callingCode =
    selectedOption?.callingCode ?? getCountryCallingCode(selectedCountry);
  const resolvedPlaceholder =
    placeholder ?? getPhonePlaceholder(selectedCountry);

  const isInvalid = ariaInvalid === true || ariaInvalid === "true";

  const handleSelectCountry = (option: CountryOption) => {
    const nextCountry = option.code;
    setSelectedCountry(nextCountry);

    if (displayValue.trim()) {
      const next = buildPhoneValueFromNational(displayValue, nextCountry);
      setDisplayValue(next.display);
      lastEmittedRef.current = next.value;
      onChange?.(next.value);
    }

    setOpen(false);
    requestAnimationFrame(() => {
      internalInputRef.current?.focus();
    });
  };

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const next = buildPhoneValueFromNational(e.target.value, selectedCountry);
    if (next.country !== selectedCountry) {
      setSelectedCountry(next.country);
    }
    setDisplayValue(next.display);
    lastEmittedRef.current = next.value;
    onChange?.(next.value);
  };

  const renderCountryItem = (option: CountryOption) => {
    const isSelected = option.code === selectedCountry;
    return (
      <CommandItem
        key={option.code}
        value={option.searchText}
        onSelect={() => handleSelectCountry(option)}
        className="flex items-center gap-2.5 px-2.5 py-2"
      >
        <CountryFlag code={option.code} title={option.name} />
        <span className="flex-1 truncate text-sm">{option.name}</span>
        <span className="shrink-0 text-xs tabular-nums text-muted-foreground" dir="ltr">
          +{option.callingCode}
        </span>
        <Check
          className={cn(
            "h-4 w-4 shrink-0 text-primary",
            isSelected ? "opacity-100" : "opacity-0",
          )}
          aria-hidden="true"
        />
      </CommandItem>
    );
  };

  return (
    <div
      dir="ltr"
      data-slot="phone-input"
      data-invalid={isInvalid ? "true" : undefined}
      className={cn(
        "bg-surface border-input flex h-10 w-full min-w-0 items-center rounded-[var(--radius-input)] border transition-[color,box-shadow,border-color]",
        "focus-within:border-ring focus-within:ring-ring/35 focus-within:ring-[3px] focus-within:shadow-[var(--shadow-soft)]",
        isInvalid &&
          "border-destructive ring-destructive/20 dark:ring-destructive/40 focus-within:border-destructive focus-within:ring-destructive/25",
        disabled && "pointer-events-none cursor-not-allowed opacity-50",
        className,
      )}
    >
      <Popover open={open} onOpenChange={setOpen} modal={true}>
        <PopoverTrigger asChild>
          <button
            type="button"
            disabled={disabled}
            aria-label={t("selectCountry")}
            aria-expanded={open}
            className={cn(
              "border-input hover:bg-accent/50 focus-visible:bg-accent/50 flex h-full shrink-0 items-center gap-1.5 rounded-l-[var(--radius-input)] border-r px-2.5 text-sm transition-colors outline-none",
              "disabled:pointer-events-none disabled:cursor-not-allowed",
            )}
          >
            <CountryFlag
              code={selectedCountry}
              title={selectedOption?.name ?? selectedCountry}
            />
            <span className="text-foreground text-xs font-medium tabular-nums">
              +{callingCode}
            </span>
            <ChevronsUpDown
              className="text-muted-foreground h-3.5 w-3.5 shrink-0 opacity-60"
              aria-hidden="true"
            />
          </button>
        </PopoverTrigger>
        <PopoverContent
          align={isRtl ? "end" : "start"}
          sideOffset={6}
          className="w-[300px] p-0"
          dir={isRtl ? "rtl" : "ltr"}
        >
          <Command
            filter={(itemValue, search) => {
              const q = search.trim().toLowerCase();
              if (!q) return 1;
              return itemValue.toLowerCase().includes(q) ? 1 : 0;
            }}
          >
            <CommandInput placeholder={t("searchCountry")} />
            <CommandList className="max-h-64">
              <CommandEmpty>{t("noCountryFound")}</CommandEmpty>
              <CommandGroup heading={t("popularCountries")}>
                {pinnedCountries.map(renderCountryItem)}
              </CommandGroup>
              <CommandSeparator />
              <CommandGroup heading={t("allCountries")}>
                {otherCountries.map(renderCountryItem)}
              </CommandGroup>
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>

      <input
        ref={setInputRef}
        id={id}
        name={name}
        type="tel"
        inputMode="tel"
        autoComplete="tel-national"
        dir="ltr"
        disabled={disabled}
        autoFocus={autoFocus}
        required={required}
        value={displayValue}
        onChange={handleInputChange}
        onBlur={onBlur}
        placeholder={resolvedPlaceholder}
        aria-invalid={ariaInvalid}
        aria-describedby={ariaDescribedBy}
        aria-label={ariaLabel ?? (id ? undefined : t("phoneNumberLabel"))}
        className="placeholder:text-muted-foreground selection:bg-primary selection:text-primary-foreground h-full w-full min-w-0 rounded-r-[var(--radius-input)] bg-transparent px-3 py-1.5 text-base outline-none disabled:cursor-not-allowed md:text-sm"
        {...restProps}
      />
    </div>
  );
}

export { PhoneInput };

"use client";

import * as React from "react";
import { ChevronDown, Search, Check, X } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  COUNTRY_DIAL_CODES,
  CountryDialCode,
  DEFAULT_COUNTRY_ISO2,
  getCountryByIso2,
  validatePhoneNumber,
} from "@/lib/constants/country-dial-codes";

const PREFERRED_ISO2_BY_DIAL: Record<string, string> = {
  "+91": "IN",
  "+1": "US",
  "+44": "GB",
  "+61": "AU",
};

const COUNTRIES_BY_DIAL_LENGTH = [...COUNTRY_DIAL_CODES].sort(
  (a, b) => b.dialCode.length - a.dialCode.length
);

export function parsePhoneWithCountry(rawValue: string): {
  country: CountryDialCode;
  localDigits: string;
} {
  const trimmed = (rawValue || "").trim();
  const defaultCountry = getCountryByIso2(DEFAULT_COUNTRY_ISO2);
  if (!trimmed) {
    return { country: defaultCountry, localDigits: "" };
  }

  if (trimmed.startsWith("+")) {
    const normalized = `+${trimmed.slice(1).replace(/\D/g, "")}`;
    const matched = COUNTRIES_BY_DIAL_LENGTH.find((c) => normalized.startsWith(c.dialCode));
    if (matched) {
      const preferredIso2 = PREFERRED_ISO2_BY_DIAL[matched.dialCode];
      const country = preferredIso2 ? getCountryByIso2(preferredIso2) : matched;
      return {
        country,
        localDigits: normalized.slice(country.dialCode.length),
      };
    }
  }

  return {
    country: defaultCountry,
    localDigits: trimmed.replace(/\D/g, ""),
  };
}

export function validateCombinedPhone(rawValue: string, label: string): string | null {
  const { country, localDigits } = parsePhoneWithCountry(rawValue);
  if (!localDigits) {
    return `${label} is required.`;
  }
  const err = validatePhoneNumber(country, localDigits);
  if (err) {
    return `${label}: ${err}`;
  }
  return null;
}

interface PhoneCountryInputProps {
  value: string;
  onChange: (combinedValue: string) => void;
  required?: boolean;
  disabled?: boolean;
  ariaLabel?: string;
}

export function PhoneCountryInput({
  value,
  onChange,
  required = false,
  disabled = false,
  ariaLabel = "Phone number",
}: PhoneCountryInputProps) {
  const parsed = React.useMemo(() => parsePhoneWithCountry(value), [value]);
  const [countryIso2, setCountryIso2] = React.useState<string>(parsed.country.iso2);
  const [touched, setTouched] = React.useState(false);
  const [dropdownOpen, setDropdownOpen] = React.useState(false);
  const [countrySearch, setCountrySearch] = React.useState("");
  const dropdownRef = React.useRef<HTMLDivElement>(null);
  const searchInputRef = React.useRef<HTMLInputElement>(null);

  React.useEffect(() => {
    if (value && value.trim().startsWith("+")) {
      setCountryIso2(parsed.country.iso2);
    }
  }, [value, parsed.country.iso2]);

  const selectedCountry = React.useMemo(
    () => getCountryByIso2(countryIso2),
    [countryIso2]
  );

  const localDigits = React.useMemo(() => {
    const trimmed = (value || "").trim();
    if (!trimmed) return "";
    if (trimmed.startsWith("+")) {
      const normalized = `+${trimmed.slice(1).replace(/\D/g, "")}`;
      if (normalized.startsWith(selectedCountry.dialCode)) {
        return normalized.slice(selectedCountry.dialCode.length);
      }
      return parsed.localDigits;
    }
    return trimmed.replace(/\D/g, "");
  }, [value, selectedCountry.dialCode, parsed.localDigits]);

  const filteredCountries = React.useMemo(() => {
    const q = countrySearch.trim().toLowerCase();
    if (!q) return COUNTRY_DIAL_CODES;
    return COUNTRY_DIAL_CODES.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.iso2.toLowerCase().includes(q) ||
        c.dialCode.toLowerCase().includes(q)
    );
  }, [countrySearch]);

  React.useEffect(() => {
    if (!dropdownOpen) return;
    const onMouseDown = (event: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setDropdownOpen(false);
        setCountrySearch("");
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setDropdownOpen(false);
        setCountrySearch("");
      }
    };
    document.addEventListener("mousedown", onMouseDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onMouseDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [dropdownOpen]);

  React.useEffect(() => {
    if (dropdownOpen) {
      const id = window.setTimeout(() => searchInputRef.current?.focus(), 0);
      return () => window.clearTimeout(id);
    }
  }, [dropdownOpen]);

  const phoneValidationError = React.useMemo(
    () => validatePhoneNumber(selectedCountry, localDigits),
    [selectedCountry, localDigits]
  );
  const countryDialDigits = selectedCountry.dialCode.replace(/\D/g, "").length;
  const maxLocalDigitsForTrigger = selectedCountry.maxLength ?? 15 - countryDialDigits;
  const showInlineError = Boolean(
    phoneValidationError &&
      (touched || localDigits.length > maxLocalDigitsForTrigger)
  );
  const combinedPhone = localDigits ? `${selectedCountry.dialCode}${localDigits}` : "";

  const handleCountrySelect = (nextCountry: CountryDialCode) => {
    setCountryIso2(nextCountry.iso2);
    setDropdownOpen(false);
    setCountrySearch("");
    if (localDigits) {
      setTouched(true);
      onChange(`${nextCountry.dialCode}${localDigits}`);
    }
  };

  return (
    <div>
      <div className="flex items-stretch gap-2">
        <div ref={dropdownRef} className="relative shrink-0">
          <button
            type="button"
            disabled={disabled}
            role="combobox"
            aria-expanded={dropdownOpen}
            aria-haspopup="listbox"
            aria-label="Country dialing code"
            title={`${selectedCountry.name} (${selectedCountry.iso2}) ${selectedCountry.dialCode}`}
            onClick={() => {
              setDropdownOpen((prev) => {
                const next = !prev;
                if (!next) setCountrySearch("");
                return next;
              });
            }}
            className="h-full min-w-[96px] px-2.5 py-2.5 rounded-xl bg-card-subtle border border-border-light text-xs font-semibold text-text-primary flex items-center justify-between gap-1.5 hover:border-border-focus/40 focus:outline-none focus:border-brand-purple transition-colors disabled:opacity-60"
          >
            <span className="flex items-center gap-1.5 whitespace-nowrap">
              <span className="text-[11px] font-bold text-text-muted">{selectedCountry.iso2}</span>
              <span>{selectedCountry.dialCode}</span>
            </span>
            <ChevronDown
              className={cn(
                "w-3.5 h-3.5 text-text-muted transition-transform shrink-0",
                dropdownOpen && "rotate-180"
              )}
            />
          </button>

          {dropdownOpen && (
            <div
              role="listbox"
              aria-label="Select country dialing code"
              className="absolute left-0 top-full mt-1.5 w-80 max-w-[calc(100vw-3rem)] rounded-xl bg-card border border-border-light shadow-xl z-50 overflow-hidden"
            >
              <div className="p-2 border-b border-border-light bg-card">
                <div className="relative flex items-center">
                  <Search className="w-3.5 h-3.5 text-text-muted absolute left-2.5 pointer-events-none" />
                  <input
                    ref={searchInputRef}
                    type="text"
                    value={countrySearch}
                    onChange={(e) => setCountrySearch(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && filteredCountries.length > 0) {
                        e.preventDefault();
                        handleCountrySelect(filteredCountries[0]);
                      }
                    }}
                    placeholder="Search country, ISO (IN), or +code..."
                    className="w-full pl-8 pr-7 py-1.5 rounded-lg bg-card-subtle border border-border-light text-xs text-text-primary placeholder:text-text-muted focus:outline-none focus:border-brand-purple"
                  />
                  {countrySearch && (
                    <button
                      type="button"
                      onClick={() => {
                        setCountrySearch("");
                        searchInputRef.current?.focus();
                      }}
                      aria-label="Clear country search"
                      className="absolute right-2 text-text-muted hover:text-text-primary p-0.5"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  )}
                </div>
              </div>

              <div className="max-h-60 overflow-y-auto divide-y divide-border-light/40">
                {filteredCountries.length === 0 ? (
                  <div className="px-3 py-5 text-center text-[11px] text-text-muted">
                    No countries match &ldquo;{countrySearch}&rdquo;
                  </div>
                ) : (
                  filteredCountries.map((country) => {
                    const isSelected = country.iso2 === selectedCountry.iso2;
                    return (
                      <button
                        key={country.iso2}
                        type="button"
                        role="option"
                        aria-selected={isSelected}
                        onClick={() => handleCountrySelect(country)}
                        className={cn(
                          "w-full px-3 py-2 text-left text-xs flex items-center justify-between gap-2 hover:bg-card-subtle transition-colors",
                          isSelected && "bg-card-subtle font-semibold"
                        )}
                      >
                        <span className="truncate text-text-primary">
                          {country.name}{" "}
                          <span className="text-text-muted font-medium">({country.iso2})</span>
                        </span>
                        <span className="flex items-center gap-1.5 shrink-0 font-mono text-text-secondary">
                          <span>{country.dialCode}</span>
                          {isSelected && <Check className="w-3.5 h-3.5 text-brand-purple" />}
                        </span>
                      </button>
                    );
                  })
                )}
              </div>
            </div>
          )}
        </div>

        <input
          type="tel"
          inputMode="numeric"
          required={required}
          disabled={disabled}
          aria-label={ariaLabel}
          aria-invalid={showInlineError}
          placeholder={selectedCountry.placeholder || "9876543210"}
          value={localDigits}
          onChange={(e) => {
            const digits = e.target.value.replace(/\D/g, "");
            onChange(digits ? `${selectedCountry.dialCode}${digits}` : "");
          }}
          onBlur={() => {
            if (localDigits) setTouched(true);
          }}
          className={cn(
            "flex-1 min-w-0 px-3.5 py-2.5 rounded-xl bg-card-subtle border text-xs font-semibold text-text-primary focus:outline-none",
            showInlineError
              ? "border-rose-500 focus:border-rose-500"
              : "border-border-light focus:border-brand-purple"
          )}
        />
      </div>

      {showInlineError ? (
        <p className="text-[11px] text-rose-500 mt-1 font-medium" role="alert">
          {phoneValidationError}
        </p>
      ) : (
        <p className="text-[11px] text-text-muted mt-1">
          {selectedCountry.name} ({selectedCountry.dialCode}):{" "}
          {selectedCountry.minLength !== undefined && selectedCountry.maxLength !== undefined
            ? selectedCountry.minLength === selectedCountry.maxLength
              ? `${selectedCountry.minLength} digits`
              : `${selectedCountry.minLength}–${selectedCountry.maxLength} digits`
            : "E.164 (7–15 total digits)"}
          {combinedPhone ? ` • Will save as ${combinedPhone}` : ""}
        </p>
      )}
    </div>
  );
}

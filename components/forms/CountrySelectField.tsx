"use client";

import { useState } from "react";
import { Control, Controller, FieldError, FieldValues, Path } from "react-hook-form";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Check, ChevronsUpDown } from "lucide-react";
import { cn } from "@/lib/utils";
import s from "./forms.module.css";
import { COUNTRIES, countryByCode, flagEmoji } from "@/ui/countries";

type CountrySelectProps<T extends FieldValues> = {
  name: Path<T>;
  label: string;
  control: Control<T>;
  error?: FieldError;
  required?: boolean;
};

const CountrySelect = ({
  value,
  onChange,
  id,
}: {
  value: string;
  onChange: (value: string) => void;
  id: string;
}) => {
  const [open, setOpen] = useState(false);
  const selected = value ? countryByCode(value) : undefined;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          id={id}
          role="combobox"
          aria-labelledby={`${id}-label ${id}`}
          aria-expanded={open}
          className={s.trigger}
        >
          {selected ? (
            <span className="flex items-center gap-2">
              <span aria-hidden>{flagEmoji(selected.code)}</span>
              <span>{selected.name}</span>
            </span>
          ) : (
            "Select your country..."
          )}
          <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className={cn("w-full p-0", s.menu)} align="start">
        <Command className={s.menuInner}>
          <CommandInput placeholder="Search countries..." className="country-select-input" />
          <CommandEmpty className="country-select-empty">No country found.</CommandEmpty>
          <CommandList className={cn("max-h-60 scrollbar-hide-default", s.menuInner)}>
            <CommandGroup className={s.menuInner}>
              {COUNTRIES.map((country) => (
                <CommandItem
                  key={country.code}
                  value={`${country.name} ${country.code}`}
                  onSelect={() => {
                    onChange(country.code);
                    setOpen(false);
                  }}
                  className={s.menuItem}
                >
                  <Check
                    className={cn(
                      "mr-2 h-4 w-4", s.check,
                      value === country.code ? "opacity-100" : "opacity-0",
                    )}
                  />
                  <span className="flex items-center gap-2">
                    <span aria-hidden>{flagEmoji(country.code)}</span>
                    <span>{country.name}</span>
                  </span>
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
};

export const CountrySelectField = <T extends FieldValues>({
  name,
  label,
  control,
  error,
  required = false,
}: CountrySelectProps<T>) => {
  return (
    <div className={s.field}>
      <Label id={`${name}-label`} htmlFor={name} className={s.label}>
        {label}
      </Label>
      <Controller
        name={name}
        control={control}
        rules={{ required: required ? `Please select ${label.toLowerCase()}` : false }}
        render={({ field }) => (
          <CountrySelect id={name} value={field.value} onChange={field.onChange} />
        )}
      />
      {error && <p className={s.error} role="alert">{error.message}</p>}
      <p className={s.hint}>
        Used to pick sensible currency and market defaults.
      </p>
    </div>
  );
};

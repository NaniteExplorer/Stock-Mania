"use client";

import React, { useState } from "react";
import { Eye, EyeOff } from "lucide-react";
import {Label} from "@/components/ui/label";
import {Input} from "@/components/ui/input";
import {cn} from "@/lib/utils";
import s from "./forms.module.css";

const InputField = ({
  name,
  label,
  placeholder,
  type = "text",
  register,
  error,
  validation,
  disabled,
  value,
}: FormInputProps) => {
  const isPassword = type === "password";
  const [visible, setVisible] = useState(false);

  return (
    <div className={s.field}>
      <Label htmlFor={name} className={s.label}>
        {label}
      </Label>
      <div className={s.control}>
        <Input
          type={isPassword && visible ? "text" : type}
          id={name}
          placeholder={placeholder}
          value={value}
          aria-invalid={error ? true : undefined}
          className={cn(s.input, {
            [s.disabled]: disabled,
            [s.inputPassword]: isPassword,
          })}
          {...register(name, validation)}
        />
        {isPassword && (
          <button
            type="button"
            onClick={() => setVisible((v) => !v)}
            aria-label={visible ? "Hide password" : "Show password"}
            aria-pressed={visible}
            aria-controls={name}
            disabled={disabled}
            className={s.reveal}
          >
            {visible ? <EyeOff className="h-4 w-4" aria-hidden /> : <Eye className="h-4 w-4" aria-hidden />}
          </button>
        )}
      </div>
      {error && <p className={s.error} role="alert">{error.message}</p>}
    </div>
  );
};

export default InputField;

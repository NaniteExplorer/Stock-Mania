"use client";

import { useState } from "react";
import Link from "next/link";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { MailCheck } from "lucide-react";
import s from "../auth.module.css";
import InputField from "@/components/forms/InputField";
import { requestPasswordReset } from "@/infra/auth/actions";

interface ForgotForm {
  email: string;
}

const ForgotPassword = () => {
  const [sentTo, setSentTo] = useState<string | null>(null);
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<ForgotForm>({ defaultValues: { email: "" }, mode: "onBlur" });

  const onSubmit = async ({ email }: ForgotForm) => {
    try {
      // Always reports success — the response must not reveal whether an
      // account exists for this address.
      await requestPasswordReset(email);
      setSentTo(email);
      toast.success("Check your inbox", {
        description:
          "If an account exists for that email, a reset link is on its way.",
      });
    } catch {
      toast.error("Something went wrong", {
        description: "Please try again in a moment.",
      });
    }
  };

  if (sentTo) {
    return (
      <div className={s.center}>
        <span className={s.sentIcon}>
          <MailCheck className="h-7 w-7" aria-hidden />
        </span>
        <h1 className={s.title}>Check your email</h1>
        <p className={s.lede}>
          If an account exists for{" "}
          <strong>{sentTo}</strong>,
          we&apos;ve sent a link to reset your password. The link expires in 1
          hour.
        </p>
        <Link
          href="/sign-in"
          className={s.cta}
        >
          Back to sign in
        </Link>
      </div>
    );
  }

  return (
    <>
      <h1 className={s.title}>Forgot password?</h1>
      <p className={s.lede}>
        Enter the email linked to your account and we&apos;ll send you a secure
        link to reset your password.
      </p>

      <form onSubmit={handleSubmit(onSubmit)} className={s.form}>
        <InputField
          name="email"
          label="Email"
          placeholder="you@company.com"
          register={register}
          error={errors.email}
          validation={{
            required: "Email is required",
            pattern: {
              value: /^[^\s@]+@[^\s@]+\.[^\s@]+$/,
              message: "Enter a valid email",
            },
          }}
        />

        <button type="submit" disabled={isSubmitting} aria-busy={isSubmitting} className={s.ctaFull}>
          {isSubmitting ? "Sending link…" : "Send reset link"}
        </button>

        <p className={s.muted}>
          Remembered it?{" "}
          <Link href="/sign-in" className={s.textLink}>
            Back to sign in
          </Link>
        </p>
      </form>
    </>
  );
};

export default ForgotPassword;

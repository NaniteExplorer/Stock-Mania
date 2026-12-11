"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import s from "../auth.module.css";
import InputField from "@/components/forms/InputField";
import { resetPassword } from "@/infra/auth/actions";

interface ResetForm {
  newPassword: string;
  confirmPassword: string;
}

export default function ResetForm({ token }: { token: string }) {
  const router = useRouter();
  const {
    register,
    handleSubmit,
    getValues,
    formState: { errors, isSubmitting },
  } = useForm<ResetForm>({
    defaultValues: { newPassword: "", confirmPassword: "" },
    mode: "onBlur",
  });

  if (!token) {
    return (
      <div className={s.center}>
        <h1 className={s.title}>Invalid reset link</h1>
        <p className={s.lede}>
          This link is missing its token or has expired. Request a new one to continue.
        </p>
        <Link href="/forgot-password" className={s.cta}>
          Request a new link
        </Link>
      </div>
    );
  }

  const onSubmit = async ({ newPassword }: ResetForm) => {
    try {
      const result = await resetPassword(token, newPassword);
      if (result.success) {
        toast.success("Password updated", {
          description: "You can now sign in with your new password.",
        });
        router.push("/sign-in");
      } else {
        toast.error("Couldn't reset password", { description: result.error });
      }
    } catch {
      toast.error("Something went wrong", {
        description: "Please try again in a moment.",
      });
    }
  };

  return (
    <>
      <h1 className={s.title}>Set a new password</h1>
      <p className={s.lede}>
        Choose a strong password you don&apos;t use anywhere else.
      </p>

      <form onSubmit={handleSubmit(onSubmit)} className={s.form}>
        <InputField
          name="newPassword"
          label="New password"
          type="password"
          placeholder="At least 8 characters"
          register={register}
          error={errors.newPassword}
          validation={{
            required: "Password is required",
            minLength: { value: 8, message: "Use at least 8 characters" },
          }}
        />

        <InputField
          name="confirmPassword"
          label="Confirm password"
          type="password"
          placeholder="Re-enter your password"
          register={register}
          error={errors.confirmPassword}
          validation={{
            required: "Please confirm your password",
            validate: (value: string) =>
              value === getValues("newPassword") || "Passwords do not match",
          }}
        />

        <button type="submit" disabled={isSubmitting} aria-busy={isSubmitting} className={s.ctaFull}>
          {isSubmitting ? "Updating…" : "Update password"}
        </button>

        <p className={s.muted}>
          <Link href="/sign-in" className={s.textLink}>
            Back to sign in
          </Link>
        </p>
      </form>
    </>
  );
}

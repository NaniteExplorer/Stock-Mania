"use client";

import Link from "next/link";
import { useForm } from "react-hook-form";
import s from "../auth.module.css";
import InputField from "../../../components/forms/InputField";
import FooterLink from "@/components/forms/FooterLink";
import { toast } from "sonner";
import { useRouter } from "next/navigation";
import { signInWithEmail } from "@/infra/auth/actions";

const SignIn = () => {
  const router = useRouter();
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<SignInFormData>({
    defaultValues: {
      email: "",
      password: "",
    },
    mode: "onBlur",
  });

  const onSubmit = async (data: SignInFormData) => {
    try {
      const result = await signInWithEmail(data);
      if (result.success) {
        toast.success("Welcome back!");
        router.push("/dashboard");
      } else {
        toast.error(result.error ?? "We couldn't sign you in.");
      }
    } catch (e) {
      console.error(e);
      toast.error("We couldn't sign you in. Please try again.");
    }
  };

  return (
    <>
      <h1 className={s.title}>Welcome back</h1>
      <p className={s.lede}>
        Sign in to track your complete net worth — accounts, investments, ESOPs
        and assets — alongside live markets and AI signals.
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
            pattern: { value: /^[^\s@]+@[^\s@]+\.[^\s@]+$/, message: "Enter a valid email address" },
          }}
        />

        <InputField
          name="password"
          label="Password"
          placeholder="Enter your password"
          type="password"
          register={register}
          error={errors.password}
          validation={{ required: "Password is required", minLength: 8 }}
        />

        <div className={s.rowEnd}>
          <Link
            href="/forgot-password"
            className={s.textLink}
          >
            Forgot password?
          </Link>
        </div>

        <button type="submit" disabled={isSubmitting} aria-busy={isSubmitting} className={s.ctaFull}>
          {isSubmitting ? "Signing in" : "Enter dashboard"}
        </button>

        <FooterLink
          text="Don't have an account?"
          linkText="Create an account"
          href="/sign-up"
        />
      </form>
    </>
  );
};
export default SignIn;

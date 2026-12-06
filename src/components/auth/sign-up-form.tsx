"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Controller, useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useQuery } from "@tanstack/react-query";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { AlertCircle, Check, CheckCircle2, Copy, Loader2 } from "lucide-react";
import { z } from "zod";

import { Link } from "@/i18n/routing";
import {
  checkTenantEmailAvailabilityAction,
  requestTenantAccountAction,
} from "@/app/actions/auth";
import {
  getPublicCountriesAction,
  getPublicCurrenciesAction,
  getPublicPlansAction,
  getPublicSpecialtiesAction,
} from "@/app/actions/public";
import {
  mapSignUpErrorKey,
  mapSignUpFieldErrorKey,
  mapTenantEmailConflictKey,
  type SignUpErrorKey,
  type TenantEmailConflictErrorKey,
} from "@/lib/auth-errors";
import {
  createTenantRequestSchema,
  type TenantEmailConflictCode,
  type TenantRequestFormData,
} from "@/types/tenant-request.types";
import type {
  TenantOwnerProfileRecord,
  TenantSubscriptionRecord,
} from "@/types/subscription.types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PasswordInput } from "@/components/ui/password-input";
import { PhoneInput } from "@/components/ui/phone-input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { StatusBadge } from "@/components/ui/status-badge";

type SubmittedRequest = {
  requestRef: string;
  clinicName: string;
  email: string;
  subscription: TenantSubscriptionRecord;
  profile: TenantOwnerProfileRecord;
};

const emailCheckSchema = z.string().trim().email();

function getConflictActionLink(
  code: TenantEmailConflictCode | undefined,
): { href: "/request-status" | "/sign-in"; key: "conflictTrackRequestLink" | "conflictSignInLink" } | null {
  if (!code) return null;
  if (code === "pending_approval" || code === "provisioning" || code === "rejected") {
    return { href: "/request-status", key: "conflictTrackRequestLink" };
  }
  if (code === "active_account" || code === "platform_admin") {
    return { href: "/sign-in", key: "conflictSignInLink" };
  }
  return null;
}

type EmailCheckState = {
  status: "idle" | "checking" | "available" | "taken";
  checkedEmail: string;
  conflictCode?: TenantEmailConflictCode;
  errorKey?: TenantEmailConflictErrorKey;
};

export function SignUpForm({ planId }: { planId?: string }) {
  const t = useTranslations("auth.signUp");
  const tPlans = useTranslations("landing.pricingExtra");
  const tPeriods = useTranslations("appOwner.planEditor.periods");
  const locale = useLocale();

  const [isLoading, setIsLoading] = useState(false);
  const [submitted, setSubmitted] = useState<SubmittedRequest | null>(null);
  const [copied, setCopied] = useState(false);
  const [submitError, setSubmitError] = useState<{
    errorKey: SignUpErrorKey;
    conflictCode?: TenantEmailConflictCode;
  } | null>(null);
  const [emailCheck, setEmailCheck] = useState<EmailCheckState>({
    status: "idle",
    checkedEmail: "",
  });
  const emailCheckSeqRef = useRef(0);

  const validationSchema = useMemo(
    () =>
      createTenantRequestSchema({
        fullNameMin: t("validation.fullNameMin"),
        fullNameMax: t("validation.fullNameMax"),
        emailInvalid: t("validation.emailInvalid"),
        emailMax: t("validation.emailMax"),
        phoneInvalid: t("validation.phoneInvalid"),
        passwordMin: t("validation.passwordMin"),
        passwordMax: t("validation.passwordMax"),
        passwordComplexity: t("validation.passwordComplexity"),
        confirmPasswordRequired: t("validation.confirmPasswordRequired"),
        passwordsMismatch: t("validation.passwordsMismatch"),
        clinicNameMin: t("validation.clinicNameMin"),
        clinicNameMax: t("validation.clinicNameMax"),
        registrationNumberMax: t("validation.registrationNumberMax"),
        clinicEmailInvalid: t("validation.clinicEmailInvalid"),
        clinicEmailMax: t("validation.clinicEmailMax"),
        clinicPhoneInvalid: t("validation.clinicPhoneInvalid"),
        countryRequired: t("validation.countryRequired"),
        currencyRequired: t("validation.currencyRequired"),
        specialtyRequired: t("validation.specialtyRequired"),
        planRequired: t("validation.planRequired"),
      }),
    [t],
  );

  const { data: plans = [], isLoading: plansLoading } = useQuery({
    queryKey: ["public-plans"],
    queryFn: () => getPublicPlansAction(),
    staleTime: 5 * 60 * 1000,
  });

  const { data: specialties = [], isLoading: specialtiesLoading } = useQuery({
    queryKey: ["public-specialties"],
    queryFn: () => getPublicSpecialtiesAction(),
    staleTime: 5 * 60 * 1000,
  });

  const { data: countries = [], isLoading: countriesLoading } = useQuery({
    queryKey: ["public-countries"],
    queryFn: () => getPublicCountriesAction(),
    staleTime: 5 * 60 * 1000,
  });

  const { data: currencies = [], isLoading: currenciesLoading } = useQuery({
    queryKey: ["public-currencies"],
    queryFn: () => getPublicCurrenciesAction(),
    staleTime: 5 * 60 * 1000,
  });

  const {
    register,
    control,
    handleSubmit,
    setValue,
    setError,
    clearErrors,
    trigger,
    watch,
    formState: { errors },
  } = useForm<TenantRequestFormData>({
    resolver: zodResolver(validationSchema),
    defaultValues: {
      fullName: "",
      email: "",
      phone: "",
      password: "",
      confirmPassword: "",
      clinicName: "",
      registrationNumber: "",
      clinicEmail: "",
      clinicPhone: "",
      countryId: "",
      currencyId: "",
      specialtyId: "",
      planId: planId ?? "",
    },
  });

  const errorsRef = useRef(errors);
  const emailCheckRef = useRef(emailCheck);
  const prevLocaleRef = useRef(locale);

  useEffect(() => {
    errorsRef.current = errors;
  }, [errors]);

  useEffect(() => {
    emailCheckRef.current = emailCheck;
  }, [emailCheck]);

  useEffect(() => {
    if (prevLocaleRef.current === locale) return;
    prevLocaleRef.current = locale;

    const clientFields = Object.entries(errorsRef.current)
      .filter(([, err]) => err && err.type !== "server")
      .map(([field]) => field as keyof TenantRequestFormData);
    if (clientFields.length > 0) {
      void trigger(clientFields);
    }

    if (
      emailCheckRef.current.status === "taken" &&
      emailCheckRef.current.errorKey
    ) {
      setError("email", {
        type: "server",
        message: t(emailCheckRef.current.errorKey),
      });
    }
  }, [locale, t, trigger, setError]);

  const selectedPlanId = watch("planId");
  const selectedSpecialtyId = watch("specialtyId");
  const selectedCountryId = watch("countryId");
  const selectedCurrencyId = watch("currencyId");

  const handleCountryChange = (nextCountryId: string) => {
    setValue("countryId", nextCountryId, { shouldValidate: true });
    const matchedCountry = countries.find((c) => c.id === nextCountryId);
    if (
      matchedCountry?.default_currency_id &&
      currencies.some((cur) => cur.id === matchedCountry.default_currency_id)
    ) {
      setValue("currencyId", matchedCountry.default_currency_id, {
        shouldValidate: true,
      });
    }
  };

  useEffect(() => {
    if (plansLoading || plans.length === 0) return;
    const validIds = plans.map((p) => p.id);
    if (planId && validIds.includes(planId)) {
      if (selectedPlanId !== planId) setValue("planId", planId);
      return;
    }
    if (!validIds.includes(selectedPlanId)) {
      setValue("planId", plans[0].id);
    }
  }, [plansLoading, plans, planId, selectedPlanId, setValue]);

  const emailRegister = register("email");

  const handleEmailBlur = async (e: React.FocusEvent<HTMLInputElement>) => {
    await emailRegister.onBlur(e);
    const normalized = e.target.value.trim().toLowerCase();
    if (!emailCheckSchema.safeParse(normalized).success) {
      setEmailCheck({ status: "idle", checkedEmail: "" });
      return;
    }
    if (
      emailCheck.checkedEmail === normalized &&
      (emailCheck.status === "available" || emailCheck.status === "taken")
    ) {
      return;
    }

    const seq = ++emailCheckSeqRef.current;
    setEmailCheck({ status: "checking", checkedEmail: normalized });

    try {
      const res = await checkTenantEmailAvailabilityAction(normalized);
      if (emailCheckSeqRef.current !== seq) return;

      if (res.available === true) {
        setEmailCheck({ status: "available", checkedEmail: normalized });
        clearErrors("email");
      } else if (res.available === false) {
        const errorKey = mapTenantEmailConflictKey(res.conflictCode);
        setEmailCheck({
          status: "taken",
          checkedEmail: normalized,
          conflictCode: res.conflictCode,
          errorKey,
        });
        setError("email", { type: "server", message: t(errorKey) });
      } else {
        setEmailCheck({ status: "idle", checkedEmail: "" });
      }
    } catch {
      if (emailCheckSeqRef.current === seq) {
        setEmailCheck({ status: "idle", checkedEmail: "" });
      }
    }
  };

  const onSubmit = async (data: TenantRequestFormData) => {
    setSubmitError(null);
    const normalizedEmail = data.email.trim().toLowerCase();
    if (
      emailCheck.status === "taken" &&
      emailCheck.checkedEmail === normalizedEmail
    ) {
      const errorKey: SignUpErrorKey =
        emailCheck.errorKey ?? "errors.unexpected";
      setError("email", { type: "server", message: t(errorKey) });
      setSubmitError({ errorKey, conflictCode: emailCheck.conflictCode });
      return;
    }

    setIsLoading(true);
    try {
      const result = await requestTenantAccountAction(data);
      if ("error" in result) {
        const errorKey = mapSignUpErrorKey(result.error, result.conflictCode);
        if (result.fieldErrors) {
          for (const [field, rawMessage] of Object.entries(result.fieldErrors)) {
            if (rawMessage) {
              const fieldKey = mapSignUpFieldErrorKey(
                field,
                rawMessage,
                result.conflictCode,
              );
              setError(field as keyof TenantRequestFormData, {
                type: "server",
                message: t(fieldKey),
              });
            }
          }
        }
        if (result.conflictCode) {
          setEmailCheck({
            status: "taken",
            checkedEmail: normalizedEmail,
            conflictCode: result.conflictCode,
            errorKey: mapTenantEmailConflictKey(result.conflictCode),
          });
        }
        setSubmitError({
          errorKey,
          conflictCode: result.conflictCode,
        });
        toast.error(t(errorKey));
        return;
      }
      setSubmitted({
        requestRef: result.requestRef,
        clinicName: result.clinicName,
        email: result.email,
        subscription: result.subscription,
        profile: result.profile,
      });
      toast.success(t("requestSubmittedTitle"));
    } catch {
      const errorKey: SignUpErrorKey = "errors.unexpected";
      setSubmitError({ errorKey });
      toast.error(t(errorKey));
    } finally {
      setIsLoading(false);
    }
  };

  const handleCopyRef = async () => {
    if (!submitted) return;
    try {
      await navigator.clipboard.writeText(submitted.requestRef);
      setCopied(true);
      toast.success(t("copiedRef"));
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error(t("errors.copyRefFailed"));
    }
  };

  if (submitted) {
    return (
      <div className="space-y-6 text-center py-2">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-accent-green-soft text-accent-green">
          <CheckCircle2 className="h-6 w-6" />
        </div>
        <div className="space-y-2">
          <h3 className="text-xl font-bold text-foreground">
            {t("requestSubmittedTitle")}
          </h3>
          <p className="text-sm text-muted-foreground">
            {t("requestSubmittedDescription", {
              clinic: submitted.clinicName,
              email: submitted.email,
            })}
          </p>
        </div>

        <div className="rounded-lg border border-border bg-muted/40 p-4 space-y-3">
          <div className="flex items-center justify-center gap-2">
            <span className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
              {t("referenceNumberLabel")}
            </span>
            <StatusBadge status="pending_approval" />
          </div>
          <div className="flex items-center justify-center gap-2">
            <span className="font-mono text-2xl font-bold tracking-wider text-foreground">
              {submitted.requestRef}
            </span>
            <Button
              type="button"
              variant="outline"
              size="icon"
              onClick={handleCopyRef}
              aria-label={t("copyRef")}
            >
              {copied ? (
                <Check className="h-4 w-4 text-accent-green" />
              ) : (
                <Copy className="h-4 w-4" />
              )}
            </Button>
          </div>
          <dl className="grid grid-cols-1 gap-1.5 border-t border-border pt-3 text-start text-xs">
            <div className="flex items-center justify-between gap-2">
              <dt className="text-muted-foreground">{t("ownerLabel")}</dt>
              <dd className="font-medium text-foreground">
                {submitted.profile.full_name || submitted.profile.email}
              </dd>
            </div>
            {submitted.subscription.plan?.name && (
              <div className="flex items-center justify-between gap-2">
                <dt className="text-muted-foreground">{t("planLabel")}</dt>
                <dd className="font-medium text-foreground">
                  {submitted.subscription.plan.name}
                </dd>
              </div>
            )}
            <div className="flex items-center justify-between gap-2">
              <dt className="text-muted-foreground">
                {t("subscriptionStatusLabel")}
              </dt>
              <dd>
                <StatusBadge status={submitted.subscription.status} />
              </dd>
            </div>
          </dl>
        </div>

        <div className="flex flex-col sm:flex-row gap-3 justify-center">
          <Button asChild variant="default">
            <Link
              href={`/request-status?ref=${encodeURIComponent(submitted.requestRef)}`}
            >
              {t("trackRequestButton")}
            </Link>
          </Button>
          <Button asChild variant="outline">
            <Link href="/sign-in">{t("backToSignIn")}</Link>
          </Button>
        </div>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit(onSubmit)} className="space-y-6 font-sans">
      <section className="space-y-4">
        <h3 className="text-sm font-semibold uppercase tracking-wider text-muted-foreground">
          {t("ownerSectionTitle")}
        </h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="space-y-2">
            <Label htmlFor="fullName">{t("fullNameLabel")}</Label>
            <Input
              id="fullName"
              type="text"
              placeholder={t("fullNamePlaceholder")}
              {...register("fullName")}
            />
            {errors.fullName && (
              <p className="text-xs text-destructive">{errors.fullName.message}</p>
            )}
          </div>
          <div className="space-y-2">
            <Label htmlFor="phone">{t("phoneLabel")}</Label>
            <Controller
              name="phone"
              control={control}
              render={({ field }) => (
                <PhoneInput
                  id="phone"
                  value={field.value}
                  onChange={field.onChange}
                  onBlur={field.onBlur}
                  aria-invalid={Boolean(errors.phone)}
                />
              )}
            />
            {errors.phone && (
              <p className="text-xs text-destructive">{errors.phone.message}</p>
            )}
          </div>
        </div>

        <div className="space-y-2">
          <Label htmlFor="email">{t("emailLabel")}</Label>
          <Input
            id="email"
            type="email"
            placeholder={t("emailPlaceholder")}
            name={emailRegister.name}
            ref={emailRegister.ref}
            onChange={(e) => {
              emailCheckSeqRef.current += 1;
              setEmailCheck({ status: "idle", checkedEmail: "" });
              setSubmitError(null);
              clearErrors("email");
              void emailRegister.onChange(e);
            }}
            onBlur={handleEmailBlur}
          />
          {emailCheck.status === "checking" && (
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <Loader2 className="h-3 w-3 animate-spin" />
              <span>{t("checkingEmail")}</span>
            </p>
          )}
          {emailCheck.status === "available" && !errors.email && (
            <p className="flex items-center gap-1.5 text-xs text-accent-green">
              <Check className="h-3 w-3" />
              <span>{t("emailAvailable")}</span>
            </p>
          )}
          {errors.email && (
            <div className="space-y-1">
              <p className="text-xs text-destructive">{errors.email.message}</p>
              {(() => {
                const actionLink = getConflictActionLink(emailCheck.conflictCode);
                if (!actionLink) return null;
                return (
                  <Link
                    href={actionLink.href}
                    className="inline-block text-xs font-medium text-primary hover:underline"
                  >
                    {t(actionLink.key)}
                  </Link>
                );
              })()}
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="space-y-2">
            <Label htmlFor="password">{t("passwordLabel")}</Label>
            <PasswordInput
              id="password"
              placeholder={t("passwordPlaceholder")}
              {...register("password")}
            />
            <p className="text-xs text-muted-foreground">{t("passwordHint")}</p>
            {errors.password && (
              <p className="text-xs text-destructive">{errors.password.message}</p>
            )}
          </div>
          <div className="space-y-2">
            <Label htmlFor="confirmPassword">{t("confirmPasswordLabel")}</Label>
            <PasswordInput
              id="confirmPassword"
              placeholder={t("confirmPasswordPlaceholder")}
              {...register("confirmPassword")}
            />
            {errors.confirmPassword && (
              <p className="text-xs text-destructive">
                {errors.confirmPassword.message}
              </p>
            )}
          </div>
        </div>
      </section>

      <Separator />

      <section className="space-y-4">
        <h3 className="text-sm font-semibold uppercase tracking-wider text-muted-foreground">
          {t("clinicSectionTitle")}
        </h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="space-y-2">
            <Label htmlFor="clinicName">{t("clinicNameLabel")}</Label>
            <Input
              id="clinicName"
              type="text"
              placeholder={t("clinicNamePlaceholder")}
              {...register("clinicName")}
            />
            {errors.clinicName && (
              <p className="text-xs text-destructive">
                {errors.clinicName.message}
              </p>
            )}
          </div>
          <div className="space-y-2">
            <Label htmlFor="registrationNumber">
              {t("registrationNumberLabel")}
            </Label>
            <Input
              id="registrationNumber"
              type="text"
              placeholder={t("registrationNumberPlaceholder")}
              {...register("registrationNumber")}
            />
            {errors.registrationNumber && (
              <p className="text-xs text-destructive">
                {errors.registrationNumber.message}
              </p>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="space-y-2">
            <Label htmlFor="clinicPhone">{t("clinicPhoneLabel")}</Label>
            <Controller
              name="clinicPhone"
              control={control}
              render={({ field }) => (
                <PhoneInput
                  id="clinicPhone"
                  value={field.value}
                  onChange={field.onChange}
                  onBlur={field.onBlur}
                  aria-invalid={Boolean(errors.clinicPhone)}
                />
              )}
            />
            {errors.clinicPhone && (
              <p className="text-xs text-destructive">
                {errors.clinicPhone.message}
              </p>
            )}
          </div>
          <div className="space-y-2">
            <Label htmlFor="clinicEmail">{t("clinicEmailLabel")}</Label>
            <Input
              id="clinicEmail"
              type="email"
              placeholder={t("clinicEmailPlaceholder")}
              {...register("clinicEmail")}
            />
            {errors.clinicEmail && (
              <p className="text-xs text-destructive">
                {errors.clinicEmail.message}
              </p>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="space-y-2">
            <Label htmlFor="countryId">{t("countryLabel")}</Label>
            {countriesLoading ? (
              <div className="flex items-center gap-2 py-2 text-xs text-muted-foreground">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                <span>{t("loadingCountries")}</span>
              </div>
            ) : (
              <Select
                value={selectedCountryId}
                onValueChange={handleCountryChange}
              >
                <SelectTrigger
                  id="countryId"
                  className="w-full"
                  aria-invalid={Boolean(errors.countryId)}
                >
                  <SelectValue placeholder={t("countryPlaceholder")} />
                </SelectTrigger>
                <SelectContent>
                  {countries.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.flag_emoji ? `${c.flag_emoji} ` : ""}
                      {locale === "ar" && c.name_ar ? c.name_ar : c.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            {errors.countryId && (
              <p className="text-xs text-destructive">
                {errors.countryId.message}
              </p>
            )}
          </div>

          <div className="space-y-2">
            <Label htmlFor="currencyId">{t("currencyLabel")}</Label>
            {currenciesLoading ? (
              <div className="flex items-center gap-2 py-2 text-xs text-muted-foreground">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                <span>{t("loadingCurrencies")}</span>
              </div>
            ) : (
              <Select
                value={selectedCurrencyId}
                onValueChange={(val) =>
                  setValue("currencyId", val, { shouldValidate: true })
                }
              >
                <SelectTrigger
                  id="currencyId"
                  className="w-full"
                  aria-invalid={Boolean(errors.currencyId)}
                >
                  <SelectValue placeholder={t("currencyPlaceholder")} />
                </SelectTrigger>
                <SelectContent>
                  {currencies.map((cur) => {
                    const labelName =
                      locale === "ar" && cur.name_ar ? cur.name_ar : cur.name;
                    const labelSymbol =
                      locale === "ar" && cur.symbol_ar
                        ? cur.symbol_ar
                        : cur.symbol;
                    return (
                      <SelectItem key={cur.id} value={cur.id}>
                        {cur.code} — {labelName} ({labelSymbol})
                      </SelectItem>
                    );
                  })}
                </SelectContent>
              </Select>
            )}
            <p className="text-xs text-muted-foreground">
              {t("currencyAutoSelectedHint")}
            </p>
            {errors.currencyId && (
              <p className="text-xs text-destructive">
                {errors.currencyId.message}
              </p>
            )}
          </div>
        </div>

        <div className="space-y-2">
          <Label htmlFor="specialtyId">{t("specialtyLabel")}</Label>
          {specialtiesLoading ? (
            <div className="flex items-center gap-2 py-2 text-xs text-muted-foreground">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              <span>{t("loadingSpecialties")}</span>
            </div>
          ) : (
            <Select
              value={selectedSpecialtyId}
              onValueChange={(val) =>
                setValue("specialtyId", val, { shouldValidate: true })
              }
            >
              <SelectTrigger id="specialtyId" className="w-full">
                <SelectValue placeholder={t("specialtyPlaceholder")} />
              </SelectTrigger>
              <SelectContent>
                {specialties.map((s) => (
                  <SelectItem key={s.id} value={s.id}>
                    {locale === "ar" && s.name_ar ? s.name_ar : s.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          {errors.specialtyId && (
            <p className="text-xs text-destructive">
              {errors.specialtyId.message}
            </p>
          )}
        </div>
      </section>

      <Separator />

      <section className="space-y-3">
        <h3 className="text-sm font-semibold uppercase tracking-wider text-muted-foreground">
          {t("planSectionTitle")}
        </h3>
        {plansLoading ? (
          <div className="flex items-center gap-2 py-4 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
            <span>{t("loadingPlans")}</span>
          </div>
        ) : plans.length === 0 ? (
          <p className="text-sm text-destructive">{t("noPlansAvailable")}</p>
        ) : (
          <RadioGroup
            value={selectedPlanId}
            onValueChange={(val) =>
              setValue("planId", val, { shouldValidate: true })
            }
            className="grid grid-cols-1 sm:grid-cols-2 gap-3"
          >
            {plans.map((plan) => {
              const formattedPrice =
                plan.price === 0
                  ? tPlans("free")
                  : new Intl.NumberFormat(locale, {
                      style: "currency",
                      currency: plan.currency || "USD",
                      maximumFractionDigits: plan.price % 1 === 0 ? 0 : 2,
                    }).format(plan.price);
              return (
                <Label
                  key={plan.id}
                  htmlFor={`plan-${plan.id}`}
                  className={`flex cursor-pointer flex-col justify-between rounded-lg border p-3.5 transition-colors hover:bg-accent ${
                    selectedPlanId === plan.id
                      ? "border-primary bg-primary/5"
                      : "border-border"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                      <RadioGroupItem value={plan.id} id={`plan-${plan.id}`} />
                      <span className="font-semibold text-foreground">
                        {plan.name}
                      </span>
                    </div>
                    <span className="text-sm font-bold text-primary">
                      {formattedPrice}
                    </span>
                  </div>
                  <p className="mt-1.5 ps-6 text-xs text-muted-foreground">
                    {tPeriods(plan.billing_period)}
                    {plan.trial_days > 0
                      ? ` · ${tPlans("freeTrial", { days: plan.trial_days })}`
                      : ""}
                  </p>
                </Label>
              );
            })}
          </RadioGroup>
        )}
        {errors.planId && (
          <p className="text-xs text-destructive">{errors.planId.message}</p>
        )}
      </section>

      {submitError && (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2.5 text-xs text-destructive"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <div className="space-y-1">
            <p>{t(submitError.errorKey)}</p>
            {(() => {
              const actionLink = getConflictActionLink(submitError.conflictCode);
              if (!actionLink) return null;
              return (
                <Link
                  href={actionLink.href}
                  className="inline-block font-medium text-primary hover:underline"
                >
                  {t(actionLink.key)}
                </Link>
              );
            })()}
          </div>
        </div>
      )}

      <Button
        type="submit"
        className="w-full text-sm mt-2"
        disabled={
          isLoading ||
          plansLoading ||
          countriesLoading ||
          currenciesLoading ||
          plans.length === 0 ||
          emailCheck.status === "checking" ||
          emailCheck.status === "taken"
        }
      >
        {isLoading && <Loader2 className="me-2 h-4 w-4 animate-spin" />}
        {t("submitRequestButton")}
      </Button>
    </form>
  );
}

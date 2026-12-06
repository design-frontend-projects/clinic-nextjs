"use client";

import { Controller, useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { User, Mail, Phone, Stethoscope } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PhoneInput } from "@/components/ui/phone-input";
import { upgradeLegacyPhone } from "@/lib/phone";
import { profileSchema, type ProfileFormData } from "@/types/onboarding.types";
import { useTranslations } from "next-intl";

type ProfileSetupStepProps = {
  defaultValues?: Partial<ProfileFormData>;
  onSubmit: (data: ProfileFormData) => void;
  loading?: boolean;
};

export function ProfileSetupStep({
  defaultValues,
  onSubmit,
  loading,
}: ProfileSetupStepProps) {
  const t = useTranslations("onboarding.profileStep");
  const {
    register,
    control,
    handleSubmit,
    formState: { errors },
  } = useForm<ProfileFormData>({
    resolver: zodResolver(profileSchema),
    defaultValues: {
      full_name: defaultValues?.full_name ?? "",
      email: defaultValues?.email ?? "",
      phone: upgradeLegacyPhone(defaultValues?.phone),
      role: "admin",
      specialty: defaultValues?.specialty ?? "",
    },
  });

  return (
    <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
      {/* Full Name */}
      <div className="space-y-2">
        <Label htmlFor="full_name" className="flex items-center gap-2">
          <User className="h-4 w-4 text-muted-foreground" />
          {t("fullNameLabel")}
        </Label>
        <Input
          id="full_name"
          placeholder={t("fullNamePlaceholder")}
          {...register("full_name")}
        />
        {errors.full_name && (
          <p className="text-xs text-destructive">{errors.full_name.message}</p>
        )}
      </div>

      {/* Email */}
      <div className="space-y-2">
        <Label htmlFor="profile_email" className="flex items-center gap-2">
          <Mail className="h-4 w-4 text-muted-foreground" />
          {t("emailLabel")}
        </Label>
        <Input
          id="profile_email"
          type="email"
          placeholder="john@clinic.com"
          {...register("email")}
        />
        {errors.email && (
          <p className="text-xs text-destructive">{errors.email.message}</p>
        )}
      </div>

      {/* Phone */}
      <div className="space-y-2">
        <Label htmlFor="phone" className="flex items-center gap-2">
          <Phone className="h-4 w-4 text-muted-foreground" />
          {t("phoneLabel")}
        </Label>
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

      {/* Specialty */}
      <div className="space-y-2">
        <Label htmlFor="specialty" className="flex items-center gap-2">
          <Stethoscope className="h-4 w-4 text-muted-foreground" />
          {t("specialtyLabel")}
        </Label>
        <Input
          id="specialty"
          placeholder={t("specialtyPlaceholder")}
          {...register("specialty")}
        />
      </div>

      {/* Hidden role */}
      <input type="hidden" {...register("role")} />

      <Button type="submit" className="w-full" disabled={loading}>
        {t("continueButton")}
      </Button>
    </form>
  );
}

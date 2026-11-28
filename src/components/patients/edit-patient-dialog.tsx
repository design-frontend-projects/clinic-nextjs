"use client";

import { useEffect, useState, useTransition } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { updatePatientRecord } from "@/app/actions/patient";
import {
  patientBloodTypeEnum,
  patientContactMethodEnum,
  patientGenderEnum,
  updatePatientSchema,
  type PatientRow,
  type UpdatePatientInput,
} from "@/types/patient.types";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

export interface EditPatientDialogProps {
  patient: PatientRow | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onUpdated?: (updated: PatientRow) => void;
}

function toDateInputValue(value: Date | string | null | undefined): string {
  if (!value) return "";
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  return d.toISOString().slice(0, 10);
}

function toFormDefaults(patient: PatientRow | null): UpdatePatientInput {
  return {
    first_name: patient?.first_name ?? "",
    middle_name: patient?.middle_name ?? "",
    last_name: patient?.last_name ?? "",
    preferred_name: patient?.preferred_name ?? "",
    national_id: patient?.national_id ?? "",
    nationality: patient?.nationality ?? "",
    marital_status: patient?.marital_status ?? "",
    occupation: patient?.occupation ?? "",
    blood_type:
      patient?.blood_type &&
      patientBloodTypeEnum.safeParse(patient.blood_type).success
        ? (patient.blood_type as UpdatePatientInput["blood_type"])
        : undefined,
    gender:
      patient?.gender && patientGenderEnum.safeParse(patient.gender).success
        ? (patient.gender as UpdatePatientInput["gender"])
        : undefined,
    date_of_birth: toDateInputValue(patient?.date_of_birth),
    phone: patient?.phone ?? "",
    secondary_phone: patient?.secondary_phone ?? "",
    email: patient?.email ?? "",
    preferred_contact_method:
      patient?.preferred_contact_method &&
      patientContactMethodEnum.safeParse(patient.preferred_contact_method)
        .success
        ? (patient.preferred_contact_method as UpdatePatientInput["preferred_contact_method"])
        : "phone",
    preferred_language:
      patient?.preferred_language === "ar" ? "ar" : "en",
    country: patient?.country ?? "",
    state_governorate: patient?.state_governorate ?? "",
    city: patient?.city ?? "",
    district: patient?.district ?? "",
    street: patient?.street ?? "",
    building_number: patient?.building_number ?? "",
    apartment_unit: patient?.apartment_unit ?? "",
    postal_code: patient?.postal_code ?? "",
    address_notes: patient?.address_notes ?? "",
    emergency_contact_name: patient?.emergency_contact_name ?? "",
    emergency_contact_relationship:
      patient?.emergency_contact_relationship ?? "",
    emergency_contact_phone: patient?.emergency_contact_phone ?? "",
    emergency_contact_alt_phone: patient?.emergency_contact_alt_phone ?? "",
    emergency_contact_notes: patient?.emergency_contact_notes ?? "",
  };
}

export function EditPatientDialog({
  patient,
  open,
  onOpenChange,
  onUpdated,
}: EditPatientDialogProps) {
  const t = useTranslations("patients.editModal");
  const tGender = useTranslations("enums.gender");
  const [serverError, setServerError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const form = useForm<UpdatePatientInput>({
    resolver: zodResolver(updatePatientSchema),
    defaultValues: toFormDefaults(patient),
  });

  useEffect(() => {
    if (open && patient) {
      form.reset(toFormDefaults(patient));
      setServerError(null);
    }
  }, [open, patient, form]);

  if (!patient) return null;

  const onSubmit = (values: UpdatePatientInput) => {
    setServerError(null);
    startTransition(async () => {
      const result = await updatePatientRecord(patient.id, values);
      if ("error" in result) {
        setServerError(result.error);
        toast.error(result.error || t("failed"));
        return;
      }
      toast.success(t("success"));
      onUpdated?.(result.patient);
      onOpenChange(false);
    });
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !isPending && onOpenChange(next)}>
      <DialogContent className="flex max-h-[92dvh] w-[calc(100%-1.5rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl">
        <DialogHeader className="border-b border-hairline px-5 py-4 sm:px-6">
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription>{t("description")}</DialogDescription>
        </DialogHeader>

        <form
          onSubmit={form.handleSubmit(onSubmit)}
          className="flex min-h-0 flex-1 flex-col"
        >
          <div className="flex-1 space-y-5 overflow-y-auto px-5 py-4 sm:px-6">
            {serverError && (
              <div
                role="alert"
                className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
              >
                {serverError}
              </div>
            )}

            {/* Identity */}
            <div className="space-y-3 rounded-(--radius-card) border border-hairline bg-canvas-soft/60 p-4">
              <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                {t("personalInfoTitle")}
              </p>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="space-y-1.5">
                  <Label>{t("firstName")}</Label>
                  <Input {...form.register("first_name")} />
                </div>
                <div className="space-y-1.5">
                  <Label>{t("middleName")}</Label>
                  <Input {...form.register("middle_name")} />
                </div>
                <div className="space-y-1.5">
                  <Label>{t("lastName")}</Label>
                  <Input {...form.register("last_name")} />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="space-y-1.5">
                  <Label>{t("preferredName")}</Label>
                  <Input {...form.register("preferred_name")} />
                </div>
                <div className="space-y-1.5">
                  <Label>{t("gender")}</Label>
                  <Select
                    value={form.watch("gender") ?? ""}
                    onValueChange={(v) =>
                      form.setValue(
                        "gender",
                        v ? (v as UpdatePatientInput["gender"]) : undefined,
                      )
                    }
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="male">{tGender("male")}</SelectItem>
                      <SelectItem value="female">{tGender("female")}</SelectItem>
                      <SelectItem value="other">{tGender("other")}</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label>{t("dob")}</Label>
                  <Input type="date" {...form.register("date_of_birth")} />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
                <div className="space-y-1.5">
                  <Label>{t("nationalId")}</Label>
                  <Input dir="ltr" {...form.register("national_id")} />
                </div>
                <div className="space-y-1.5">
                  <Label>{t("bloodType")}</Label>
                  <Select
                    value={form.watch("blood_type") ?? ""}
                    onValueChange={(v) =>
                      form.setValue(
                        "blood_type",
                        v ? (v as UpdatePatientInput["blood_type"]) : undefined,
                      )
                    }
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {patientBloodTypeEnum.options.map((bt) => (
                        <SelectItem key={bt} value={bt}>
                          {bt}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label>{t("nationality")}</Label>
                  <Input {...form.register("nationality")} />
                </div>
                <div className="space-y-1.5">
                  <Label>{t("occupation")}</Label>
                  <Input {...form.register("occupation")} />
                </div>
              </div>
            </div>

            {/* Contact */}
            <div className="space-y-3 rounded-(--radius-card) border border-hairline bg-canvas-soft/60 p-4">
              <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                {t("contactInfoTitle")}
              </p>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="space-y-1.5">
                  <Label>{t("phone")}</Label>
                  <Input dir="ltr" {...form.register("phone")} />
                </div>
                <div className="space-y-1.5">
                  <Label>{t("secondaryPhone")}</Label>
                  <Input dir="ltr" {...form.register("secondary_phone")} />
                </div>
                <div className="space-y-1.5">
                  <Label>{t("email")}</Label>
                  <Input type="email" dir="ltr" {...form.register("email")} />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label>{t("preferredContact")}</Label>
                  <Select
                    value={form.watch("preferred_contact_method") ?? "phone"}
                    onValueChange={(v) =>
                      form.setValue(
                        "preferred_contact_method",
                        v as UpdatePatientInput["preferred_contact_method"],
                      )
                    }
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="phone">Phone</SelectItem>
                      <SelectItem value="whatsapp">WhatsApp</SelectItem>
                      <SelectItem value="email">Email</SelectItem>
                      <SelectItem value="sms">SMS</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label>{t("preferredLanguage")}</Label>
                  <Select
                    value={form.watch("preferred_language") ?? "en"}
                    onValueChange={(v) =>
                      form.setValue("preferred_language", v as "en" | "ar")
                    }
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="en">English</SelectItem>
                      <SelectItem value="ar">العربية</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
            </div>

            {/* Structured Address */}
            <div className="space-y-3 rounded-(--radius-card) border border-hairline bg-canvas-soft/60 p-4">
              <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                {t("addressTitle")}
              </p>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="space-y-1.5">
                  <Label>{t("country")}</Label>
                  <Input {...form.register("country")} />
                </div>
                <div className="space-y-1.5">
                  <Label>{t("stateGovernorate")}</Label>
                  <Input {...form.register("state_governorate")} />
                </div>
                <div className="space-y-1.5">
                  <Label>{t("city")}</Label>
                  <Input {...form.register("city")} />
                </div>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
                <div className="space-y-1.5">
                  <Label>{t("district")}</Label>
                  <Input {...form.register("district")} />
                </div>
                <div className="space-y-1.5">
                  <Label>{t("street")}</Label>
                  <Input {...form.register("street")} />
                </div>
                <div className="space-y-1.5">
                  <Label>{t("buildingNumber")}</Label>
                  <Input {...form.register("building_number")} />
                </div>
                <div className="space-y-1.5">
                  <Label>{t("postalCode")}</Label>
                  <Input {...form.register("postal_code")} />
                </div>
              </div>
            </div>

            {/* Emergency Contact */}
            <div className="space-y-3 rounded-(--radius-card) border border-hairline bg-canvas-soft/60 p-4">
              <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                {t("emergencyTitle")}
              </p>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="space-y-1.5">
                  <Label>{t("emergencyName")}</Label>
                  <Input {...form.register("emergency_contact_name")} />
                </div>
                <div className="space-y-1.5">
                  <Label>{t("emergencyRelationship")}</Label>
                  <Input {...form.register("emergency_contact_relationship")} />
                </div>
                <div className="space-y-1.5">
                  <Label>{t("emergencyPhone")}</Label>
                  <Input dir="ltr" {...form.register("emergency_contact_phone")} />
                </div>
              </div>
            </div>
          </div>

          <DialogFooter className="border-t border-hairline bg-surface px-5 py-3.5 sm:px-6">
            <Button
              type="button"
              variant="outline"
              disabled={isPending}
              onClick={() => onOpenChange(false)}
            >
              {t("cancel")}
            </Button>
            <Button type="submit" disabled={isPending}>
              {isPending ? t("saving") : t("save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

"use client";

import { useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import {
  AlertTriangle,
  HeartPulse,
  Plus,
  Shield,
  Trash2,
} from "lucide-react";
import {
  addPatientAllergy,
  addPatientCondition,
  addPatientGuardian,
  removePatientAllergy,
  removePatientCondition,
  removePatientGuardian,
} from "@/app/actions/patient";
import type {
  PatientAllergyRow,
  PatientConditionRow,
  PatientGuardianRow,
} from "@/types/patient.types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PhoneInput } from "@/components/ui/phone-input";
import {
  isValidInternationalPhone,
  normalizeInternationalPhone,
} from "@/lib/phone";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

export function PatientAllergiesAndConditionsPanel({
  patientId,
  allergies,
  conditions,
  canManageAllergies,
  canManageConditions,
  onChanged,
}: {
  patientId: string;
  allergies: PatientAllergyRow[];
  conditions: PatientConditionRow[];
  canManageAllergies: boolean;
  canManageConditions: boolean;
  onChanged: () => void;
}) {
  const t = useTranslations("patients.clinicalLists");
  const [isPending, startTransition] = useTransition();

  // Allergy add form state
  const [showAllergyForm, setShowAllergyForm] = useState(false);
  const [allergen, setAllergen] = useState("");
  const [allergyType, setAllergyType] = useState<"drug" | "food" | "environmental" | "biologic" | "other">("drug");
  const [severity, setSeverity] = useState<"mild" | "moderate" | "severe" | "life_threatening">("moderate");
  const [reaction, setReaction] = useState("");

  // Condition add form state
  const [showConditionForm, setShowConditionForm] = useState(false);
  const [condName, setCondName] = useState("");
  const [condCode, setCondCode] = useState("");
  const [condCategory, setCondCategory] = useState<"chronic" | "past_medical" | "surgical" | "family_history" | "social_history" | "other">("chronic");

  const handleAddAllergy = () => {
    if (!allergen.trim()) return;
    startTransition(async () => {
      const res = await addPatientAllergy(patientId, {
        allergen: allergen.trim(),
        allergy_type: allergyType,
        severity,
        reaction: reaction.trim(),
        clinical_status: "active",
      });
      if ("error" in res) {
        toast.error(res.error || t("actionFailed"));
        return;
      }
      toast.success(t("allergyAdded"));
      setAllergen("");
      setReaction("");
      setShowAllergyForm(false);
      onChanged();
    });
  };

  const handleRemoveAllergy = (id: string) => {
    startTransition(async () => {
      const res = await removePatientAllergy(id);
      if ("error" in res) {
        toast.error(res.error || t("actionFailed"));
        return;
      }
      toast.success(t("allergyRemoved"));
      onChanged();
    });
  };

  const handleAddCondition = () => {
    if (!condName.trim()) return;
    startTransition(async () => {
      const res = await addPatientCondition(patientId, {
        name: condName.trim(),
        code: condCode.trim(),
        code_system: "ICD-10",
        category: condCategory,
        clinical_status: "active",
        verification_status: "confirmed",
      });
      if ("error" in res) {
        toast.error(res.error || t("actionFailed"));
        return;
      }
      toast.success(t("conditionAdded"));
      setCondName("");
      setCondCode("");
      setShowConditionForm(false);
      onChanged();
    });
  };

  const handleRemoveCondition = (id: string) => {
    startTransition(async () => {
      const res = await removePatientCondition(id);
      if ("error" in res) {
        toast.error(res.error || t("actionFailed"));
        return;
      }
      toast.success(t("conditionRemoved"));
      onChanged();
    });
  };

  return (
    <div className="space-y-4">
      {/* Allergies */}
      <div className="space-y-3 rounded-(--radius-card) border border-hairline bg-canvas-soft/60 p-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            <AlertTriangle className="h-3.5 w-3.5 text-amber-500" />
            <span>{t("allergiesTitle")}</span>
          </div>
          {canManageAllergies && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setShowAllergyForm((v) => !v)}
            >
              <Plus className="me-1 h-3.5 w-3.5" />
              {t("addAllergy")}
            </Button>
          )}
        </div>

        {showAllergyForm && (
          <div className="space-y-3 rounded-lg border border-hairline bg-surface p-3">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="space-y-1">
                <Label>{t("allergen")}</Label>
                <Input
                  value={allergen}
                  onChange={(e) => setAllergen(e.target.value)}
                  placeholder={t("allergenPlaceholder")}
                />
              </div>
              <div className="space-y-1">
                <Label>{t("allergyType")}</Label>
                <Select
                  value={allergyType}
                  onValueChange={(v) => setAllergyType(v as typeof allergyType)}
                >
                  <SelectTrigger className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="drug">Drug</SelectItem>
                    <SelectItem value="food">Food</SelectItem>
                    <SelectItem value="environmental">Environmental</SelectItem>
                    <SelectItem value="biologic">Biologic</SelectItem>
                    <SelectItem value="other">Other</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label>{t("severity")}</Label>
                <Select
                  value={severity}
                  onValueChange={(v) => setSeverity(v as typeof severity)}
                >
                  <SelectTrigger className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="mild">Mild</SelectItem>
                    <SelectItem value="moderate">Moderate</SelectItem>
                    <SelectItem value="severe">Severe</SelectItem>
                    <SelectItem value="life_threatening">Life Threatening</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="space-y-1">
              <Label>{t("reaction")}</Label>
              <Input
                value={reaction}
                onChange={(e) => setReaction(e.target.value)}
                placeholder={t("reactionPlaceholder")}
              />
            </div>
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setShowAllergyForm(false)}
              >
                {t("cancel")}
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={isPending || !allergen.trim()}
                onClick={handleAddAllergy}
              >
                {t("save")}
              </Button>
            </div>
          </div>
        )}

        {allergies.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("noAllergies")}</p>
        ) : (
          <div className="space-y-2">
            {allergies.map((item) => (
              <div
                key={item.id}
                className="flex items-center justify-between gap-2 rounded-md border border-hairline bg-surface px-3 py-2"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-sm">{item.allergen}</span>
                    <Badge variant="outline" className="capitalize text-[11px]">
                      {item.allergy_type}
                    </Badge>
                    <Badge
                      variant={
                        item.severity === "severe" ||
                        item.severity === "life_threatening"
                          ? "destructive"
                          : "secondary"
                      }
                      className="capitalize text-[11px]"
                    >
                      {item.severity.replace("_", " ")}
                    </Badge>
                  </div>
                  {item.reaction && (
                    <p className="text-xs text-muted-foreground mt-0.5">
                      {item.reaction}
                    </p>
                  )}
                </div>
                {canManageAllergies && (
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    aria-label={t("remove")}
                    disabled={isPending}
                    onClick={() => handleRemoveAllergy(item.id)}
                  >
                    <Trash2 className="h-4 w-4 text-destructive" />
                  </Button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Conditions */}
      <div className="space-y-3 rounded-(--radius-card) border border-hairline bg-canvas-soft/60 p-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            <HeartPulse className="h-3.5 w-3.5 text-primary" />
            <span>{t("conditionsTitle")}</span>
          </div>
          {canManageConditions && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setShowConditionForm((v) => !v)}
            >
              <Plus className="me-1 h-3.5 w-3.5" />
              {t("addCondition")}
            </Button>
          )}
        </div>

        {showConditionForm && (
          <div className="space-y-3 rounded-lg border border-hairline bg-surface p-3">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="space-y-1">
                <Label>{t("conditionName")}</Label>
                <Input
                  value={condName}
                  onChange={(e) => setCondName(e.target.value)}
                  placeholder={t("conditionPlaceholder")}
                />
              </div>
              <div className="space-y-1">
                <Label>{t("conditionCode")}</Label>
                <Input
                  dir="ltr"
                  value={condCode}
                  onChange={(e) => setCondCode(e.target.value)}
                  placeholder="E11.9"
                />
              </div>
              <div className="space-y-1">
                <Label>{t("conditionCategory")}</Label>
                <Select
                  value={condCategory}
                  onValueChange={(v) =>
                    setCondCategory(v as typeof condCategory)
                  }
                >
                  <SelectTrigger className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="chronic">Chronic</SelectItem>
                    <SelectItem value="past_medical">Past Medical</SelectItem>
                    <SelectItem value="surgical">Surgical</SelectItem>
                    <SelectItem value="family_history">Family History</SelectItem>
                    <SelectItem value="social_history">Social History</SelectItem>
                    <SelectItem value="other">Other</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setShowConditionForm(false)}
              >
                {t("cancel")}
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={isPending || !condName.trim()}
                onClick={handleAddCondition}
              >
                {t("save")}
              </Button>
            </div>
          </div>
        )}

        {conditions.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("noConditions")}</p>
        ) : (
          <div className="space-y-2">
            {conditions.map((item) => (
              <div
                key={item.id}
                className="flex items-center justify-between gap-2 rounded-md border border-hairline bg-surface px-3 py-2"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-sm">{item.name}</span>
                    {item.code && (
                      <Badge variant="outline" className="font-mono text-[11px]">
                        {item.code}
                      </Badge>
                    )}
                    <Badge variant="secondary" className="capitalize text-[11px]">
                      {item.category.replace("_", " ")}
                    </Badge>
                  </div>
                </div>
                {canManageConditions && (
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    aria-label={t("remove")}
                    disabled={isPending}
                    onClick={() => handleRemoveCondition(item.id)}
                  >
                    <Trash2 className="h-4 w-4 text-destructive" />
                  </Button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export function PatientGuardiansPanel({
  patientId,
  guardians,
  canManageGuardians,
  onChanged,
}: {
  patientId: string;
  guardians: PatientGuardianRow[];
  canManageGuardians: boolean;
  onChanged: () => void;
}) {
  const t = useTranslations("patients.clinicalLists");
  const [isPending, startTransition] = useTransition();
  const [showForm, setShowForm] = useState(false);
  const [fullName, setFullName] = useState("");
  const [relationship, setRelationship] = useState("");
  const [phone, setPhone] = useState("");
  const [phoneError, setPhoneError] = useState<string | null>(null);

  const handleAdd = () => {
    if (!fullName.trim() || !relationship.trim() || !phone.trim()) return;
    const normalizedPhone = normalizeInternationalPhone(phone);
    if (!isValidInternationalPhone(phone) || !normalizedPhone) {
      setPhoneError(t("phoneInvalid"));
      return;
    }
    setPhoneError(null);
    startTransition(async () => {
      const res = await addPatientGuardian(patientId, {
        full_name: fullName.trim(),
        relationship: relationship.trim(),
        phone: normalizedPhone,
        is_primary: guardians.length === 0,
        is_emergency_contact: true,
        is_legal_guardian: true,
      });
      if ("error" in res) {
        toast.error(res.error || t("actionFailed"));
        return;
      }
      toast.success(t("guardianAdded"));
      setFullName("");
      setRelationship("");
      setPhone("");
      setPhoneError(null);
      setShowForm(false);
      onChanged();
    });
  };

  const handleRemove = (id: string) => {
    startTransition(async () => {
      const res = await removePatientGuardian(id);
      if ("error" in res) {
        toast.error(res.error || t("actionFailed"));
        return;
      }
      toast.success(t("guardianRemoved"));
      onChanged();
    });
  };

  return (
    <div className="space-y-3 rounded-(--radius-card) border border-hairline bg-canvas-soft/60 p-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          <Shield className="h-3.5 w-3.5 text-primary" />
          <span>{t("guardiansTitle")}</span>
        </div>
        {canManageGuardians && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => setShowForm((v) => !v)}
          >
            <Plus className="me-1 h-3.5 w-3.5" />
            {t("addGuardian")}
          </Button>
        )}
      </div>

      {showForm && (
        <div className="space-y-3 rounded-lg border border-hairline bg-surface p-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="space-y-1">
              <Label>{t("guardianName")}</Label>
              <Input
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label>{t("relationship")}</Label>
              <Input
                value={relationship}
                onChange={(e) => setRelationship(e.target.value)}
                placeholder={t("relationshipPlaceholder")}
              />
            </div>
            <div className="space-y-1">
              <Label>{t("phone")}</Label>
              <PhoneInput
                value={phone}
                onChange={(val) => {
                  setPhone(val);
                  if (phoneError) setPhoneError(null);
                }}
                aria-invalid={Boolean(phoneError)}
              />
              {phoneError && (
                <p className="text-xs text-destructive">{phoneError}</p>
              )}
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setShowForm(false)}
            >
              {t("cancel")}
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={
                isPending ||
                !fullName.trim() ||
                !relationship.trim() ||
                !phone.trim()
              }
              onClick={handleAdd}
            >
              {t("save")}
            </Button>
          </div>
        </div>
      )}

      {guardians.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("noGuardians")}</p>
      ) : (
        <div className="space-y-2">
          {guardians.map((g) => (
            <div
              key={g.id}
              className="flex items-center justify-between gap-2 rounded-md border border-hairline bg-surface px-3 py-2"
            >
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium text-sm">{g.full_name}</span>
                  <Badge variant="outline" className="text-[11px]">
                    {g.relationship}
                  </Badge>
                  {g.is_primary && (
                    <Badge variant="secondary" className="text-[11px]">
                      {t("primaryBadge")}
                    </Badge>
                  )}
                  {g.is_legal_guardian && (
                    <Badge variant="secondary" className="text-[11px]">
                      {t("legalBadge")}
                    </Badge>
                  )}
                </div>
                <p dir="ltr" className="text-xs text-muted-foreground mt-0.5 tabular-nums">
                  {g.phone}
                </p>
              </div>
              {canManageGuardians && (
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  aria-label={t("remove")}
                  disabled={isPending}
                  onClick={() => handleRemove(g.id)}
                >
                  <Trash2 className="h-4 w-4 text-destructive" />
                </Button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

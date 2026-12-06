"use client";

import { useMemo, useState, useTransition } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Plus, ShieldCheck, Trash2 } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";

import {
  getBillingCatalogItems,
  getInsuranceDeductionPreview,
  updateInvoiceItems,
} from "@/app/actions/billing";
import { useTenantCurrency } from "@/hooks/use-tenant-currency";
import {
  BILLING_ITEM_CATEGORIES,
  type BillingCatalogItemRow,
  type BillingItemCategory,
} from "@/types/billing.types";
import {
  emptyLineItem,
  type EditableLineItem,
} from "@/components/billing/create-invoice-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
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
import { Separator } from "@/components/ui/separator";
import { Textarea } from "@/components/ui/textarea";

export type EditableInvoiceTarget = {
  id: string;
  invoice_number?: string | null;
  status: string;
  patient_id?: string | null;
  patient_name: string;
  has_insurance_claim: boolean;
  items: {
    id: string;
    catalog_item_id: string | null;
    category: BillingItemCategory;
    description: string | null;
    quantity: number | null;
    unit_price: number | null;
  }[];
};

interface EditInvoiceDialogProps {
  invoice: EditableInvoiceTarget | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSuccess?: () => void;
}

function toEditableItems(invoice: EditableInvoiceTarget): EditableLineItem[] {
  if (invoice.items.length === 0) return [emptyLineItem];
  return invoice.items.map((it) => ({
    catalog_item_id: it.catalog_item_id ?? null,
    category: it.category ?? "other",
    description: it.description ?? "",
    quantity: String(it.quantity ?? 1),
    unit_price: String(Number(it.unit_price ?? 0)),
  }));
}

function EditInvoiceDialogBody({
  invoice,
  onOpenChange,
  onSuccess,
}: {
  invoice: EditableInvoiceTarget;
  onOpenChange: (open: boolean) => void;
  onSuccess?: () => void;
}) {
  const t = useTranslations("admin.billing");
  const locale = useLocale();
  const { formatMoney } = useTenantCurrency();
  const queryClient = useQueryClient();
  const [isPending, startTransition] = useTransition();

  const [items, setItems] = useState<EditableLineItem[]>(() =>
    toEditableItems(invoice),
  );
  const [applyInsurance, setApplyInsurance] = useState(
    invoice.has_insurance_claim,
  );
  const [editReason, setEditReason] = useState("");

  const { data: catalogItems = [] } = useQuery({
    queryKey: ["billing-catalog-items", "active"],
    queryFn: () => getBillingCatalogItems({ activeOnly: true }),
  });

  const gross = useMemo(
    () =>
      Math.round(
        items.reduce((sum, item) => {
          const qty = Number(item.quantity) || 0;
          const price = Number(item.unit_price) || 0;
          return sum + qty * price;
        }, 0) * 100,
      ) / 100,
    [items],
  );

  const previewItems = useMemo(
    () =>
      items.map((item) => ({
        category: item.category,
        quantity: Number(item.quantity) || 0,
        unit_price: Number(item.unit_price) || 0,
      })),
    [items],
  );

  const { data: preview } = useQuery({
    queryKey: ["deduction-preview-edit", invoice.patient_id, previewItems],
    queryFn: () =>
      getInsuranceDeductionPreview(invoice.patient_id!, previewItems),
    enabled: !!invoice.patient_id && gross > 0,
  });

  const deduction = applyInsurance && preview ? preview.deduction : 0;
  const net = Math.round(Math.max(0, gross - deduction) * 100) / 100;

  const updateItem = (index: number, patch: Partial<EditableLineItem>) => {
    setItems((prev) =>
      prev.map((item, i) => (i === index ? { ...item, ...patch } : item)),
    );
  };

  const handleSelectCatalogItem = (
    index: number,
    catalogId: string,
    catalog: BillingCatalogItemRow[],
  ) => {
    if (catalogId === "__custom__") {
      updateItem(index, { catalog_item_id: null });
      return;
    }
    const found = catalog.find((c) => c.id === catalogId);
    if (!found) return;
    const label = locale === "ar" ? found.name_ar : found.name_en;
    updateItem(index, {
      catalog_item_id: found.id,
      category: found.category,
      description: label,
      unit_price: String(found.price),
    });
  };

  const isPaidEdit = invoice.status === "paid";

  const onSubmit = () => {
    if (isPaidEdit && editReason.trim().length < 3) {
      toast.error(t("dialog.editReasonRequired"));
      return;
    }
    startTransition(async () => {
      const result = await updateInvoiceItems({
        invoice_id: invoice.id,
        apply_insurance: applyInsurance,
        edit_reason: isPaidEdit ? editReason.trim() : undefined,
        items: items.map((item) => ({
          catalog_item_id: item.catalog_item_id,
          category: item.category,
          description: item.description,
          quantity: Number(item.quantity) || 0,
          unit_price: Number(item.unit_price) || 0,
        })),
      });

      if ("error" in result) {
        toast.error(result.error);
        return;
      }

      toast.success(t("dialog.invoiceUpdated"));
      queryClient.invalidateQueries({ queryKey: ["invoices"] });
      queryClient.invalidateQueries({
        queryKey: ["invoice-details", invoice.id],
      });
      queryClient.invalidateQueries({
        queryKey: ["invoice-history", invoice.id],
      });
      onSuccess?.();
      onOpenChange(false);
    });
  };

  return (
    <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
      <DialogHeader>
        <DialogTitle>
          {t("dialog.editInvoiceTitle")} —{" "}
          {invoice.invoice_number || invoice.id.slice(0, 8).toUpperCase()}
        </DialogTitle>
        <DialogDescription>
          {t("dialog.editDescription")} ({invoice.patient_name})
        </DialogDescription>
      </DialogHeader>

      <div className="space-y-4">
        <div className="space-y-3">
          <Label>{t("dialog.itemsLabel")} *</Label>
          <div className="space-y-3">
            {items.map((item, index) => {
              const lineSubtotal =
                (Number(item.quantity) || 0) * (Number(item.unit_price) || 0);
              return (
                <div
                  key={index}
                  className="rounded-lg border bg-muted/20 p-3 space-y-2.5"
                >
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                    <div className="sm:col-span-2 space-y-1">
                      <Label className="text-xs text-muted-foreground">
                        {t("dialog.selectFromCatalog")}
                      </Label>
                      <Select
                        value={item.catalog_item_id ?? "__custom__"}
                        onValueChange={(val) =>
                          handleSelectCatalogItem(index, val, catalogItems)
                        }
                      >
                        <SelectTrigger>
                          <SelectValue
                            placeholder={t("dialog.chooseCatalogItem")}
                          />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="__custom__">
                            {t("dialog.customItem")}
                          </SelectItem>
                          {catalogItems.map((catItem) => {
                            const displayName =
                              locale === "ar"
                                ? `${catItem.name_ar} (${catItem.name_en})`
                                : `${catItem.name_en} (${catItem.name_ar})`;
                            return (
                              <SelectItem key={catItem.id} value={catItem.id}>
                                {displayName} —{" "}
                                {formatMoney(Number(catItem.price))} [
                                {t(`categories.${catItem.category}`)}]
                              </SelectItem>
                            );
                          })}
                        </SelectContent>
                      </Select>
                    </div>

                    <div className="space-y-1">
                      <Label className="text-xs text-muted-foreground">
                        {t("catalog.categoryLabel")}
                      </Label>
                      <Select
                        value={item.category}
                        onValueChange={(v) =>
                          updateItem(index, {
                            category: v as BillingItemCategory,
                          })
                        }
                      >
                        <SelectTrigger>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {BILLING_ITEM_CATEGORIES.map((cat) => (
                            <SelectItem key={cat} value={cat}>
                              {t(`categories.${cat}`)}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <Input
                      value={item.description}
                      onChange={(e) =>
                        updateItem(index, { description: e.target.value })
                      }
                      placeholder={t("dialog.itemDescriptionPlaceholder")}
                      className="flex-1 min-w-[180px]"
                    />
                    <div className="flex items-center gap-1.5">
                      <Input
                        type="number"
                        min="1"
                        value={item.quantity}
                        onChange={(e) =>
                          updateItem(index, { quantity: e.target.value })
                        }
                        className="w-20"
                        aria-label={t("dialog.ariaQuantity")}
                      />
                      <span className="text-xs text-muted-foreground">×</span>
                      <Input
                        type="number"
                        min="0"
                        step="0.01"
                        value={item.unit_price}
                        onChange={(e) =>
                          updateItem(index, { unit_price: e.target.value })
                        }
                        placeholder="0.00"
                        className="w-28"
                        aria-label={t("dialog.ariaUnitPrice")}
                      />
                      <Badge
                        variant="outline"
                        className="min-w-[72px] justify-center font-mono text-xs"
                      >
                        {formatMoney(lineSubtotal)}
                      </Badge>
                      <Button
                        variant="ghost"
                        size="icon"
                        disabled={items.length === 1}
                        onClick={() =>
                          setItems((prev) => prev.filter((_, i) => i !== index))
                        }
                        aria-label={t("dialog.ariaRemoveItem")}
                      >
                        <Trash2 className="h-4 w-4 text-destructive" />
                      </Button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          <Button
            variant="outline"
            size="sm"
            onClick={() => setItems((prev) => [...prev, emptyLineItem])}
          >
            <Plus className="mr-2 h-3.5 w-3.5" />
            {t("dialog.addItem")}
          </Button>
        </div>

        <Separator />

        {preview && (
          <div className="flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3 dark:border-emerald-900 dark:bg-emerald-950/30">
            <ShieldCheck className="mt-0.5 h-4 w-4 text-emerald-600" />
            <div className="flex-1 space-y-1 text-sm">
              <div className="flex items-center justify-between">
                <p className="font-medium">{preview.provider_name}</p>
                <label className="flex items-center gap-2 text-xs font-normal">
                  <Checkbox
                    checked={applyInsurance}
                    onCheckedChange={(v) => setApplyInsurance(v === true)}
                  />
                  {t("dialog.applyInsurance")}
                </label>
              </div>
              {preview.breakdown && preview.breakdown.length > 0 && (
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {preview.breakdown.map((b) => (
                    <Badge
                      key={b.bucket}
                      variant="secondary"
                      className="text-[11px] font-normal"
                    >
                      {b.bucket}: −{formatMoney(b.deduction)}
                    </Badge>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        <div className="space-y-1 text-sm">
          <div className="flex justify-between">
            <span className="text-muted-foreground">{t("dialog.total")}</span>
            <span className="font-medium">{formatMoney(gross)}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-muted-foreground">
              {t("dialog.insuranceDeduction")}
            </span>
            <span className="font-medium text-emerald-600">
              −{formatMoney(deduction)}
            </span>
          </div>
          <div className="flex justify-between text-base font-semibold">
            <span>{t("table.patientPays")}</span>
            <span>{formatMoney(net)}</span>
          </div>
        </div>

        {isPaidEdit && (
          <div className="space-y-3 rounded-lg border border-amber-300 bg-amber-50/70 p-3.5 dark:border-amber-800 dark:bg-amber-950/30">
            <div className="flex items-start gap-2 text-xs text-amber-800 dark:text-amber-200">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{t("dialog.paidEditWarning")}</span>
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs font-semibold">
                {t("dialog.editReasonLabel")} *
              </Label>
              <Textarea
                value={editReason}
                onChange={(e) => setEditReason(e.target.value)}
                placeholder={t("dialog.editReasonPlaceholder")}
                className="min-h-[70px] bg-background"
              />
            </div>
          </div>
        )}
      </div>

      <DialogFooter>
        <Button variant="outline" onClick={() => onOpenChange(false)}>
          {t("common.cancel")}
        </Button>
        <Button
          onClick={onSubmit}
          disabled={
            isPending ||
            gross <= 0 ||
            items.some((item) => !item.description.trim()) ||
            (isPaidEdit && editReason.trim().length < 3)
          }
        >
          {isPending ? t("common.saving") : t("common.saveChanges")}
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}

export function EditInvoiceDialog({
  invoice,
  open,
  onOpenChange,
  onSuccess,
}: EditInvoiceDialogProps) {
  if (!invoice) return null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open && (
        <EditInvoiceDialogBody
          key={invoice.id}
          invoice={invoice}
          onOpenChange={onOpenChange}
          onSuccess={onSuccess}
        />
      )}
    </Dialog>
  );
}

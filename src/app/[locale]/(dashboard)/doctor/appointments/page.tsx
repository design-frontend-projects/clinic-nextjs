"use client";

import { motion } from "framer-motion";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getBookingContext } from "@/app/actions/booking";
import {
  getDoctorAppointments,
  type DoctorAppointmentCatalogItem,
} from "@/app/actions/doctor";
import { fetchTenantInfoAction } from "@/app/actions/tenant";
import {
  APPOINTMENT_KEYS,
  useAppointmentsRealtime,
} from "@/lib/appointments/use-appointments-realtime";
import { Badge } from "@/components/ui/badge";
import { DataTable } from "@/components/ui/data-table";
import { LiveBadge } from "@/components/ui/live-badge";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusBadge } from "@/components/ui/status-badge";
import { ColumnDef } from "@tanstack/react-table";
import { format } from "date-fns";
import { Button } from "@/components/ui/button";
import {
  ChevronRight,
  Users,
  FlaskConical,
  TestTube,
  Pencil,
  Eye,
  RefreshCw,
} from "lucide-react";
import { Link } from "@/i18n/routing";
import { Suspense, useMemo, useState } from "react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { AddLabRequestDialog } from "@/components/doctor/add-lab-request-dialog";
import { BookingDetailSheet } from "@/components/bookings/booking-detail-sheet";
import { AppointmentFiltersBar } from "@/components/appointments/appointment-filters-bar";
import { useAppointmentFilterParams } from "@/hooks/use-appointment-filter-params";
import { useLocale, useTranslations } from "next-intl";

type Patient = {
  id: string;
  first_name: string | null;
  last_name: string | null;
  date_of_birth: Date | null;
  gender: string | null;
};

type Appointment = {
  id: string;
  appointment_date: Date;
  status: string;
  notes: string | null;
  patients: Patient | null;
  lab_orders?: { id: string; status: string }[];
  catalogItem?: DoctorAppointmentCatalogItem | null;
};

function DoctorAppointmentsSkeleton() {
  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <Skeleton className="h-8 w-56" />
        <Skeleton className="h-4 w-72" />
      </div>
      <Skeleton className="h-28 w-full rounded-[var(--radius-card)]" />
      <Skeleton className="h-72 w-full rounded-[var(--radius-card)]" />
    </div>
  );
}

function DoctorAppointmentsContent() {
  const t = useTranslations("pages.doctor.appointments");
  const tGender = useTranslations("enums.gender");
  const tCat = useTranslations("admin.billing.categories");
  const locale = useLocale();
  const queryClient = useQueryClient();

  const {
    searchInput,
    setSearchInput,
    debouncedSearch,
    statusFilter,
    setStatusFilter,
    dateFilter,
    setDateFilter,
    hasActiveFilters,
    resetFilters,
  } = useAppointmentFilterParams({
    defaultDateMode: "today",
    allowDoctorFilter: false,
  });

  const [labRequestFor, setLabRequestFor] = useState<{
    appointmentId: string;
    patientName: string;
  } | null>(null);
  const [sheetState, setSheetState] = useState<{
    id: string | null;
    tab: "view" | "edit";
    open: boolean;
  }>({ id: null, tab: "view", open: false });

  const { data: tenant } = useQuery({
    queryKey: ["tenant-info"],
    queryFn: () => fetchTenantInfoAction(),
  });

  const { data: bookingContext } = useQuery({
    queryKey: ["booking-context"],
    queryFn: () => getBookingContext(),
  });

  useAppointmentsRealtime(tenant?.clinicId, {
    doctorId: tenant?.profileId,
    onInsert: () => toast.info(t("toastNewAppointment")),
    onCheckIn: () => toast.success(t("toastPatientCheckedIn")),
  });

  const {
    data: appointments = [],
    refetch,
    isFetching,
  } = useQuery({
    queryKey: [
      "doctor-appointments",
      dateFilter,
      statusFilter,
      debouncedSearch,
    ],
    queryFn: () =>
      getDoctorAppointments({
        mode: dateFilter.mode,
        date: dateFilter.date,
        from: dateFilter.from,
        to: dateFilter.to,
        status: statusFilter,
        search: debouncedSearch || undefined,
      }),
    refetchInterval: 30_000,
  });

  const columns = useMemo<ColumnDef<Appointment>[]>(
    () => [
      {
        accessorKey: "appointment_date",
        header: t("colTime"),
        cell: ({ row }) => (
          <div>
            <p className="text-sm font-bold">
              {format(new Date(row.original.appointment_date), "h:mm a")}
            </p>
            <p className="text-xs text-muted-foreground">
              {format(new Date(row.original.appointment_date), "MMM d, yyyy")}
            </p>
          </div>
        ),
      },
      {
        accessorKey: "patients",
        header: t("colPatient"),
        cell: ({ row }) => (
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-full bg-primary/10">
              <Users className="h-4 w-4 text-primary" />
            </div>
            <div>
              <p className="font-medium">
                {row.original.patients?.first_name}{" "}
                {row.original.patients?.last_name}
              </p>
              <div className="flex items-center gap-1 text-xs text-muted-foreground">
                <span className="capitalize">
                  {row.original.patients?.gender
                    ? tGender(row.original.patients.gender.toLowerCase())
                    : tGender("unknown")}
                </span>
                {row.original.patients?.date_of_birth && (
                  <>
                    <span>•</span>
                    <span>
                      {t("colDob") || "DOB:"}{" "}
                      {format(
                        new Date(row.original.patients.date_of_birth),
                        "yyyy-MM-dd",
                      )}
                    </span>
                  </>
                )}
              </div>
            </div>
          </div>
        ),
      },
      {
        id: "service",
        header: t("colService"),
        cell: ({ row }) => {
          const svc = row.original.catalogItem;
          if (!svc) {
            return <span className="text-sm text-muted-foreground">—</span>;
          }
          return (
            <div className="flex max-w-[200px] flex-wrap items-center gap-1.5">
              <span className="truncate text-sm font-medium text-foreground">
                {locale === "ar" ? svc.nameAr : svc.nameEn}
              </span>
              <Badge variant="secondary" className="h-5 px-1.5 text-[10px]">
                {tCat(svc.category)}
              </Badge>
            </div>
          );
        },
      },
      {
        accessorKey: "status",
        header: t("colStatus"),
        cell: ({ row }) => <StatusBadge status={row.original.status} />,
      },
      {
        accessorKey: "notes",
        header: t("colNotes"),
        cell: ({ row }) => (
          <p className="text-sm text-muted-foreground truncate max-w-[200px]">
            {row.original.notes || "—"}
          </p>
        ),
      },
      {
        id: "actions",
        cell: ({ row }) => {
          const isCompleted = row.original.status === "completed";
          const isCheckedIn = row.original.status === "checked_in";
          const isTerminal =
            isCompleted ||
            row.original.status === "cancelled" ||
            row.original.status === "no_show";
          const canEditRow = !isTerminal;
          const gateTooltip = isCompleted
            ? t("tipCompleted")
            : t("tipCheckInRequired");
          const patientName = `${row.original.patients?.first_name ?? ""} ${
            row.original.patients?.last_name ?? ""
          }`.trim();
          const activeLabs = (row.original.lab_orders ?? []).filter(
            (l) => l.status !== "cancelled",
          );
          const unconfirmedCount = activeLabs.filter(
            (l) => l.status !== "confirmed",
          ).length;

          return (
            <div className="flex items-center justify-end gap-1">
              {canEditRow ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={!bookingContext}
                  className="rounded-lg transition-all"
                  title={t("tipEdit")}
                  onClick={() =>
                    setSheetState({
                      id: row.original.id,
                      tab: "edit",
                      open: true,
                    })
                  }
                >
                  <Pencil className="h-4 w-4 md:me-1.5" />
                  <span className="hidden md:inline font-semibold">
                    {t("actionEdit")}
                  </span>
                </Button>
              ) : (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={!bookingContext}
                  className="rounded-lg transition-all"
                  title={t("tipView")}
                  onClick={() =>
                    setSheetState({
                      id: row.original.id,
                      tab: "view",
                      open: true,
                    })
                  }
                >
                  <Eye className="h-4 w-4 md:me-1.5" />
                  <span className="hidden md:inline font-semibold">
                    {t("actionView")}
                  </span>
                </Button>
              )}

              <Link href={`/doctor/lab-orders?appointmentId=${row.original.id}`}>
                <Button
                  variant="ghost"
                  size="sm"
                  className="rounded-lg hover:bg-accent-blue-soft hover:text-accent-blue transition-all"
                  title={t("tipViewLabs")}
                >
                  <TestTube className="h-4 w-4 md:mr-2" />
                  <span className="hidden md:inline font-semibold">
                    {t("actionViewLabs")}
                  </span>
                  {activeLabs.length > 0 && (
                    <span
                      className={
                        unconfirmedCount > 0
                          ? "ml-1.5 inline-flex items-center justify-center rounded-full bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-bold text-amber-600 dark:text-amber-400"
                          : "ml-1.5 inline-flex items-center justify-center rounded-full bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-bold text-emerald-600 dark:text-emerald-400"
                      }
                    >
                      {unconfirmedCount > 0
                        ? unconfirmedCount
                        : activeLabs.length}
                    </span>
                  )}
                </Button>
              </Link>

              <Button
                variant="ghost"
                size="sm"
                className="rounded-lg hover:bg-accent-yellow-soft hover:text-accent-yellow transition-all"
                disabled={!isCheckedIn}
                title={isCheckedIn ? t("tipAddLabRequest") : gateTooltip}
                onClick={() =>
                  setLabRequestFor({
                    appointmentId: row.original.id,
                    patientName,
                  })
                }
              >
                <FlaskConical className="h-4 w-4 md:mr-2" />
                <span className="hidden md:inline font-semibold">
                  {t("actionLabRequest")}
                </span>
              </Button>

              {isCheckedIn ? (
                <Link
                  href={`/doctor/patients/${row.original.patients?.id}?appointmentId=${row.original.id}`}
                >
                  <Button
                    variant="ghost"
                    size="sm"
                    className="hidden md:flex rounded-lg hover:bg-accent-green-soft hover:text-accent-green font-semibold transition-all"
                  >
                    {t("actionConsultation")}{" "}
                    <ChevronRight className="ml-2 h-4 w-4" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="md:hidden rounded-lg hover:bg-accent-green-soft hover:text-accent-green"
                  >
                    <ChevronRight className="h-4 w-4" />
                  </Button>
                </Link>
              ) : (
                <>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled
                    className="hidden md:flex rounded-lg opacity-40 cursor-not-allowed"
                    title={gateTooltip}
                  >
                    <span className="font-semibold">
                      {t("actionConsultation")}
                    </span>
                    <ChevronRight className="ml-2 h-4 w-4" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    disabled
                    className="md:hidden rounded-lg opacity-40 cursor-not-allowed"
                    title={gateTooltip}
                  >
                    <ChevronRight className="h-4 w-4" />
                  </Button>
                </>
              )}
            </div>
          );
        },
      },
    ],
    [bookingContext, locale, t, tCat, tGender],
  );

  return (
    <motion.div
      initial={{ opacity: 0, y: 15 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.3, ease: "easeOut" }}
      className="space-y-6"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-3xl font-bold tracking-tight bg-gradient-to-r from-foreground via-muted-foreground to-foreground bg-clip-text text-transparent">
              {t("title")}
            </h1>
            <LiveBadge />
          </div>
          <p className="text-muted-foreground">{t("subtitle")}</p>
        </div>
      </div>

      <AppointmentFiltersBar
        searchValue={searchInput}
        onSearchChange={setSearchInput}
        searchPlaceholder={t("searchPlaceholder")}
        statusValue={statusFilter}
        onStatusChange={setStatusFilter}
        statusPlaceholder={t("filterPlaceholder")}
        allStatusesLabel={t("statusAll")}
        showDoctorFilter={false}
        dateFilter={dateFilter}
        onDateFilterChange={setDateFilter}
        hasActiveFilters={hasActiveFilters}
        onReset={resetFilters}
        resetLabel={t("resetFilters")}
        resultsCountLabel={t("resultsCount", { count: appointments.length })}
        rightSlot={
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={isFetching}
            aria-label={t("refresh")}
            onClick={() => {
              void queryClient.invalidateQueries({
                queryKey: APPOINTMENT_KEYS.doctor,
              });
              void refetch();
            }}
          >
            <RefreshCw
              className={cn("h-4 w-4 sm:me-1.5", isFetching && "animate-spin")}
            />
            <span className="hidden sm:inline">
              {isFetching ? t("refreshing") : t("refresh")}
            </span>
          </Button>
        }
      />

      <div className="rounded-2xl border border-border/40 bg-card/30 p-4 backdrop-blur-md shadow-sm">
        <DataTable columns={columns} data={appointments as Appointment[]} />
      </div>

      <AddLabRequestDialog
        appointmentId={labRequestFor?.appointmentId ?? null}
        patientName={labRequestFor?.patientName ?? ""}
        open={labRequestFor !== null}
        onOpenChange={(next) => {
          if (!next) setLabRequestFor(null);
        }}
      />

      {bookingContext && (
        <BookingDetailSheet
          bookingId={sheetState.id}
          initialTab={sheetState.tab}
          open={sheetState.open}
          onOpenChange={(next) => {
            if (!next) {
              setSheetState({ id: null, tab: "view", open: false });
            }
          }}
          context={bookingContext}
          scope="doctor"
        />
      )}
    </motion.div>
  );
}

export default function DoctorAppointmentsPage() {
  return (
    <Suspense fallback={<DoctorAppointmentsSkeleton />}>
      <DoctorAppointmentsContent />
    </Suspense>
  );
}

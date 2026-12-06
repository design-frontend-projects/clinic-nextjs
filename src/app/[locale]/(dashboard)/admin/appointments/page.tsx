"use client";

import { Suspense, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { format } from "date-fns";
import { ar as arLocale } from "date-fns/locale";
import {
  CalendarDays,
  CheckCircle,
  Eye,
  Loader2,
  LogIn,
  MoreHorizontal,
  Pencil,
  Plus,
  XCircle,
} from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";

import {
  cancelBooking,
  getBookingContext,
  getBookings,
  updateBooking,
} from "@/app/actions/booking";
import { fetchTenantInfoAction } from "@/app/actions/tenant";
import { AppointmentFiltersBar } from "@/components/appointments/appointment-filters-bar";
import { BookingCreateDialog } from "@/components/bookings/booking-create-dialog";
import { BookingDetailSheet } from "@/components/bookings/booking-detail-sheet";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DataTable } from "@/components/ui/data-table";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { LiveBadge } from "@/components/ui/live-badge";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusBadge } from "@/components/ui/status-badge";
import { useAppointmentFilterParams } from "@/hooks/use-appointment-filter-params";
import {
  APPOINTMENT_KEYS,
  useAppointmentsRealtime,
} from "@/lib/appointments/use-appointments-realtime";
import { hasAnyBookingMutationCapability } from "@/lib/booking-rules";
import type { BookingItem } from "@/types/booking.types";
import type { AppointmentStatus } from "@/types/staff.types";

function AdminAppointmentsSkeleton() {
  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-4">
        <div className="space-y-2">
          <Skeleton className="h-8 w-56" />
          <Skeleton className="h-4 w-72" />
        </div>
        <Skeleton className="h-10 w-40" />
      </div>
      <Skeleton className="h-28 w-full rounded-[var(--radius-card)]" />
      <Skeleton className="h-72 w-full rounded-[var(--radius-card)]" />
    </div>
  );
}

function AdminAppointmentsContent() {
  const t = useTranslations("admin.appointments");
  const tCat = useTranslations("admin.billing.categories");
  const locale = useLocale();
  const dateLocale = locale === "ar" ? arLocale : undefined;
  const queryClient = useQueryClient();

  const {
    searchInput,
    setSearchInput,
    debouncedSearch,
    statusFilter,
    setStatusFilter,
    doctorFilter,
    setDoctorFilter,
    dateFilter,
    setDateFilter,
    hasActiveFilters,
    resetFilters,
  } = useAppointmentFilterParams({
    defaultDateMode: "all",
    allowDoctorFilter: true,
  });

  const [isNewAppointmentOpen, setIsNewAppointmentOpen] = useState(false);
  const [sheetState, setSheetState] = useState<{
    id: string | null;
    tab: "view" | "edit";
    open: boolean;
  }>({ id: null, tab: "view", open: false });
  const [pendingCancelItem, setPendingCancelItem] =
    useState<BookingItem | null>(null);

  const { data: tenant } = useQuery({
    queryKey: ["tenant-info"],
    queryFn: () => fetchTenantInfoAction(),
  });

  const { data: bookingContext } = useQuery({
    queryKey: ["booking-context"],
    queryFn: () => getBookingContext(),
  });

  useAppointmentsRealtime(tenant?.clinicId);

  const { data: bookingsResult, isLoading: isBookingsLoading } = useQuery({
    queryKey: [
      "bookings",
      "admin",
      {
        status: statusFilter,
        doctorId: doctorFilter,
        range: dateFilter.mode,
        date: dateFilter.date,
        from: dateFilter.from,
        to: dateFilter.to,
        search: debouncedSearch,
      },
    ],
    queryFn: () =>
      getBookings({
        status: statusFilter,
        doctorId: doctorFilter,
        range: dateFilter.mode,
        date: dateFilter.date,
        from: dateFilter.from,
        to: dateFilter.to,
        search: debouncedSearch || undefined,
      }),
  });

  const items = bookingsResult?.items ?? [];

  function invalidateAllAppointmentQueries() {
    queryClient.invalidateQueries({ queryKey: APPOINTMENT_KEYS.admin });
    queryClient.invalidateQueries({ queryKey: APPOINTMENT_KEYS.bookings });
    queryClient.invalidateQueries({ queryKey: APPOINTMENT_KEYS.bookingDetail });
    queryClient.invalidateQueries({ queryKey: APPOINTMENT_KEYS.bookingSlots });
    queryClient.invalidateQueries({
      queryKey: APPOINTMENT_KEYS.staffAppointments,
    });
    queryClient.invalidateQueries({
      queryKey: APPOINTMENT_KEYS.staffDashboard,
    });
    queryClient.invalidateQueries({ queryKey: APPOINTMENT_KEYS.staffQueue });
    queryClient.invalidateQueries({ queryKey: APPOINTMENT_KEYS.doctor });
    queryClient.invalidateQueries({
      queryKey: APPOINTMENT_KEYS.patientUpcoming,
    });
    queryClient.invalidateQueries({
      queryKey: APPOINTMENT_KEYS.patientHistory,
    });
    queryClient.invalidateQueries({ queryKey: ["owner-appointments-widget"] });
  }

  const statusMutation = useMutation({
    mutationFn: ({ id, status }: { id: string; status: AppointmentStatus }) =>
      status === "cancelled" ? cancelBooking(id) : updateBooking({ id, status }),
    onSuccess: (result, variables) => {
      if ("error" in result) {
        toast.error(result.error);
        return;
      }
      setPendingCancelItem(null);
      invalidateAllAppointmentQueries();
      toast.success(
        variables.status === "cancelled"
          ? t("toastCancelled")
          : t("toastStatusUpdated"),
      );
    },
  });

  const showBranchColumn = (bookingContext?.branches.length ?? 0) > 0;

  const columns: ColumnDef<BookingItem>[] = useMemo(() => {
    const cols: ColumnDef<BookingItem>[] = [
      {
        id: "patient",
        accessorFn: (row) => row.patient.fullName,
        header: t("table.patient"),
        cell: ({ row }) => (
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary/10">
              <CalendarDays className="h-4 w-4 text-primary" />
            </div>
            <div>
              <p className="font-medium">{row.original.patient.fullName}</p>
              <p className="text-xs text-muted-foreground" dir="ltr">
                {row.original.patient.phone || t("table.noPhone")}
              </p>
            </div>
          </div>
        ),
      },
      {
        id: "doctor",
        accessorFn: (row) => row.doctor?.fullName ?? "",
        header: t("table.doctor"),
        cell: ({ row }) => (
          <div>
            <p className="font-medium">
              {row.original.doctor?.fullName || t("table.unassigned")}
            </p>
            {row.original.doctor?.specialty && (
              <p className="text-xs text-muted-foreground">
                {row.original.doctor.specialty}
              </p>
            )}
          </div>
        ),
      },
      {
        id: "service",
        accessorFn: (row) =>
          row.catalogItem
            ? locale === "ar"
              ? row.catalogItem.nameAr
              : row.catalogItem.nameEn
            : "",
        header: t("table.service"),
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
    ];

    if (showBranchColumn) {
      cols.push({
        id: "branch",
        accessorFn: (row) => row.branch?.name ?? "",
        header: t("table.branch"),
        cell: ({ row }) => (
          <span className="text-sm text-muted-foreground">
            {row.original.branch?.name || "—"}
          </span>
        ),
      });
    }

    cols.push(
      {
        accessorKey: "appointmentDate",
        header: t("table.dateTime"),
        cell: ({ row }) => {
          const d = new Date(row.original.appointmentDate);
          return (
            <div>
              <p className="text-sm font-medium">
                {format(d, "MMM d, yyyy", { locale: dateLocale })}
              </p>
              <p className="text-xs text-muted-foreground">
                <span dir="ltr">
                  {format(d, "h:mm a", { locale: dateLocale })}
                </span>
              </p>
            </div>
          );
        },
      },
      {
        accessorKey: "status",
        header: t("table.status"),
        cell: ({ row }) => <StatusBadge status={row.original.status} />,
      },
      {
        id: "actions",
        cell: ({ row }) => {
          const item = row.original;
          const { capabilities } = item;
          const hasActions = hasAnyBookingMutationCapability(capabilities);

          if (!hasActions) {
            return (
              <div className="flex items-center justify-end">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={!bookingContext}
                  onClick={() =>
                    setSheetState({ id: item.id, tab: "view", open: true })
                  }
                >
                  <Eye className="me-1.5 h-3.5 w-3.5" />
                  {t("view")}
                </Button>
              </div>
            );
          }

          return (
            <div className="flex items-center justify-end gap-1">
              {capabilities.canEditDetails && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={!bookingContext || statusMutation.isPending}
                  onClick={() =>
                    setSheetState({ id: item.id, tab: "edit", open: true })
                  }
                >
                  <Pencil className="me-1.5 h-3.5 w-3.5" />
                  {t("edit")}
                </Button>
              )}
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-8 w-8"
                    disabled={statusMutation.isPending}
                  >
                    <MoreHorizontal className="h-4 w-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem
                    disabled={!bookingContext}
                    onClick={() =>
                      setSheetState({ id: item.id, tab: "view", open: true })
                    }
                  >
                    <Eye className="me-2 h-4 w-4" />
                    {t("viewDetails")}
                  </DropdownMenuItem>
                  {capabilities.canEditDetails && (
                    <DropdownMenuItem
                      disabled={!bookingContext}
                      onClick={() =>
                        setSheetState({ id: item.id, tab: "edit", open: true })
                      }
                    >
                      <Pencil className="me-2 h-4 w-4" />
                      {t("edit")}
                    </DropdownMenuItem>
                  )}
                  {(capabilities.canCheckIn ||
                    capabilities.canComplete ||
                    capabilities.canCancel) && <DropdownMenuSeparator />}
                  {capabilities.canCheckIn && (
                    <DropdownMenuItem
                      onClick={() =>
                        statusMutation.mutate({
                          id: item.id,
                          status: "checked_in",
                        })
                      }
                    >
                      <LogIn className="me-2 h-4 w-4" />
                      {t("checkIn")}
                    </DropdownMenuItem>
                  )}
                  {capabilities.canComplete && (
                    <DropdownMenuItem
                      onClick={() =>
                        statusMutation.mutate({
                          id: item.id,
                          status: "completed",
                        })
                      }
                    >
                      <CheckCircle className="me-2 h-4 w-4" />
                      {t("complete")}
                    </DropdownMenuItem>
                  )}
                  {capabilities.canCancel && (
                    <DropdownMenuItem
                      className="text-destructive focus:text-destructive"
                      onClick={() => setPendingCancelItem(item)}
                    >
                      <XCircle className="me-2 h-4 w-4" />
                      {t("cancel")}
                    </DropdownMenuItem>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          );
        },
      },
    );

    return cols;
  }, [
    bookingContext,
    dateLocale,
    locale,
    showBranchColumn,
    statusMutation,
    t,
    tCat,
  ]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">
              {t("title")}
            </h1>
            <LiveBadge />
          </div>
          <p className="text-muted-foreground">{t("subtitle")}</p>
        </div>
        <Button
          className="w-full sm:w-auto"
          disabled={!bookingContext}
          onClick={() => setIsNewAppointmentOpen(true)}
        >
          <Plus className="me-2 h-4 w-4" />
          {t("newAppointment")}
        </Button>
      </div>

      {bookingContext && (
        <>
          <BookingCreateDialog
            open={isNewAppointmentOpen}
            onOpenChange={setIsNewAppointmentOpen}
            context={bookingContext}
          />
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
          />
        </>
      )}

      <AppointmentFiltersBar
        searchValue={searchInput}
        onSearchChange={setSearchInput}
        searchPlaceholder={t("searchPlaceholder")}
        statusValue={statusFilter}
        onStatusChange={setStatusFilter}
        statusPlaceholder={t("filterByStatus")}
        allStatusesLabel={t("allStatuses")}
        showDoctorFilter
        doctorValue={doctorFilter}
        onDoctorChange={setDoctorFilter}
        doctors={bookingContext?.doctors ?? []}
        doctorPlaceholder={t("filterByDoctor")}
        allDoctorsLabel={t("allDoctors")}
        dateFilter={dateFilter}
        onDateFilterChange={setDateFilter}
        hasActiveFilters={hasActiveFilters}
        onReset={resetFilters}
        resetLabel={t("resetFilters")}
        resultsCountLabel={t("resultsCount", { count: items.length })}
      />

      {isBookingsLoading ? (
        <div className="space-y-3">
          {Array.from({ length: 5 }).map((_, i) => (
            <Skeleton
              key={i}
              className="h-16 w-full rounded-[var(--radius-card)]"
            />
          ))}
        </div>
      ) : (
        <DataTable
          columns={columns}
          data={items}
          getRowId={(row) => row.id}
          onRowClick={(item) => {
            if (!bookingContext) return;
            setSheetState({ id: item.id, tab: "view", open: true });
          }}
        />
      )}

      <AlertDialog
        open={pendingCancelItem !== null}
        onOpenChange={(open) => {
          if (!open) setPendingCancelItem(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("cancelConfirmTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("cancelConfirmDesc", {
                patient: pendingCancelItem?.patient.fullName ?? "",
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("keepAppointment")}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={statusMutation.isPending}
              onClick={(e) => {
                e.preventDefault();
                if (!pendingCancelItem) return;
                statusMutation.mutate({
                  id: pendingCancelItem.id,
                  status: "cancelled",
                });
              }}
            >
              {statusMutation.isPending && (
                <Loader2 className="me-2 h-4 w-4 animate-spin" />
              )}
              {t("confirmCancel")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

export default function AppointmentsPage() {
  return (
    <Suspense fallback={<AdminAppointmentsSkeleton />}>
      <AdminAppointmentsContent />
    </Suspense>
  );
}

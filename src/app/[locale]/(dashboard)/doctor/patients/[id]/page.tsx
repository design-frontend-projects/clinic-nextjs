import { getPatientDetails } from "@/app/actions/doctor";
import { getPatientBodyCharts } from "@/app/actions/body-chart";
import { ConsultationClient } from "./consultation-client";
import type { PatientPrescription } from "./patient-prescriptions";

export default async function PatientConsultationPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ appointmentId?: string }>;
}) {
  const resolvedParams = await params;
  const { appointmentId } = await searchParams;
  const [
    {
      patient,
      history,
      prescriptions,
      labOrders,
      currentDoctorProfileId,
      currentDoctorName,
      currentDoctorRole,
      clinicName,
      canConfirmAllPatientLabs,
      isReadOnly,
      currentAppointment,
      currentAppointmentInvoice,
    },
    bodyChartContext,
  ] = await Promise.all([
    getPatientDetails(resolvedParams.id, appointmentId),
    getPatientBodyCharts(resolvedParams.id),
  ]);

  return (
    <ConsultationClient
      patient={patient}
      history={history}
      prescriptions={prescriptions as PatientPrescription[]}
      labOrders={labOrders}
      appointmentId={currentAppointment?.id}
      readOnly={isReadOnly}
      currentDoctorProfileId={currentDoctorProfileId}
      currentDoctorName={currentDoctorName}
      currentDoctorRole={currentDoctorRole}
      clinicName={clinicName}
      canConfirmAllPatientLabs={canConfirmAllPatientLabs}
      currentAppointment={currentAppointment}
      currentAppointmentInvoice={currentAppointmentInvoice}
      initialBodyChartContext={bodyChartContext}
    />
  );
}

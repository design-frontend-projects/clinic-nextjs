import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildBodyChartDraftKey,
  clearBodyChartDraft,
  readBodyChartDraft,
  useBodyChartStore,
} from "../body-chart-store";
import { createEmptyBodyChartData } from "@/lib/body-chart/registry";

function installMockSessionStorage() {
  const store = new Map<string, string>();
  const sessionStorageMock = {
    getItem: vi.fn((key: string) => store.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => {
      store.set(key, value);
    }),
    removeItem: vi.fn((key: string) => {
      store.delete(key);
    }),
    clear: vi.fn(() => {
      store.clear();
    }),
  };
  vi.stubGlobal("window", { sessionStorage: sessionStorageMock });
  return { store, sessionStorageMock };
}

describe("useBodyChartStore draft persistence", () => {
  beforeEach(() => {
    installMockSessionStorage();
  });

  it("does not write sessionStorage when hydrating cleanly, and writes + clears on dirty edits", () => {
    const scopeKey = buildBodyChartDraftKey("pat-1", "appt-1", "dentistry");

    useBodyChartStore.getState().hydrateFromChart({
      diagramKey: "dentistry",
      chartData: createEmptyBodyChartData("dentistry"),
      overallNotes: "",
      shareWithPatient: true,
      viewingVersionId: null,
      draftScopeKey: scopeKey,
    });

    expect(useBodyChartStore.getState().isDirty).toBe(false);
    expect(readBodyChartDraft(scopeKey)).toBeNull();

    useBodyChartStore.getState().upsertPartAnnotation({
      partId: "tooth_11",
      conditionKey: "caries",
      severity: "moderate",
      findings: "Mesial lesion",
      treatmentPlan: "Composite filling",
      surfaces: ["M"],
      updatedAt: "2026-12-06T10:00:00Z",
    });
    useBodyChartStore.getState().setOverallNotes("Needs composite restoration");

    expect(useBodyChartStore.getState().isDirty).toBe(true);
    const persisted = readBodyChartDraft(scopeKey);
    expect(persisted).not.toBeNull();
    expect(persisted?.draftParts.tooth_11?.findings).toBe("Mesial lesion");
    expect(persisted?.overallNotes).toBe("Needs composite restoration");

    useBodyChartStore.getState().clearDirty();
    expect(useBodyChartStore.getState().isDirty).toBe(false);
    expect(readBodyChartDraft(scopeKey)).toBeNull();

    clearBodyChartDraft(scopeKey);
  });
});

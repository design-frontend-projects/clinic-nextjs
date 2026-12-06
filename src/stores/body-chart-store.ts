import { create } from "zustand";
import type {
  BodyChartData,
  DiagramKey,
  NumberingMode,
  PartAnnotation,
} from "@/types/body-chart.types";
import {
  createEmptyBodyChartData,
  getDiagramDefinition,
} from "@/lib/body-chart/registry";

interface DraftSnapshot {
  parts: Record<string, PartAnnotation>;
  overallNotes: string;
}

export interface PersistedBodyChartDraft {
  diagramKey: DiagramKey;
  activeViewId?: string;
  numberingMode?: NumberingMode;
  animationsEnabled: boolean;
  draftParts: Record<string, PartAnnotation>;
  overallNotes: string;
  shareWithPatient: boolean;
  updatedAt: string;
}

const DRAFT_STORAGE_PREFIX = "clinic:body-chart-draft:";

export function buildBodyChartDraftKey(
  patientId: string,
  appointmentId: string,
  diagramKey: DiagramKey,
): string {
  return `${DRAFT_STORAGE_PREFIX}${patientId}:${appointmentId}:${diagramKey}`;
}

export function readBodyChartDraft(
  scopeKey: string | null | undefined,
): PersistedBodyChartDraft | null {
  if (!scopeKey || typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(scopeKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PersistedBodyChartDraft> | null;
    if (!parsed || typeof parsed !== "object" || !parsed.diagramKey) {
      return null;
    }
    return {
      diagramKey: parsed.diagramKey,
      activeViewId: parsed.activeViewId,
      numberingMode: parsed.numberingMode,
      animationsEnabled:
        typeof parsed.animationsEnabled === "boolean"
          ? parsed.animationsEnabled
          : true,
      draftParts:
        parsed.draftParts && typeof parsed.draftParts === "object"
          ? cloneParts(parsed.draftParts)
          : {},
      overallNotes:
        typeof parsed.overallNotes === "string" ? parsed.overallNotes : "",
      shareWithPatient:
        typeof parsed.shareWithPatient === "boolean"
          ? parsed.shareWithPatient
          : true,
      updatedAt:
        typeof parsed.updatedAt === "string"
          ? parsed.updatedAt
          : new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

export function writeBodyChartDraft(
  scopeKey: string | null | undefined,
  draft: PersistedBodyChartDraft,
): void {
  if (!scopeKey || typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(scopeKey, JSON.stringify(draft));
  } catch {
    // Ignore storage quota or restricted context errors
  }
}

export function clearBodyChartDraft(scopeKey: string | null | undefined): void {
  if (!scopeKey || typeof window === "undefined") return;
  try {
    window.sessionStorage.removeItem(scopeKey);
  } catch {
    // Ignore storage access errors
  }
}

interface BodyChartState {
  diagramKey: DiagramKey;
  activeViewId: string | undefined;
  visibleLayerIds: string[];
  numberingMode: NumberingMode | undefined;
  animationsEnabled: boolean;
  zoom: number;
  pan: { x: number; y: number };
  hoveredPartId: string | null;
  selectedPartId: string | null;
  draftParts: Record<string, PartAnnotation>;
  overallNotes: string;
  shareWithPatient: boolean;
  viewingVersionId: string | null;
  draftScopeKey: string | null;
  isDirty: boolean;
  past: DraftSnapshot[];
  future: DraftSnapshot[];

  hydrateFromChart: (params: {
    diagramKey: DiagramKey;
    chartData?: BodyChartData | null;
    overallNotes?: string | null;
    shareWithPatient?: boolean;
    viewingVersionId?: string | null;
    draftScopeKey?: string | null;
    markDirty?: boolean;
  }) => void;
  setDraftScopeKey: (scopeKey: string | null) => void;
  selectPart: (partId: string | null) => void;
  setHoveredPart: (partId: string | null) => void;
  upsertPartAnnotation: (annotation: PartAnnotation) => void;
  removePartAnnotation: (partId: string) => void;
  setActiveView: (viewId: string) => void;
  toggleLayer: (layerId: string) => void;
  setNumberingMode: (mode: NumberingMode) => void;
  toggleAnimations: () => void;
  setZoom: (zoom: number) => void;
  setPan: (pan: { x: number; y: number }) => void;
  resetViewport: () => void;
  setOverallNotes: (notes: string) => void;
  setShareWithPatient: (share: boolean) => void;
  undo: () => void;
  redo: () => void;
  clearDirty: () => void;
  getSerializedChartData: () => BodyChartData;
}

function cloneParts(
  parts: Record<string, PartAnnotation>,
): Record<string, PartAnnotation> {
  const out: Record<string, PartAnnotation> = {};
  for (const [k, v] of Object.entries(parts)) {
    out[k] = {
      ...v,
      surfaces: v.surfaces ? [...v.surfaces] : undefined,
    };
  }
  return out;
}

function syncDraftToStorage(state: {
  draftScopeKey: string | null;
  isDirty: boolean;
  viewingVersionId: string | null;
  diagramKey: DiagramKey;
  activeViewId: string | undefined;
  numberingMode: NumberingMode | undefined;
  animationsEnabled: boolean;
  draftParts: Record<string, PartAnnotation>;
  overallNotes: string;
  shareWithPatient: boolean;
}) {
  if (!state.draftScopeKey || !state.isDirty || state.viewingVersionId) {
    return;
  }
  writeBodyChartDraft(state.draftScopeKey, {
    diagramKey: state.diagramKey,
    activeViewId: state.activeViewId,
    numberingMode: state.numberingMode,
    animationsEnabled: state.animationsEnabled,
    draftParts: cloneParts(state.draftParts),
    overallNotes: state.overallNotes,
    shareWithPatient: state.shareWithPatient,
    updatedAt: new Date().toISOString(),
  });
}

export const useBodyChartStore = create<BodyChartState>((set, get) => ({
  diagramKey: "general_body",
  activeViewId: undefined,
  visibleLayerIds: [],
  numberingMode: undefined,
  animationsEnabled: true,
  zoom: 1,
  pan: { x: 0, y: 0 },
  hoveredPartId: null,
  selectedPartId: null,
  draftParts: {},
  overallNotes: "",
  shareWithPatient: true,
  viewingVersionId: null,
  draftScopeKey: null,
  isDirty: false,
  past: [],
  future: [],

  hydrateFromChart: ({
    diagramKey,
    chartData,
    overallNotes,
    shareWithPatient = true,
    viewingVersionId = null,
    draftScopeKey = null,
    markDirty = false,
  }) => {
    const diagram = getDiagramDefinition(diagramKey);
    const fallback = createEmptyBodyChartData(diagramKey);
    const defaultLayers = (diagram.layers ?? [])
      .filter((l) => l.defaultVisible)
      .map((l) => l.id);

    const nextState = {
      diagramKey,
      activeViewId:
        chartData?.activeViewId ?? diagram.views?.[0]?.id ?? fallback.activeViewId,
      visibleLayerIds: defaultLayers,
      numberingMode:
        chartData?.numberingMode ??
        diagram.numberingModes?.[0]?.id ??
        fallback.numberingMode,
      animationsEnabled:
        chartData?.animationsEnabled ?? fallback.animationsEnabled,
      draftParts: cloneParts(chartData?.parts ?? {}),
      overallNotes: overallNotes ?? "",
      shareWithPatient,
      viewingVersionId,
      draftScopeKey,
      isDirty: markDirty,
      selectedPartId: null,
      hoveredPartId: null,
      zoom: 1,
      pan: { x: 0, y: 0 },
      past: [],
      future: [],
    };

    set(nextState);
    if (markDirty && draftScopeKey && !viewingVersionId) {
      syncDraftToStorage(nextState);
    }
  },

  setDraftScopeKey: (draftScopeKey) => set({ draftScopeKey }),

  selectPart: (partId) => set({ selectedPartId: partId }),
  setHoveredPart: (partId) => set({ hoveredPartId: partId }),

  upsertPartAnnotation: (annotation) =>
    set((state) => {
      const prevSnapshot: DraftSnapshot = {
        parts: cloneParts(state.draftParts),
        overallNotes: state.overallNotes,
      };
      const nextParts = cloneParts(state.draftParts);
      nextParts[annotation.partId] = {
        ...annotation,
        surfaces: annotation.surfaces ? [...annotation.surfaces] : undefined,
      };
      const next = {
        ...state,
        draftParts: nextParts,
        isDirty: true,
        past: [...state.past.slice(-24), prevSnapshot],
        future: [],
      };
      syncDraftToStorage(next);
      return {
        draftParts: next.draftParts,
        isDirty: true,
        past: next.past,
        future: [],
      };
    }),

  removePartAnnotation: (partId) =>
    set((state) => {
      if (!(partId in state.draftParts)) return state;
      const prevSnapshot: DraftSnapshot = {
        parts: cloneParts(state.draftParts),
        overallNotes: state.overallNotes,
      };
      const nextParts = cloneParts(state.draftParts);
      delete nextParts[partId];
      const next = {
        ...state,
        draftParts: nextParts,
        isDirty: true,
        past: [...state.past.slice(-24), prevSnapshot],
        future: [],
      };
      syncDraftToStorage(next);
      return {
        draftParts: next.draftParts,
        isDirty: true,
        past: next.past,
        future: [],
      };
    }),

  setActiveView: (activeViewId) =>
    set((state) => {
      const next = { ...state, activeViewId };
      syncDraftToStorage(next);
      return { activeViewId };
    }),

  toggleLayer: (layerId) =>
    set((state) => {
      const exists = state.visibleLayerIds.includes(layerId);
      const next = exists
        ? state.visibleLayerIds.filter((id) => id !== layerId)
        : [...state.visibleLayerIds, layerId];
      return { visibleLayerIds: next.length > 0 ? next : [layerId] };
    }),

  setNumberingMode: (numberingMode) =>
    set((state) => {
      const next = { ...state, numberingMode };
      syncDraftToStorage(next);
      return { numberingMode };
    }),

  toggleAnimations: () =>
    set((state) => {
      const animationsEnabled = !state.animationsEnabled;
      syncDraftToStorage({ ...state, animationsEnabled });
      return { animationsEnabled };
    }),

  setZoom: (zoom) =>
    set({ zoom: Math.min(2.5, Math.max(0.75, Number(zoom.toFixed(2)))) }),

  setPan: (pan) => set({ pan }),

  resetViewport: () => set({ zoom: 1, pan: { x: 0, y: 0 } }),

  setOverallNotes: (overallNotes) =>
    set((state) => {
      const next = { ...state, overallNotes, isDirty: true };
      syncDraftToStorage(next);
      return { overallNotes, isDirty: true };
    }),

  setShareWithPatient: (shareWithPatient) =>
    set((state) => {
      const next = { ...state, shareWithPatient, isDirty: true };
      syncDraftToStorage(next);
      return { shareWithPatient, isDirty: true };
    }),

  undo: () =>
    set((state) => {
      if (state.past.length === 0) return state;
      const previous = state.past[state.past.length - 1];
      const currentSnapshot: DraftSnapshot = {
        parts: cloneParts(state.draftParts),
        overallNotes: state.overallNotes,
      };
      const nextParts = cloneParts(previous.parts);
      const next = {
        ...state,
        draftParts: nextParts,
        overallNotes: previous.overallNotes,
        past: state.past.slice(0, -1),
        future: [currentSnapshot, ...state.future.slice(0, 24)],
        isDirty: true,
      };
      syncDraftToStorage(next);
      return {
        draftParts: next.draftParts,
        overallNotes: next.overallNotes,
        past: next.past,
        future: next.future,
        isDirty: true,
      };
    }),

  redo: () =>
    set((state) => {
      if (state.future.length === 0) return state;
      const nextSnap = state.future[0];
      const currentSnapshot: DraftSnapshot = {
        parts: cloneParts(state.draftParts),
        overallNotes: state.overallNotes,
      };
      const nextParts = cloneParts(nextSnap.parts);
      const next = {
        ...state,
        draftParts: nextParts,
        overallNotes: nextSnap.overallNotes,
        past: [...state.past.slice(-24), currentSnapshot],
        future: state.future.slice(1),
        isDirty: true,
      };
      syncDraftToStorage(next);
      return {
        draftParts: next.draftParts,
        overallNotes: next.overallNotes,
        past: next.past,
        future: next.future,
        isDirty: true,
      };
    }),

  clearDirty: () => {
    const scopeKey = get().draftScopeKey;
    clearBodyChartDraft(scopeKey);
    set({ isDirty: false });
  },

  getSerializedChartData: () => {
    const state = get();
    return {
      schemaVersion: 1,
      diagramKey: state.diagramKey,
      activeViewId: state.activeViewId,
      numberingMode: state.numberingMode,
      animationsEnabled: state.animationsEnabled,
      parts: cloneParts(state.draftParts),
    };
  },
}));

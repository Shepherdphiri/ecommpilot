import React from 'react';
import {
  ArrowRight,
  CheckCircle2,
  Circle,
  Store,
  Upload,
  X,
} from 'lucide-react';
import { CHANNEL_LIST, MARKETPLACE_COMMAND_CENTERS } from '../engine/connectors.ts';
import { ChannelId, OnboardingState, WarRoomSnapshot } from '../engine/types.ts';

interface MarketplaceSelectionModalProps {
  workspaceName: string;
  onSelectMarketplace: (channel: ChannelId) => void;
  onSkip: () => void;
}

export const MarketplaceSelectionModal: React.FC<MarketplaceSelectionModalProps> = ({
  workspaceName,
  onSelectMarketplace,
  onSkip,
}) => {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
      <div className="w-full max-w-3xl rounded-xl border border-slate-200 bg-white shadow-xl overflow-hidden">
        <div className="flex items-start justify-between border-b border-slate-200 px-6 py-5">
          <div>
            <div className="text-xs font-semibold uppercase tracking-wider text-blue-700">
              Workspace Ready · {workspaceName}
            </div>
            <h2 className="mt-1 text-xl font-bold text-slate-900">
              Select Your First Marketplace
            </h2>
            <p className="mt-1 text-sm text-slate-600">
              Choose a sales channel to open its Marketplace Data Center and upload your first export.
            </p>
          </div>
          <button
            type="button"
            onClick={onSkip}
            className="rounded-md p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
            aria-label="Close onboarding setup"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="grid grid-cols-1 gap-3 p-6 sm:grid-cols-2 lg:grid-cols-3">
          {CHANNEL_LIST.map((meta) => {
            return (
              <button
                key={meta.id}
                type="button"
                onClick={() => onSelectMarketplace(meta.id)}
                className="group flex flex-col justify-between rounded-lg border border-slate-200 bg-white p-4 text-left transition-colors hover:border-blue-600 hover:bg-blue-50/40"
              >
                <div>
                  <div className="flex items-center justify-between">
                    <span className="inline-flex items-center gap-2 text-sm font-bold text-slate-900">
                      <Store className="h-4 w-4 text-blue-700" />
                      {meta.name}
                    </span>
                    <ArrowRight className="h-4 w-4 text-slate-400 transition-transform group-hover:translate-x-0.5 group-hover:text-blue-700" />
                  </div>
                  <p className="mt-2 text-xs text-slate-600">{meta.specialistRole}</p>
                </div>
                <div className="mt-3 border-t border-slate-100 pt-2.5 text-[11px] font-medium text-slate-500">
                  {meta.focusAreas.slice(0, 2).join(' · ')}
                </div>
              </button>
            );
          })}
        </div>

        <div className="flex items-center justify-between border-t border-slate-200 bg-slate-50 px-6 py-3.5 text-xs text-slate-500">
          <span>You can add more marketplaces anytime from the sidebar quick access panel.</span>
          <button
            type="button"
            onClick={onSkip}
            className="font-medium text-slate-600 hover:text-slate-900 underline"
          >
            Skip for now
          </button>
        </div>
      </div>
    </div>
  );
};

interface GettingStartedChecklistProps {
  workspaceName: string;
  onboarding: OnboardingState;
  snapshot: WarRoomSnapshot;
  onChooseMarketplace: () => void;
  onGoToDataCenter: (channel: ChannelId) => void;
  onGoToWarRoom: () => void;
  onGoToTasks: () => void;
  onDismiss: () => void;
}

export const GettingStartedChecklist: React.FC<GettingStartedChecklistProps> = ({
  workspaceName,
  onboarding,
  snapshot,
  onChooseMarketplace,
  onGoToDataCenter,
  onGoToWarRoom,
  onGoToTasks,
  onDismiss,
}) => {
  const hasUploadedFile =
    onboarding.firstExportUploaded ||
    snapshot.dataCenters.some((dc) => dc.uploadedCount > 0);
  const hasAnalysis = onboarding.analysisGenerated || snapshot.records.length > 0;
  const tasksReviewed = onboarding.tasksReviewed || snapshot.completedTasksCount > 0;
  const marketplacePicked = Boolean(onboarding.selectedMarketplace) || hasUploadedFile;

  const steps = [
    {
      id: 'workspace',
      label: 'Workspace Created',
      detail: `${workspaceName} initialized`,
      done: true,
      actionLabel: 'Done',
      onClick: undefined,
    },
    {
      id: 'marketplace',
      label: 'Select Marketplace',
      detail: onboarding.selectedMarketplace
        ? MARKETPLACE_COMMAND_CENTERS[onboarding.selectedMarketplace].name
        : 'Pick primary channel',
      done: marketplacePicked,
      actionLabel: marketplacePicked ? 'Change' : 'Select',
      onClick: onChooseMarketplace,
    },
    {
      id: 'upload',
      label: 'Upload First Export',
      detail: hasUploadedFile ? 'Export imported' : 'Upload CSV/JSON export',
      done: hasUploadedFile,
      actionLabel: hasUploadedFile ? 'Data Center' : 'Upload Now',
      onClick: () => onGoToDataCenter(onboarding.selectedMarketplace || 'takealot'),
    },
    {
      id: 'analysis',
      label: 'Generate Analysis',
      detail: hasAnalysis ? `${snapshot.decisions.length} decisions active` : 'Run War Room sizing',
      done: hasAnalysis,
      actionLabel: 'Open War Room',
      onClick: onGoToWarRoom,
    },
    {
      id: 'tasks',
      label: 'Review Tasks',
      detail: tasksReviewed ? 'Execution started' : 'Assign & prioritize actions',
      done: tasksReviewed,
      actionLabel: 'Open Tasks',
      onClick: onGoToTasks,
    },
  ];

  const completedCount = steps.filter((s) => s.done).length;
  if (onboarding.checklistDismissed) return null;

  return (
    <section className="mb-6 rounded-xl border border-blue-200 bg-white p-5">
      <div className="flex flex-col gap-3 border-b border-slate-100 pb-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-blue-700">
            <Upload className="h-3.5 w-3.5" />
            Getting Started · {completedCount} of {steps.length} Complete
          </div>
          <h2 className="mt-1 text-base font-bold text-slate-900">
            Launch Your Operations Execution Workflow
          </h2>
        </div>
        <button
          type="button"
          onClick={onDismiss}
          className="text-xs font-medium text-slate-500 hover:text-slate-900 self-start sm:self-auto"
        >
          Dismiss checklist
        </button>
      </div>

      <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
        {steps.map((step) => (
          <div
            key={step.id}
            className={`flex flex-col justify-between rounded-lg border p-3.5 ${
              step.done
                ? 'border-emerald-200 bg-emerald-50/40'
                : 'border-slate-200 bg-slate-50/60'
            }`}
          >
            <div>
              <div className="flex items-center gap-2">
                {step.done ? (
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-700" />
                ) : (
                  <Circle className="h-4 w-4 shrink-0 text-slate-400" />
                )}
                <span className="text-xs font-semibold text-slate-900">{step.label}</span>
              </div>
              <p className="mt-1.5 text-[11px] text-slate-600">{step.detail}</p>
            </div>
            {step.onClick && (
              <button
                type="button"
                onClick={step.onClick}
                className="mt-3 inline-flex items-center gap-1 text-[11px] font-semibold text-blue-700 hover:text-blue-900"
              >
                <span>{step.actionLabel}</span>
                <ArrowRight className="h-3 w-3" />
              </button>
            )}
          </div>
        ))}
      </div>
    </section>
  );
};

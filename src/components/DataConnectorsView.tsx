import React, { useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Lock,
  RefreshCw,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  CHANNEL_LIST,
  MARKETPLACE_COMMAND_CENTERS,
} from '../engine/connectors.ts';
import {
  buildSampleSlotCsv,
  buildSampleSlotRows,
} from '../engine/dataCenters.ts';
import { UploadProcessingError } from '../lib/supabaseOpsService.ts';
import {
  ChannelId,
  CurrencyCode,
  MarketplaceFeedSlotId,
  UploadProcessingSummary,
  WarRoomSnapshot,
} from '../engine/types.ts';
import { formatCompactDate, formatMoney } from '../utils/format.ts';

interface DataConnectorsViewProps {
  snapshot: WarRoomSnapshot;
  selectedChannel: ChannelId;
  onSelectChannel: (ch: ChannelId) => void;
  onUploadSlot: (
    slotId: MarketplaceFeedSlotId,
    format: 'csv' | 'json',
    payload: string | Record<string, unknown>[],
    fileName?: string,
    sourceOrigin?: 'csv_upload' | 'json_upload' | 'api_connector',
  ) => Promise<UploadProcessingSummary | void>;
  onClearSlot: (params: { slotId?: MarketplaceFeedSlotId; channel?: ChannelId }) => Promise<void>;
  onResetDemo: () => Promise<void> | void;
  onCurrencyChange: (currency: CurrencyCode) => Promise<void> | void;
  onGoToWarRoom: () => void;
  onOpenChannelCenter: (channel: ChannelId) => void;
  canWriteOperations?: boolean;
}

const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
const RECORDS_PER_PAGE = 50;

export const DataConnectorsView: React.FC<DataConnectorsViewProps> = ({
  snapshot,
  selectedChannel,
  onSelectChannel,
  onUploadSlot,
  onClearSlot,
  onResetDemo,
  onCurrencyChange,
  onGoToWarRoom,
  onOpenChannelCenter,
  canWriteOperations = true,
}) => {
  const fileInputsRef = useRef<Record<string, HTMLInputElement | null>>({});
  const [busySlotId, setBusySlotId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [uploadSummary, setUploadSummary] = useState<UploadProcessingSummary | null>(null);
  const [showAllRecords, setShowAllRecords] = useState(false);
  const [recordsPage, setRecordsPage] = useState(1);

  const activeCenter =
    snapshot.dataCenters.find((dc) => dc.channel === selectedChannel) || snapshot.dataCenters[0];
  const channelMeta = MARKETPLACE_COMMAND_CENTERS[selectedChannel];

  const handleFileUpload = async (slotId: MarketplaceFeedSlotId, file: File | undefined) => {
    if (!file) return;
    if (!canWriteOperations) {
      setErrorMsg('Your workspace role has read-only permissions for marketplace uploads.');
      return;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      setErrorMsg('Upload file exceeds the 50 MB limit. Please split the export into smaller batches.');
      return;
    }
    setErrorMsg(null);
    setSuccessMsg(null);
    setUploadSummary(null);
    setBusySlotId(slotId);
    try {
      const text = await file.text();
      const isJson = file.name.toLowerCase().endsWith('.json');
      const summary = await onUploadSlot(
        slotId,
        isJson ? 'json' : 'csv',
        text,
        file.name,
        isJson ? 'json_upload' : 'csv_upload',
      );
      setUploadSummary(summary ?? null);
      setSuccessMsg(
        `Processed ${file.name} in ${channelMeta.name}. Valid rows were imported and recommendations recalculated.`,
      );
    } catch (err) {
      if (err instanceof UploadProcessingError && err.uploadSummary) {
        setUploadSummary(err.uploadSummary);
      }
      setErrorMsg(err instanceof Error ? err.message : 'Failed to parse marketplace export.');
    } finally {
      setBusySlotId(null);
    }
  };

  const handleLoadSampleSlot = async (slotId: MarketplaceFeedSlotId, title: string) => {
    setErrorMsg(null);
    setSuccessMsg(null);
    setUploadSummary(null);
    setBusySlotId(slotId);
    try {
      const rows = buildSampleSlotRows(slotId);
      const summary = await onUploadSlot(slotId, 'json', rows, `${slotId}_sample.csv`, 'csv_upload');
      setUploadSummary(summary ?? null);
      setSuccessMsg(
        `Loaded sample data for ${title.replace(/^Upload\s+/i, '')}. Analysis engine updated.`,
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load sample export.');
    } finally {
      setBusySlotId(null);
    }
  };

  const handleDownloadSlotTemplate = (slotId: MarketplaceFeedSlotId) => {
    const csv = buildSampleSlotCsv(slotId);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${slotId}_template.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleDownloadRowIssues = () => {
    if (!uploadSummary || uploadSummary.rowIssues.length === 0) return;
    const escapeCsv = (value: string | number) => `"${String(value).replace(/"/g, '""')}"`;
    const rows = [
      ['Row', 'Field', 'Issue'],
      ...uploadSummary.rowIssues.map((issue) => [issue.rowNumber, issue.field, issue.reason]),
    ];
    const csv = rows.map((row) => row.map(escapeCsv).join(',')).join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'upload-row-issues.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleClearSingleSlot = async (slotId: MarketplaceFeedSlotId, title: string) => {
    setErrorMsg(null);
    setSuccessMsg(null);
    setBusySlotId(slotId);
    try {
      await onClearSlot({ slotId });
      setSuccessMsg(
        `Cleared ${title.replace(/^Upload\s+/i, '')}. Dependent analyses are now marked blocked until re-uploaded.`,
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to clear uploaded slot.');
    } finally {
      setBusySlotId(null);
    }
  };

  const handleClearMarketplace = async () => {
    setErrorMsg(null);
    setSuccessMsg(null);
    setBusySlotId('clear_channel');
    try {
      await onClearSlot({ channel: selectedChannel });
      setSuccessMsg(
        `Cleared all ${channelMeta.name} uploads. Upload individual exports below to watch analyses unlock step by step.`,
      );
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : `Failed to clear ${channelMeta.name} uploads.`,
      );
    } finally {
      setBusySlotId(null);
    }
  };

  const handleResetClick = async () => {
    setErrorMsg(null);
    setSuccessMsg(null);
    setBusySlotId('reset_demo');
    try {
      await onResetDemo();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to refresh workspace data.');
    } finally {
      setBusySlotId(null);
    }
  };

  const handleCurrencyClick = async (code: CurrencyCode) => {
    setErrorMsg(null);
    setSuccessMsg(null);
    setBusySlotId('currency');
    try {
      await onCurrencyChange(code);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to update reporting currency.');
    } finally {
      setBusySlotId(null);
    }
  };

  const visibleRecords = showAllRecords
    ? snapshot.records
    : snapshot.records.filter((r) => r.channel === selectedChannel);
  const totalPages = Math.max(1, Math.ceil(visibleRecords.length / RECORDS_PER_PAGE));
  const safePage = Math.min(recordsPage, totalPages);
  const paginatedRecords = visibleRecords.slice(
    (safePage - 1) * RECORDS_PER_PAGE,
    safePage * RECORDS_PER_PAGE,
  );

  const availableAnalyses = activeCenter.analyses.filter((a) => a.status === 'available');
  const blockedAnalyses = activeCenter.analyses.filter((a) => a.status === 'blocked');

  return (
    <div className="space-y-8">
      {/* Top Masthead */}
      <section className="rounded-xl border border-slate-200 bg-white px-6 py-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-xl font-bold text-slate-900">Marketplace Data Centers</h1>
            <p className="mt-1 text-xs text-slate-600">
              Select a marketplace and upload its native operational exports. EcomPilot adapts diagnostics automatically and shows which analyses are active or blocked due to missing files.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <div className="flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 p-1">
              {(['ZAR', 'USD', 'EUR', 'GBP'] as CurrencyCode[]).map((code) => (
                <button
                  key={code}
                  type="button"
                  disabled={!canWriteOperations || busySlotId !== null}
                  onClick={() => void handleCurrencyClick(code)}
                  className={`rounded-md px-2.5 py-1 text-xs font-semibold transition-colors disabled:opacity-60 ${
                    snapshot.currency === code
                      ? 'bg-white text-blue-800 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {code}
                </button>
              ))}
            </div>

            <button
              type="button"
              disabled={!canWriteOperations || busySlotId !== null}
              onClick={() => void handleResetClick()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60 whitespace-nowrap"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Reset Demo Data
            </button>

            <button
              type="button"
              onClick={onGoToWarRoom}
              className="rounded-lg bg-blue-700 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-800 whitespace-nowrap"
            >
              Operations War Room
            </button>
          </div>
        </div>

        {/* Marketplace Data Center Tabs */}
        <div className="mt-5 grid grid-cols-2 gap-2.5 border-t border-slate-100 pt-4 sm:grid-cols-3 lg:grid-cols-6">
          {CHANNEL_LIST.map((ch) => {
            const dc = snapshot.dataCenters.find((d) => d.channel === ch.id);
            const active = ch.id === selectedChannel;
            const readiness = dc?.readinessScore ?? 0;
            return (
              <button
                key={ch.id}
                type="button"
                onClick={() => {
                  onSelectChannel(ch.id);
                  setRecordsPage(1);
                  setErrorMsg(null);
                  setSuccessMsg(null);
                }}
                className={`flex flex-col justify-between rounded-lg border p-3 text-left transition-colors ${
                  active
                    ? 'border-slate-900 bg-slate-900 text-white'
                    : 'border-slate-200 bg-white text-slate-900 hover:border-blue-700'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold truncate">{ch.shortName}</span>
                  <span
                    className={`text-xs font-bold tabular-nums ${
                      active
                        ? 'text-white'
                        : readiness === 100
                          ? 'text-emerald-700'
                          : readiness >= 50
                            ? 'text-amber-700'
                            : 'text-red-700'
                    }`}
                  >
                    {readiness}%
                  </span>
                </div>
                <div
                  className={`mt-1 text-[11px] tabular-nums ${
                    active ? 'text-slate-300' : 'text-slate-500'
                  }`}
                >
                  {dc?.uploadedCount ?? 0}/{dc?.totalSlotsCount ?? 0} files uploaded
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* Selected Marketplace Readiness & Missing Files Summary */}
      <section className="rounded-xl border border-slate-200 bg-white p-6">
        <div className="flex flex-wrap items-start justify-between gap-6 border-b border-slate-200 pb-5">
          <div>
            <div className="text-xs font-semibold text-slate-500">
              {channelMeta.region} · {channelMeta.protocol}
            </div>
            <h2 className="mt-1 text-2xl font-bold text-slate-900">
              {channelMeta.name} Data Center
            </h2>
            <p className="mt-1 text-xs text-slate-600">
              {channelMeta.specialistRole} · Required Exports: {activeCenter.totalSlotsCount}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-6 tabular-nums">
            <div>
              <div className="text-xs text-slate-500">Analysis Readiness Score</div>
              <div
                className={`mt-0.5 text-2xl font-bold ${
                  activeCenter.readinessScore === 100
                    ? 'text-emerald-700'
                    : activeCenter.readinessScore >= 50
                      ? 'text-amber-700'
                      : 'text-red-700'
                }`}
              >
                {activeCenter.readinessScore}%
              </div>
            </div>

            <div>
              <div className="text-xs text-slate-500">Available Analyses</div>
              <div className="mt-0.5 text-2xl font-bold text-slate-900">
                {activeCenter.availableAnalysesCount}/{activeCenter.analyses.length}
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleClearMarketplace}
                disabled={!canWriteOperations || busySlotId !== null || activeCenter.uploadedCount === 0}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Clear {channelMeta.shortName} Files
              </button>
              <button
                type="button"
                onClick={() => onOpenChannelCenter(selectedChannel)}
                className="rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800 whitespace-nowrap"
              >
                Open {channelMeta.shortName} Command Center
              </button>
            </div>
          </div>
        </div>

        {/* Missing Required Files Callout */}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-4 rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-xs">
          <div className="flex items-center gap-2.5">
            {activeCenter.missingRequiredFiles.length === 0 ? (
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-700" />
            ) : (
              <AlertTriangle className="h-4 w-4 shrink-0 text-amber-700" />
            )}
            <div>
              <span className="font-bold text-slate-900">Missing Required Files: </span>
              {activeCenter.missingRequiredFiles.length === 0 ? (
                <span className="font-medium text-emerald-800">
                  None — all {channelMeta.shortName} exports are uploaded and active.
                </span>
              ) : (
                <span className="font-semibold text-red-700">
                  {activeCenter.missingRequiredFiles.join(', ')}
                </span>
              )}
            </div>
          </div>
          <div className="text-slate-500 tabular-nums">
            {activeCenter.blockedAnalysesCount} blocked analysis module(s)
          </div>
        </div>

        {errorMsg && (
          <div className="mt-4 rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-xs font-medium text-red-800">
            {errorMsg}
          </div>
        )}
        {successMsg && (
          <div className="mt-4 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-medium text-emerald-900">
            {successMsg}
          </div>
        )}
        {uploadSummary && (
          <section
            aria-label="Upload results"
            className="mt-4 rounded-lg border border-slate-200 bg-white p-4"
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold text-slate-900">Upload results</h3>
                <p className="mt-1 text-xs text-slate-600">
                  {uploadSummary.processedRows} rows processed · {uploadSummary.successfulRows} successful ·{' '}
                  {uploadSummary.skippedRows} requiring attention
                </p>
                {uploadSummary.mappedFields.length > 0 && (
                  <p className="mt-1 text-[11px] text-slate-500">
                    Field match confidence: {uploadSummary.fieldMappingConfidence}% · Matched:{' '}
                    {uploadSummary.mappedFields.join(', ')}
                  </p>
                )}
              </div>
              {uploadSummary.rowIssues.length > 0 && (
                <button
                  type="button"
                  onClick={handleDownloadRowIssues}
                  className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  <Download className="h-3.5 w-3.5" />
                  Download error report
                </button>
              )}
            </div>
          </section>
        )}

        {/* Marketplace-Specific Upload Sections */}
        <div className="mt-6 grid grid-cols-1 gap-5 lg:grid-cols-2">
          {activeCenter.slots.map((slot) => {
            const isUploaded = slot.status === 'uploaded';
            const isBusy = busySlotId === slot.slotId;
            return (
              <article
                key={slot.slotId}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  void handleFileUpload(slot.slotId, e.dataTransfer.files?.[0]);
                }}
                className="flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-5"
              >
                <div>
                  <div className="flex items-start justify-between gap-3 border-b border-slate-100 pb-3.5">
                    <div>
                      <h3 className="text-base font-bold text-slate-900">{slot.title}</h3>
                      <p className="mt-1 text-xs text-slate-600">{slot.description}</p>
                    </div>
                    <div className="text-right shrink-0">
                      <div className="text-[11px] text-slate-500">Upload Status</div>
                      <div
                        className={`text-xs font-bold uppercase ${
                          isUploaded ? 'text-emerald-700' : 'text-red-700'
                        }`}
                      >
                        {isUploaded ? 'Uploaded' : 'Missing'}
                      </div>
                    </div>
                  </div>

                  {/* Required Metrics Grid per Upload Section */}
                  <div className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-4 tabular-nums">
                    <div>
                      <div className="text-[11px] text-slate-500">Last Upload Date</div>
                      <div className="mt-0.5 text-xs font-semibold text-slate-900">
                        {slot.lastUploadedAt ? formatCompactDate(slot.lastUploadedAt) : 'Not uploaded'}
                      </div>
                    </div>

                    <div>
                      <div className="text-[11px] text-slate-500">Records Imported</div>
                      <div className="mt-0.5 text-xs font-bold text-slate-900">
                        {slot.recordsImported}
                      </div>
                    </div>

                    <div>
                      <div className="text-[11px] text-slate-500">Analysis Readiness</div>
                      <div
                        className={`mt-0.5 text-xs font-bold ${
                          isUploaded ? 'text-emerald-700' : 'text-red-700'
                        }`}
                      >
                        {slot.sectionReadinessScore}% ({slot.weightPct}% weight)
                      </div>
                    </div>

                    <div>
                      <div className="text-[11px] text-slate-500">Active File</div>
                      <div className="mt-0.5 truncate text-xs font-medium text-slate-700">
                        {slot.fileName || 'None'}
                      </div>
                    </div>
                  </div>

                  {/* Missing Required Files & Capabilities Unlocked */}
                  <div className="mt-4 space-y-1.5 border-t border-slate-100 pt-3 text-xs">
                    <div>
                      <span className="font-semibold text-slate-700">Missing Required Files: </span>
                      {slot.missingRequiredFiles.length === 0 ? (
                        <span className="text-emerald-700 font-medium">None</span>
                      ) : (
                        <span className="text-red-700 font-medium">
                          {slot.missingRequiredFiles.join(', ')}
                        </span>
                      )}
                    </div>
                    <div className="text-slate-600">
                      <span className="font-semibold text-slate-700">Unlocks: </span>
                      {slot.unlocksSummary}
                    </div>
                    <div className="text-[11px] text-slate-500">
                      Columns: {slot.expectedColumns.join(', ')}
                    </div>
                  </div>
                </div>

                {/* Upload / Sample / Template / Clear Actions */}
                <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      ref={(el) => {
                        fileInputsRef.current[slot.slotId] = el;
                      }}
                      type="file"
                      accept=".csv,.json"
                      onChange={(e) => {
                        void handleFileUpload(slot.slotId, e.target.files?.[0]);
                        e.currentTarget.value = '';
                      }}
                      className="hidden"
                    />
                    <button
                      type="button"
                      disabled={!canWriteOperations || isBusy}
                      onClick={() => fileInputsRef.current[slot.slotId]?.click()}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-60 whitespace-nowrap"
                    >
                      <Upload className="h-3.5 w-3.5" />
                      {isBusy ? 'Processing...' : isUploaded ? 'Replace CSV / JSON' : 'Upload CSV / JSON'}
                    </button>

                    <button
                      type="button"
                      disabled={!canWriteOperations || isBusy}
                      onClick={() => handleLoadSampleSlot(slot.slotId, slot.title)}
                      className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-60 whitespace-nowrap"
                    >
                      Load Sample Export
                    </button>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => handleDownloadSlotTemplate(slot.slotId)}
                      className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                    >
                      <Download className="h-3.5 w-3.5" />
                      Template
                    </button>
                    {isUploaded && (
                      <button
                        type="button"
                        disabled={!canWriteOperations || isBusy}
                        onClick={() => handleClearSingleSlot(slot.slotId, slot.title)}
                        className="rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-60 whitespace-nowrap"
                      >
                        Clear
                      </button>
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      </section>

      {/* Adaptive AI Analysis Engine Availability Matrix */}
      <section className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="rounded-xl border border-slate-200 bg-white p-6">
          <div className="flex items-center justify-between border-b border-slate-200 pb-3.5">
            <div>
              <h2 className="text-base font-bold text-slate-900">
                Available Analyses ({availableAnalyses.length})
              </h2>
              <p className="text-xs text-slate-500">
                Active diagnostics running on uploaded {channelMeta.shortName} datasets.
              </p>
            </div>
            <CheckCircle2 className="h-5 w-5 text-emerald-700" />
          </div>

          {availableAnalyses.length === 0 ? (
            <div className="py-8 text-center text-xs text-slate-500">
              No {channelMeta.shortName} analyses are active yet. Upload required exports above to unlock diagnostics.
            </div>
          ) : (
            <div className="mt-4 divide-y divide-slate-100">
              {availableAnalyses.map((a) => (
                <div key={a.id} className="py-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-bold text-slate-900">{a.title}</span>
                    <span className="text-xs font-bold text-emerald-700 whitespace-nowrap">
                      ACTIVE
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-slate-600">{a.description}</p>
                  <div className="mt-1.5 text-[11px] text-slate-500">
                    Powered by: {a.requiredFileLabels.join(' + ')}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-6">
          <div className="flex items-center justify-between border-b border-slate-200 pb-3.5">
            <div>
              <h2 className="text-base font-bold text-slate-900">
                Blocked Analyses Due to Missing Data ({blockedAnalyses.length})
              </h2>
              <p className="text-xs text-slate-500">
                The AI engine pauses these diagnostics instead of guessing when required exports are missing.
              </p>
            </div>
            <Lock className="h-5 w-5 text-red-700" />
          </div>

          {blockedAnalyses.length === 0 ? (
            <div className="py-8 text-center text-xs text-emerald-800 font-medium">
              All {channelMeta.shortName} analysis modules are unlocked at 100% data readiness.
            </div>
          ) : (
            <div className="mt-4 divide-y divide-slate-100">
              {blockedAnalyses.map((a) => (
                <div key={a.id} className="py-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-bold text-slate-900">{a.title}</span>
                    <span className="text-xs font-bold text-red-700 whitespace-nowrap">
                      BLOCKED
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-slate-600">{a.description}</p>
                  <div className="mt-1.5 text-xs font-semibold text-red-700">
                    {a.blockedReason}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* Persisted Catalog Records */}
      <section className="rounded-xl border border-slate-200 bg-white">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-6 py-4">
          <h2 className="text-base font-bold text-slate-900">
            {showAllRecords
              ? `All Marketplace Catalog Records (${visibleRecords.length} SKUs)`
              : `${channelMeta.name} Imported Records (${visibleRecords.length} SKUs)`}
          </h2>
          <button
            type="button"
            onClick={() => {
              setShowAllRecords((v) => !v);
              setRecordsPage(1);
            }}
            className="rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            {showAllRecords ? `Filter to ${channelMeta.shortName}` : `Show All Channels (${snapshot.records.length})`}
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 text-slate-500">
              <tr>
                <th className="px-6 py-3 font-medium">SKU</th>
                <th className="px-4 py-3 font-medium">Product</th>
                <th className="px-4 py-3 font-medium">Marketplace</th>
                <th className="px-4 py-3 text-right font-medium">Stock</th>
                <th className="px-4 py-3 text-right font-medium">Velocity/Day</th>
                <th className="px-4 py-3 text-right font-medium">Price</th>
                <th className="px-6 py-3 text-right font-medium">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {paginatedRecords.map((r) => (
                <tr key={`${r.channel}-${r.sku}`} className="hover:bg-slate-50">
                  <td className="px-6 py-3 font-semibold tabular-nums text-slate-900">{r.sku}</td>
                  <td className="px-4 py-3 font-medium text-slate-900">{r.title}</td>
                  <td className="px-4 py-3 text-slate-600">
                    {MARKETPLACE_COMMAND_CENTERS[r.channel].shortName}
                  </td>
                  <td className="px-4 py-3 text-right tabular-nums">
                    {r.hasInventoryData === false ? '—' : r.stockOnHand}
                  </td>
                  <td className="px-4 py-3 text-right tabular-nums">
                    {r.hasOrdersData === false ? '—' : r.dailyVelocity}
                  </td>
                  <td className="px-4 py-3 text-right tabular-nums">
                    {r.hasPricingData === false || r.sellingPrice <= 0
                      ? '—'
                      : formatMoney(r.sellingPrice, snapshot.currency)}
                  </td>
                  <td className="px-6 py-3 text-right capitalize">
                    <span
                      className={
                        r.listingStatus === 'active'
                          ? 'font-medium text-emerald-700'
                          : 'font-semibold text-red-700'
                      }
                    >
                      {r.listingStatus.replace('_', ' ')}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {totalPages > 1 && (
          <div className="flex items-center justify-between border-t border-slate-200 px-6 py-3 text-xs text-slate-600">
            <span className="tabular-nums">
              Showing {(safePage - 1) * RECORDS_PER_PAGE + 1}–
              {Math.min(safePage * RECORDS_PER_PAGE, visibleRecords.length)} of {visibleRecords.length} SKUs
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={safePage <= 1}
                onClick={() => setRecordsPage((p) => Math.max(1, p - 1))}
                className="rounded border border-slate-200 px-2.5 py-1 font-medium hover:bg-slate-50 disabled:opacity-50"
              >
                Previous
              </button>
              <span className="tabular-nums">
                Page {safePage} / {totalPages}
              </span>
              <button
                type="button"
                disabled={safePage >= totalPages}
                onClick={() => setRecordsPage((p) => Math.min(totalPages, p + 1))}
                className="rounded border border-slate-200 px-2.5 py-1 font-medium hover:bg-slate-50 disabled:opacity-50"
              >
                Next
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
};

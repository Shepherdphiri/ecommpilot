import React, { useMemo, useState } from 'react';
import { CheckCircle2 } from 'lucide-react';
import { List, RowComponentProps, useDynamicRowHeight } from 'react-window';
import {
  CHANNEL_LIST,
  MARKETPLACE_COMMAND_CENTERS,
} from '../engine/connectors.ts';
import {
  ChannelId,
  CurrencyCode,
  ExecutionDecision,
  ExecutionTask,
  WarRoomSnapshot,
} from '../engine/types.ts';
import { formatMoney } from '../utils/format.ts';

interface MarketplaceCommandCenterProps {
  snapshot: WarRoomSnapshot;
  selectedChannel: ChannelId;
  onSelectChannel: (ch: ChannelId) => void;
  onOpenResolution: (task: ExecutionTask) => void;
  onNavigateUpload: () => void;
}

const VIRTUALIZE_THRESHOLD = 40;

interface ChannelDecisionCardProps {
  dec: ExecutionDecision;
  task?: ExecutionTask;
  currency: CurrencyCode;
  onOpenResolution: (task: ExecutionTask) => void;
}

const ChannelDecisionCard: React.FC<ChannelDecisionCardProps> = ({
  dec,
  task,
  currency,
  onOpenResolution,
}) => (
  <article className="rounded-xl border border-slate-200 bg-white p-6">
    <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-100 pb-4">
      <div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span
            className={`font-bold uppercase ${
              dec.severity === 'critical' ? 'text-red-700' : 'text-amber-700'
            }`}
          >
            {dec.severity}
          </span>
          <span className="text-slate-300" aria-hidden="true">·</span>
          <span className="tabular-nums text-slate-600">{dec.sku}</span>
          <span className="text-slate-300" aria-hidden="true">·</span>
          <span className="font-medium text-slate-700">Owner: {dec.whoShouldDoIt}</span>
          {dec.unitEconomics?.hasValidCost === false && (
            <>
              <span className="text-slate-300" aria-hidden="true">·</span>
              <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-semibold text-amber-800">
                Missing Cost Data
              </span>
            </>
          )}
        </div>
        <h2 className="mt-1 text-lg font-bold text-slate-900">
          {dec.issue} — {dec.productTitle}
        </h2>
      </div>

      <div className="flex items-center gap-6 tabular-nums">
        <div className="text-right">
          <div className="text-[11px] text-slate-500">14d Margin Risk</div>
          <div className="text-lg font-bold text-red-700">
            {formatMoney(dec.estimatedNetMarginRisk14d, currency)}
          </div>
        </div>
        <div className="text-right">
          <div className="text-[11px] text-slate-500">Recoverable Margin</div>
          <div className="text-lg font-bold text-blue-800">
            {formatMoney(dec.estimatedRecoverableMargin, currency)}
          </div>
        </div>
        <div className="text-right">
          <div className="text-[11px] text-slate-500">Confidence</div>
          <div className="text-lg font-bold text-slate-900">{dec.confidenceScore}%</div>
        </div>
      </div>
    </div>

    <div className="mt-4 grid grid-cols-1 gap-6 lg:grid-cols-12">
      <div className="lg:col-span-6 space-y-3">
        <div>
          <div className="text-xs font-bold uppercase tracking-wide text-slate-500">
            Root Cause
          </div>
          <p className="mt-1 text-sm text-slate-800">{dec.whyItHappened}</p>
        </div>
        <div>
          <div className="text-xs font-bold uppercase tracking-wide text-blue-800">
            Decision &amp; Required Action
          </div>
          <p className="mt-1 text-sm font-semibold text-slate-900">
            {dec.whatMustBeDone}
          </p>
        </div>
        <div>
          <div className="text-xs font-bold uppercase tracking-wide text-emerald-800">
            Expected Outcome
          </div>
          <p className="mt-1 text-sm text-emerald-900">{dec.expectedResult}</p>
        </div>
        <div className="rounded-md border border-slate-200 bg-slate-50 p-3 text-[11px] space-y-1 text-slate-700">
          <div><span className="font-bold text-slate-900">Data Used:</span> {dec.trustAudit.dataUsed}</div>
          <div><span className="font-bold text-slate-900">Rule:</span> {dec.trustAudit.ruleTriggered}</div>
          <div><span className="font-bold text-slate-900">Math:</span> {dec.trustAudit.calculation}</div>
        </div>
      </div>

      {/* Operational Playbook Preview */}
      <div className="lg:col-span-6 rounded-lg border border-slate-200 bg-slate-50 p-4">
        <div className="flex items-center justify-between">
          <div className="text-xs font-bold text-slate-900">{dec.playbook.title}</div>
          <span className="text-[11px] text-slate-500">
            Est. {dec.playbook.estimatedTimeLabel}
          </span>
        </div>
        <ol className="mt-2.5 space-y-1.5 text-xs text-slate-700">
          {dec.playbook.steps.map((s) => (
            <li key={s.stepNumber}>
              <span className="font-semibold text-slate-900">Step {s.stepNumber}:</span>{' '}
              {s.instruction}
            </li>
          ))}
        </ol>
        <div className="mt-3 border-t border-slate-200 pt-2.5 flex items-center justify-between gap-3">
          <span className="text-[11px] font-medium text-emerald-800">
            Expected: {dec.playbook.expectedOutcome}
          </span>
          {task && (
            <button
              type="button"
              onClick={() => onOpenResolution(task)}
              className="rounded-md bg-blue-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-800 whitespace-nowrap"
            >
              Execute in Resolution Center
            </button>
          )}
        </div>
      </div>
    </div>
  </article>
);

interface VirtualChannelDecisionRowData {
  decisions: ExecutionDecision[];
  tasksByDecisionId: Map<string, ExecutionTask>;
  currency: CurrencyCode;
  onOpenResolution: (task: ExecutionTask) => void;
}

const VirtualChannelDecisionRow = ({
  ariaAttributes,
  index,
  style,
  decisions,
  tasksByDecisionId,
  currency,
  onOpenResolution,
}: RowComponentProps<VirtualChannelDecisionRowData>) => {
  const dec = decisions[index];
  if (!dec) return null;
  return (
    <div {...ariaAttributes} style={style} className="pb-4">
      <ChannelDecisionCard
        dec={dec}
        task={tasksByDecisionId.get(dec.id)}
        currency={currency}
        onOpenResolution={onOpenResolution}
      />
    </div>
  );
};

export const MarketplaceCommandCenter: React.FC<MarketplaceCommandCenterProps> = ({
  snapshot,
  selectedChannel,
  onSelectChannel,
  onOpenResolution,
  onNavigateUpload,
}) => {
  const [selectedFocus, setSelectedFocus] = useState<string>('all');

  const meta = MARKETPLACE_COMMAND_CENTERS[selectedChannel];
  const channelDecisions = useMemo(
    () => snapshot.decisions.filter((d) => d.channel === selectedChannel),
    [snapshot.decisions, selectedChannel],
  );
  const channelTasksByDecisionId = useMemo(() => {
    const map = new Map<string, ExecutionTask>();
    for (const t of snapshot.tasks) {
      if (t.platform === selectedChannel) {
        map.set(t.decisionId, t);
      }
    }
    return map;
  }, [snapshot.tasks, selectedChannel]);
  const channelLearned = useMemo(
    () =>
      snapshot.learningHistory.filter(
        (l) => l.marketplace === selectedChannel && l.status !== 'superseded',
      ),
    [snapshot.learningHistory, selectedChannel],
  );

  const channelStat = snapshot.marketplaceStats.find((ms) => ms.channel === selectedChannel);
  const channelRisk = channelStat?.revenueAtRisk ?? 0;
  const channelRecoverable = channelStat?.recoverableRevenue ?? 0;
  const channelRecovered = channelLearned.reduce((s, l) => s + l.recoveredRevenue, 0);

  const filteredDecisions = useMemo(() => {
    if (selectedFocus === 'all') return channelDecisions;
    const f = selectedFocus.toLowerCase();
    return channelDecisions.filter((d) => {
      const hay = `${d.category} ${d.issue} ${d.whyItHappened} ${d.whatMustBeDone}`.toLowerCase();
      if (f.includes('inventory') || f.includes('fba') || f.includes('availab')) {
        return (
          d.category === 'stockout' ||
          d.category === 'dead_stock' ||
          d.category === 'aged_storage' ||
          d.category === 'inter_channel_transfer' ||
          hay.includes('stock')
        );
      }
      if (f.includes('buyability') || f.includes('offer')) {
        return d.category === 'buyability' || hay.includes('buyab');
      }
      if (f.includes('buy box') || f.includes('pric')) {
        return d.category === 'buy_box' || d.category === 'pricing' || hay.includes('pric');
      }
      if (f.includes('content') || f.includes('suppress') || f.includes('collection') || f.includes('growth')) {
        return d.category === 'listing_quality' || hay.includes('suppress') || hay.includes('collection');
      }
      if (f.includes('compliance') || f.includes('attribute')) {
        return d.category === 'category_compliance' || hay.includes('attribute');
      }
      if (f.includes('dead')) {
        return d.category === 'dead_stock' || d.category === 'aged_storage';
      }
      if (f.includes('review')) {
        return d.category === 'returns' || d.category === 'review_health' || hay.includes('review') || hay.includes('return');
      }
      if (f.includes('order')) {
        return d.category === 'sla_breach' || hay.includes('dispatch') || hay.includes('sla');
      }
      return true;
    });
  }, [channelDecisions, selectedFocus]);

  const dynamicRowHeight = useDynamicRowHeight({
    defaultRowHeight: 380,
    key: `${selectedChannel}-${selectedFocus}-${filteredDecisions.length}`,
  });

  const virtualRowProps = useMemo<VirtualChannelDecisionRowData>(
    () => ({
      decisions: filteredDecisions,
      tasksByDecisionId: channelTasksByDecisionId,
      currency: snapshot.currency,
      onOpenResolution,
    }),
    [filteredDecisions, channelTasksByDecisionId, snapshot.currency, onOpenResolution],
  );

  return (
    <div className="space-y-6">
      {/* Marketplace Switcher Bar */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-200 bg-white px-5 py-3.5">
        <div className="flex flex-wrap items-center gap-1.5">
          {CHANNEL_LIST.map((ch) => {
            const active = ch.id === selectedChannel;
            return (
              <button
                key={ch.id}
                type="button"
                onClick={() => {
                  onSelectChannel(ch.id);
                  setSelectedFocus('all');
                }}
                className={`rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                  active
                    ? 'bg-slate-900 text-white'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                {ch.shortName}
              </button>
            );
          })}
        </div>

        <button
          type="button"
          onClick={onNavigateUpload}
          className="rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 whitespace-nowrap"
        >
          Upload {meta.shortName} Data
        </button>
      </div>

      {/* Command Center Masthead */}
      <section className="rounded-xl border border-slate-200 bg-white p-6">
        <div className="flex flex-wrap items-start justify-between gap-6">
          <div>
            <div className="text-xs font-semibold text-slate-500">
              {meta.region} · {meta.protocol}
            </div>
            <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900">
              {meta.commandCenterTitle}
            </h1>
            <p className="mt-1 text-sm text-slate-600">
              {meta.specialistRole} — Focus: {meta.focusAreas.join(' · ')}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-6 tabular-nums">
            <div>
              <div className="text-xs text-slate-500">Revenue At Risk</div>
              <div className="text-xl font-bold text-red-700">
                {formatMoney(channelRisk, snapshot.currency)}
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-500">Recoverable</div>
              <div className="text-xl font-bold text-blue-800">
                {formatMoney(channelRecoverable, snapshot.currency)}
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-500">Recovered (History)</div>
              <div className="text-xl font-bold text-emerald-700">
                {formatMoney(channelRecovered, snapshot.currency)}
              </div>
            </div>
          </div>
        </div>

        {/* Channel Focus Area Filter Buttons */}
        <div className="mt-5 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-4">
          <button
            type="button"
            onClick={() => setSelectedFocus('all')}
            className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
              selectedFocus === 'all'
                ? 'bg-blue-700 text-white'
                : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
            }`}
          >
            All {meta.shortName} Focus Areas ({channelDecisions.length})
          </button>
          {meta.focusAreas.map((area) => (
            <button
              key={area}
              type="button"
              onClick={() => setSelectedFocus(area)}
              className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                selectedFocus === area
                  ? 'bg-blue-700 text-white'
                  : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
              }`}
            >
              {area}
            </button>
          ))}
        </div>
      </section>

      {/* Channel Data Readiness & Available vs Blocked Analyses */}
      {(() => {
        const dc = snapshot.dataCenters.find((d) => d.channel === selectedChannel);
        if (!dc) return null;
        return (
          <section className="rounded-xl border border-slate-200 bg-white p-5">
            <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-100 pb-3.5">
              <div>
                <h2 className="text-sm font-bold text-slate-900">
                  {meta.shortName} Data Readiness &amp; Active Diagnostics
                </h2>
                <p className="mt-0.5 text-xs text-slate-500">
                  {dc.missingRequiredFiles.length === 0
                    ? `All ${dc.totalSlotsCount} required exports uploaded (${dc.readinessScore}% readiness).`
                    : `Missing required files: ${dc.missingRequiredFiles.join(', ')} (${dc.readinessScore}% readiness).`}
                </p>
              </div>
              <button
                type="button"
                onClick={onNavigateUpload}
                className="rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-blue-700 hover:bg-slate-50 whitespace-nowrap"
              >
                Manage {meta.shortName} Data Center
              </button>
            </div>

            <div className="mt-3.5 grid grid-cols-1 gap-3 md:grid-cols-3">
              {dc.analyses.map((a) => (
                <div
                  key={a.id}
                  className={`rounded-lg border p-3.5 text-xs ${
                    a.status === 'available'
                      ? 'border-slate-200 bg-slate-50'
                      : 'border-red-200 bg-red-50/50'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-slate-900">{a.title}</span>
                    <span
                      className={`font-bold uppercase ${
                        a.status === 'available' ? 'text-emerald-700' : 'text-red-700'
                      }`}
                    >
                      {a.status === 'available' ? 'Available' : 'Blocked'}
                    </span>
                  </div>
                  <div className="mt-1 text-[11px] text-slate-600">
                    {a.status === 'available'
                      ? `Powered by ${a.requiredFileLabels.join(' + ')}`
                      : a.blockedReason}
                  </div>
                </div>
              ))}
            </div>
          </section>
        );
      })()}

      {/* Channel Decisions & Playbooks */}
      {filteredDecisions.length === 0 ? (() => {
        const channelDc = snapshot.dataCenters.find((d) => d.channel === selectedChannel);
        const channelHasNoUploads = !channelDc || channelDc.uploadedCount === 0;
        return (
          <div className="rounded-xl border border-slate-200 bg-white px-6 py-12 text-center">
            <CheckCircle2
              className={`mx-auto h-8 w-8 ${channelHasNoUploads ? 'text-blue-700' : 'text-emerald-600'}`}
            />
            <h3 className="mt-3 text-base font-semibold text-slate-900">
              {channelHasNoUploads && channelDecisions.length === 0
                ? `No ${meta.shortName} exports uploaded yet`
                : `No open execution blockers in ${selectedFocus === 'all' ? meta.name : selectedFocus}`}
            </h3>
            <p className="mt-1 text-xs text-slate-500">
              {channelHasNoUploads && channelDecisions.length === 0
                ? `Upload ${meta.shortName} CSV or JSON exports in Data Centers to activate ${meta.shortName} diagnostics.`
                : `Switch focus area or upload missing ${meta.shortName} exports in Data Centers to unlock additional diagnostics.`}
            </p>
            {channelHasNoUploads && channelDecisions.length === 0 && (
              <button
                type="button"
                onClick={onNavigateUpload}
                className="mt-4 rounded-lg bg-blue-700 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-800"
              >
                Upload {meta.shortName} Exports
              </button>
            )}
          </div>
        );
      })() : filteredDecisions.length > VIRTUALIZE_THRESHOLD ? (
        <List
          rowComponent={VirtualChannelDecisionRow}
          rowCount={filteredDecisions.length}
          rowHeight={dynamicRowHeight}
          rowProps={virtualRowProps}
          defaultHeight={720}
          overscanCount={4}
          style={{ height: 720 }}
        />
      ) : (
        <div className="space-y-4">
          {filteredDecisions.map((dec) => (
            <ChannelDecisionCard
              key={dec.id}
              dec={dec}
              task={channelTasksByDecisionId.get(dec.id)}
              currency={snapshot.currency}
              onOpenResolution={onOpenResolution}
            />
          ))}
        </div>
      )}
    </div>
  );
};

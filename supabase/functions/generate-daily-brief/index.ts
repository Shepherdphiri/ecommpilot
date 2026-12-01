import { corsHeaders, handleCorsPreflight } from '../_shared/cors.ts';
import {
  completeWorkspacePoint,
  requireWorkspaceAuth,
  reserveWorkspacePoint,
  refundWorkspacePoint,
  ResponseError,
} from '../_shared/supabase.ts';
import { buildWarRoomSnapshotFromDb } from '../_shared/warRoomBuilder.ts';

const VALID_PACKS = ['all', 'Inventory Manager', 'Content Manager', 'Marketplace Manager', 'Executive'] as const;

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

Deno.serve(async (req: Request) => {
  const preflight = handleCorsPreflight(req);
  if (preflight) return preflight;

  let pointReservation: {
    adminClient: Awaited<ReturnType<typeof requireWorkspaceAuth>>['adminClient'];
    id: string;
  } | null = null;
  try {
    const body = await req.json();
    const workspaceId = String(body.workspaceId ?? '');
    const rolePack = (VALID_PACKS.includes(body.rolePack) ? body.rolePack : 'all') as string;
    const recipientEmail =
      typeof body.recipientEmail === 'string' && body.recipientEmail.trim()
        ? body.recipientEmail.trim().slice(0, 254)
        : undefined;

    const auth = await requireWorkspaceAuth(req, workspaceId);
    pointReservation = {
      adminClient: auth.adminClient,
      id: await reserveWorkspacePoint(
        auth.adminClient,
        auth.workspaceId,
        auth.userId,
        'daily_brief',
      ),
    };
    const snapshot = await buildWarRoomSnapshotFromDb(auth.adminClient, auth.workspaceId);

    const scopedDecisions =
      rolePack === 'all' || rolePack === 'Executive'
        ? snapshot.decisions
        : snapshot.decisions.filter((d) => {
            if (rolePack === 'Marketplace Manager') {
              return (
                d.whoShouldDoIt === 'Marketplace Manager' ||
                d.whoShouldDoIt === 'Vendor Operations Manager' ||
                d.whoShouldDoIt === 'Ecommerce Manager'
              );
            }
            return d.whoShouldDoIt === rolePack;
          });

    const totalRecoverable = scopedDecisions.reduce((s, d) => s + d.estimatedRecoverableMargin, 0);
    const subject =
      rolePack === 'Executive'
        ? `[EcomPilot Executive Pack] ${snapshot.currency} ${snapshot.netMarginRisk14d.toLocaleString()} 14d Margin Risk · ${snapshot.currency} ${snapshot.revenueRecoverable.toLocaleString()} Recoverable`
        : `[EcomPilot ${rolePack === 'all' ? 'Daily Ops Brief' : rolePack}] ${scopedDecisions.length} Priority Actions · ${snapshot.currency} ${totalRecoverable.toLocaleString()} Recoverable`;

    const decisionRowsHtml = scopedDecisions
      .slice(0, 15)
      .map(
        (d) =>
          `<tr>
            <td style="padding:8px;border-bottom:1px solid #e2e8f0;"><strong>${escapeHtml(d.severity.toUpperCase())}</strong></td>
            <td style="padding:8px;border-bottom:1px solid #e2e8f0;">${escapeHtml(d.issue)} — ${escapeHtml(d.productTitle)} (${escapeHtml(d.sku)})</td>
            <td style="padding:8px;border-bottom:1px solid #e2e8f0;">${escapeHtml(d.whatMustBeDone)}</td>
            <td style="padding:8px;border-bottom:1px solid #e2e8f0;text-align:right;">${escapeHtml(snapshot.currency)} ${d.estimatedRecoverableMargin.toLocaleString()}</td>
          </tr>`,
      )
      .join('');

    const htmlBody = `
      <div style="font-family:Jost,Arial,sans-serif;color:#0f172a;max-width:760px;">
        <h2 style="margin:0 0 8px;">${escapeHtml(snapshot.merchantName)} — ${escapeHtml(rolePack)} Daily Brief</h2>
        <p style="margin:0 0 16px;color:#475569;font-size:13px;">
          14d Revenue At Risk: <strong>${escapeHtml(snapshot.currency)} ${snapshot.revenueAtRisk.toLocaleString()}</strong> |
          14d Net Margin Risk: <strong>${escapeHtml(snapshot.currency)} ${snapshot.netMarginRisk14d.toLocaleString()}</strong> |
          Recoverable Margin: <strong>${escapeHtml(snapshot.currency)} ${snapshot.revenueRecoverable.toLocaleString()}</strong>
        </p>
        <table style="width:100%;border-collapse:collapse;font-size:12px;">
          <thead>
            <tr style="background:#f8fafc;text-align:left;">
              <th style="padding:8px;border-bottom:1px solid #cbd5e1;">Severity</th>
              <th style="padding:8px;border-bottom:1px solid #cbd5e1;">Issue &amp; SKU</th>
              <th style="padding:8px;border-bottom:1px solid #cbd5e1;">Required Action</th>
              <th style="padding:8px;border-bottom:1px solid #cbd5e1;text-align:right;">14d Recoverable</th>
            </tr>
          </thead>
          <tbody>${decisionRowsHtml || '<tr><td colspan="4" style="padding:12px;color:#64748b;">No open actions in this role pack.</td></tr>'}</tbody>
        </table>
      </div>
    `.trim();

    const summaryPayload = {
      recipientEmail: recipientEmail ?? auth.email,
      revenueAtRisk: snapshot.revenueAtRisk,
      netMarginRisk14d: snapshot.netMarginRisk14d,
      revenueRecoverable: snapshot.revenueRecoverable,
      actionsCount: scopedDecisions.length,
      rolePack,
    };

    const { data: savedBrief, error: briefErr } = await auth.adminClient
      .from('daily_briefs')
      .insert({
        workspace_id: auth.workspaceId,
        brief_date: snapshot.todayDate,
        role_pack: rolePack,
        subject,
        summary_payload: summaryPayload,
        html_body: htmlBody,
        created_by: auth.userId,
      })
      .select('id, created_at')
      .single();

    if (briefErr) throw briefErr;

    await completeWorkspacePoint(auth.adminClient, pointReservation.id);
    pointReservation = null;
    return new Response(
      JSON.stringify({
        ok: true,
        briefId: savedBrief.id,
        createdAt: savedBrief.created_at,
        subject,
        htmlBody,
        summaryPayload,
      }),
      { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
    );
  } catch (err) {
    let responseMessage = err instanceof Error ? err.message : 'Failed to generate daily brief.';
    let status = err instanceof ResponseError ? err.status : 500;
    if (pointReservation) {
      try {
        await refundWorkspacePoint(pointReservation.adminClient, pointReservation.id, responseMessage);
      } catch (refundError) {
        responseMessage += ` Point refund failed: ${refundError instanceof Error ? refundError.message : 'unknown error'}.`;
        status = 500;
      }
    }
    return new Response(
      JSON.stringify({ error: responseMessage }),
      { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
    );
  }
});

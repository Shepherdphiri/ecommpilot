import { corsHeaders, handleCorsPreflight } from '../_shared/cors.ts';
import {
  completeWorkspacePoint,
  isSafeWorkspaceStoragePath,
  requireWorkspaceAuth,
  reserveWorkspacePoint,
  refundWorkspacePoint,
  ResponseError,
} from '../_shared/supabase.ts';
import { buildWarRoomSnapshotFromDb } from '../_shared/warRoomBuilder.ts';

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
    const rolePack = String(body.rolePack ?? 'all');
    const reportType = ['executive_pdf', 'operations_brief', 'marketplace_audit', 'director_advisory'].includes(body.reportType)
      ? String(body.reportType)
      : 'executive_pdf';

    const auth = await requireWorkspaceAuth(req, workspaceId);
    pointReservation = {
      adminClient: auth.adminClient,
      id: await reserveWorkspacePoint(
        auth.adminClient,
        auth.workspaceId,
        auth.userId,
        'pdf_report',
      ),
    };
    const snapshot = await buildWarRoomSnapshotFromDb(auth.adminClient, auth.workspaceId);

    const scopedDecisions =
      rolePack === 'all' || rolePack === 'Executive'
        ? snapshot.decisions
        : snapshot.decisions.filter((d) =>
            rolePack === 'Marketplace Manager'
              ? ['Marketplace Manager', 'Vendor Operations Manager', 'Ecommerce Manager'].includes(d.whoShouldDoIt)
              : d.whoShouldDoIt === rolePack,
          );

    const rowsHtml = scopedDecisions
      .map(
        (d, i) => `
          <tr>
            <td style="padding:8px;border:1px solid #cbd5e1;">${i + 1} (${escapeHtml(d.severity.toUpperCase())})</td>
            <td style="padding:8px;border:1px solid #cbd5e1;"><strong>${escapeHtml(d.issue)}</strong><br/>${escapeHtml(d.productTitle)} (${escapeHtml(d.sku)})</td>
            <td style="padding:8px;border:1px solid #cbd5e1;">${escapeHtml(d.whatMustBeDone)}</td>
            <td style="padding:8px;border:1px solid #cbd5e1;">${escapeHtml(d.whoShouldDoIt)}<br/>Due ${escapeHtml(d.whenItShouldBeDone)}</td>
            <td style="padding:8px;border:1px solid #cbd5e1;text-align:right;">${escapeHtml(snapshot.currency)} ${d.estimatedNetMarginRisk14d.toLocaleString()} / ${escapeHtml(snapshot.currency)} ${d.estimatedRecoverableMargin.toLocaleString()}</td>
          </tr>`,
      )
      .join('');

    const htmlDocument = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(snapshot.merchantName)} — EcomPilot Execution Packet</title>
  <style>
    body { font-family: 'Jost', Arial, sans-serif; color: #0f172a; margin: 32px; }
    h1 { margin: 0 0 4px; font-size: 22px; }
    table { width: 100%; border-collapse: collapse; margin-top: 16px; font-size: 12px; }
    .kpis { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; border: 1px solid #cbd5e1; padding: 12px; margin-top: 16px; }
    .label { font-size: 11px; color: #64748b; }
    .val { font-size: 16px; font-weight: 700; margin-top: 4px; }
  </style>
</head>
<body>
  <header style="border-bottom:2px solid #0f172a;padding-bottom:12px;">
    <div style="font-size:11px;letter-spacing:0.06em;color:#64748b;">ECOMPILOT · ${escapeHtml(rolePack.toUpperCase())}</div>
    <h1>${escapeHtml(snapshot.merchantName)}</h1>
    <div style="font-size:12px;color:#475569;">Generated ${escapeHtml(snapshot.generatedAt)} · Ops Score ${snapshot.operationalPerformanceScore}/100</div>
  </header>
  <section class="kpis">
    <div><div class="label">14d Revenue At Risk</div><div class="val">${escapeHtml(snapshot.currency)} ${snapshot.revenueAtRisk.toLocaleString()}</div></div>
    <div><div class="label">14d Net Margin Risk</div><div class="val" style="color:#b91c1c;">${escapeHtml(snapshot.currency)} ${snapshot.netMarginRisk14d.toLocaleString()}</div></div>
    <div><div class="label">Recoverable Margin (14d)</div><div class="val" style="color:#1e40af;">${escapeHtml(snapshot.currency)} ${snapshot.revenueRecoverable.toLocaleString()}</div></div>
  </section>
  <table>
    <thead>
      <tr style="background:#f1f5f9;text-align:left;">
        <th style="padding:8px;border:1px solid #cbd5e1;">#</th>
        <th style="padding:8px;border:1px solid #cbd5e1;">Issue &amp; SKU</th>
        <th style="padding:8px;border:1px solid #cbd5e1;">Required Action</th>
        <th style="padding:8px;border:1px solid #cbd5e1;">Owner &amp; Due</th>
        <th style="padding:8px;border:1px solid #cbd5e1;text-align:right;">Margin Risk / Rec.</th>
      </tr>
    </thead>
    <tbody>${rowsHtml || '<tr><td colspan="5" style="padding:12px;border:1px solid #cbd5e1;color:#64748b;">No open actions.</td></tr>'}</tbody>
  </table>
</body>
</html>`;

    const safePack = rolePack.toLowerCase().replace(/[^a-z0-9_-]/g, '_');
    const storagePath = `${auth.workspaceId}/reports/${Date.now()}_${safePack}.html`;
    if (!isSafeWorkspaceStoragePath(auth.workspaceId, storagePath)) {
      throw new ResponseError('Invalid report storage path.', 400);
    }

    const fileBytes = new TextEncoder().encode(htmlDocument);

    const { error: uploadErr } = await auth.adminClient.storage
      .from('generated-reports')
      .upload(storagePath, fileBytes, { contentType: 'text/html;charset=utf-8', upsert: true });

    if (uploadErr) throw uploadErr;

    const { data: reportRow, error: insErr } = await auth.adminClient
      .from('reports')
      .insert({
        workspace_id: auth.workspaceId,
        report_type: reportType,
        role_pack: rolePack,
        title: `${snapshot.merchantName} — ${rolePack} Execution Packet (${snapshot.todayDate})`,
        storage_bucket: 'generated-reports',
        storage_path: storagePath,
        summary_metrics: {
          revenueAtRisk: snapshot.revenueAtRisk,
          netMarginRisk14d: snapshot.netMarginRisk14d,
          revenueRecoverable: snapshot.revenueRecoverable,
          actionsCount: scopedDecisions.length,
        },
        created_by: auth.userId,
      })
      .select('id, created_at')
      .single();

    if (insErr) throw insErr;

    const { data: signed } = await auth.adminClient.storage
      .from('generated-reports')
      .createSignedUrl(storagePath, 3600);

    await completeWorkspacePoint(auth.adminClient, pointReservation.id);
    pointReservation = null;
    return new Response(
      JSON.stringify({
        ok: true,
        reportId: reportRow.id,
        storagePath,
        signedUrl: signed?.signedUrl ?? null,
        createdAt: reportRow.created_at,
      }),
      { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
    );
  } catch (err) {
    let responseMessage = err instanceof Error ? err.message : 'Failed to generate report artifact.';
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

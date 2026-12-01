import { GoogleGenAI, Type } from 'npm:@google/genai@1.30.0';
import { corsHeaders, handleCorsPreflight } from '../_shared/cors.ts';
import {
  completeWorkspacePoint,
  requireWorkspaceAuth,
  reserveWorkspacePoint,
  refundWorkspacePoint,
  ResponseError,
} from '../_shared/supabase.ts';

const CURRENCY_SYMBOLS: Record<string, string> = {
  ZAR: 'R',
  USD: '$',
  EUR: '€',
  GBP: '£',
};

function fmtMoney(amount: number, currency: string): string {
  const sym = CURRENCY_SYMBOLS[currency] ?? `${currency} `;
  return `${sym}${Math.round(amount).toLocaleString()}`;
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
    const question = String(body.question ?? 'What should I focus on today?')
      .trim()
      .slice(0, 500);

    if (!question) {
      throw new ResponseError('Question cannot be empty.', 400);
    }

    const auth = await requireWorkspaceAuth(req, workspaceId);
    pointReservation = {
      adminClient: auth.adminClient,
      id: await reserveWorkspacePoint(
        auth.adminClient,
        auth.workspaceId,
        auth.userId,
        'operations_director',
      ),
    };

    // Execute workspace-wide SQL aggregate RPC so 1,000 - 10,000+ SKU workspaces never silently truncate
    const { data: summary, error: rpcErr } = await auth.userClient.rpc(
      'get_workspace_director_summary',
      { p_workspace_id: auth.workspaceId },
    );

    if (rpcErr) {
      console.error('Operations Director summary RPC failed', {
        code: rpcErr.code,
        message: rpcErr.message,
        details: rpcErr.details,
        hint: rpcErr.hint,
      });
      throw new ResponseError(
        'The Operations Director could not load live workspace metrics. Please try again or contact Support.',
        503,
      );
    }
    const agg = (summary ?? {}) as {
      workspaceName?: string;
      currency?: string;
      totalChannelSkus?: number;
      revenueAtRisk14d?: number;
      netMarginRisk14d?: number;
      recoverableMargin14d?: number;
      openIssuesCount?: number;
      criticalIssuesCount?: number;
      openTasksCount?: number;
      overdueTasksCount?: number;
      verifiedRecoveredThisMonth?: number;
      channelBreakdown?: Array<Record<string, unknown>>;
      topDecisions?: Array<{
        decisionId: string;
        taskId?: string;
        channel: string;
        sku: string;
        productTitle: string;
        issue: string;
        severity: string;
        ownerRole: string;
        recommendedAction: string;
        recoverableMargin14d: number;
      }>;
      topTasks?: Array<Record<string, unknown>>;
    };

    const currency = String(agg.currency ?? 'ZAR');
    const topDecisions = agg.topDecisions ?? [];
    const total14dMarginRisk = Number(agg.netMarginRisk14d ?? 0);
    const total14dRecMargin = Number(agg.recoverableMargin14d ?? 0);
    const openIssuesCount = Number(agg.openIssuesCount ?? 0);
    const openTasksCount = Number(agg.openTasksCount ?? 0);
    const totalChannelSkus = Number(agg.totalChannelSkus ?? 0);

    const buildDeterministicLiveAnswer = (degradedReason?: string) => {
      const topRecs = topDecisions.slice(0, 4);
      return {
        question,
        headlineDecision:
          topRecs.length > 0
            ? `${topRecs[0].recommendedAction} (${topRecs[0].channel} · ${topRecs[0].sku})`
            : 'No open critical decisions found in workspace database.',
        directAnswer:
          topRecs.length > 0
            ? `Across ${totalChannelSkus} live channel SKUs in ${agg.workspaceName ?? 'your workspace'}, Supabase tracks ${openIssuesCount} open issues (${Number(agg.criticalIssuesCount ?? 0)} critical) and ${openTasksCount} open tasks representing ${fmtMoney(total14dMarginRisk, currency)} in 14d net margin risk and ${fmtMoney(total14dRecMargin, currency)} in recoverable margin. Verified recovery this month totals ${fmtMoney(Number(agg.verifiedRecoveredThisMonth ?? 0), currency)}.`
            : `Your workspace (${agg.workspaceName ?? 'Merchant'}) has zero open critical alerts across ${totalChannelSkus} channel SKUs. Upload fresh marketplace exports in Data Centers to run diagnostics.`,
        actionPlan: topRecs.map((r, idx) => ({
          step: idx + 1,
          marketplace: r.channel,
          action: r.recommendedAction,
          owner: r.ownerRole,
          expectedRecovery: fmtMoney(Number(r.recoverableMargin14d ?? 0), currency),
        })),
        generatedAt: new Date().toISOString(),
        sourceMode: 'deterministic' as const,
        degradedMode: true,
        degradedReason: degradedReason ?? 'AI synthesis unavailable; serving live deterministic SQL summary.',
      };
    };

    const { data: apiKey, error: apiKeyError } = await auth.adminClient.rpc(
      'get_operations_director_gemini_api_key',
    );
    if (apiKeyError) {
      console.error('Operations Director API key lookup failed', {
        code: apiKeyError.code,
        message: apiKeyError.message,
      });
      throw new ResponseError(
        'The Operations Director AI configuration is unavailable. Please contact the platform owner.',
        503,
      );
    }
    if (!apiKey) {
      await completeWorkspacePoint(auth.adminClient, pointReservation.id);
      pointReservation = null;
      return new Response(
        JSON.stringify({
          ok: true,
          answer: buildDeterministicLiveAnswer('Gemini API key is not configured in Platform Owner Settings; serving live SQL aggregate summary.'),
        }),
        { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
      );
    }

    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
    let answer: Record<string, unknown> = buildDeterministicLiveAnswer();

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 12000);
    try {
      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: [
          'You are the Head of Ecommerce Operations Director for EcomPilot AI.',
          `Reporting currency is ${currency}. Format all amounts strictly in ${currency}.`,
          'Base your answer STRICTLY on the live workspace PostgreSQL aggregate metrics below. Never invent SKUs or numbers.',
          `Live Database Summary:\n${JSON.stringify(agg)}`,
          `Merchant Question: ${question}`,
        ].join('\n\n'),
        config: {
          abortSignal: controller.signal,
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              headlineDecision: { type: Type.STRING },
              directAnswer: { type: Type.STRING },
              actionPlan: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    step: { type: Type.INTEGER },
                    marketplace: { type: Type.STRING },
                    action: { type: Type.STRING },
                    owner: { type: Type.STRING },
                    expectedRecovery: { type: Type.STRING },
                  },
                  required: ['step', 'marketplace', 'action', 'owner', 'expectedRecovery'],
                },
              },
            },
            required: ['headlineDecision', 'directAnswer', 'actionPlan'],
          },
        },
      });

      const parsed = JSON.parse(response.text || '{}');
      answer = {
        question,
        headlineDecision: parsed.headlineDecision || answer.headlineDecision,
        directAnswer: parsed.directAnswer || answer.directAnswer,
        actionPlan: Array.isArray(parsed.actionPlan) && parsed.actionPlan.length > 0
          ? parsed.actionPlan
          : answer.actionPlan,
        generatedAt: new Date().toISOString(),
        sourceMode: 'ai',
        degradedMode: false,
      };
    } catch (aiErr) {
      const msg = aiErr instanceof Error ? aiErr.message : String(aiErr);
      console.warn('Operations Director Gemini fallback triggered:', msg);
      answer = buildDeterministicLiveAnswer(`AI response timed out or failed (${msg}); serving live deterministic SQL summary.`);
    } finally {
      clearTimeout(timeoutId);
    }

    await completeWorkspacePoint(auth.adminClient, pointReservation.id);
    pointReservation = null;
    return new Response(JSON.stringify({ ok: true, answer }), {
      status: 200,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  } catch (err) {
    let responseMessage = err instanceof Error ? err.message : 'Operations Director failed.';
    let status = err instanceof ResponseError ? err.status : 500;
    if (status >= 500 && !(err instanceof ResponseError)) {
      console.error('Operations Director request failed', err);
      responseMessage = 'The Operations Director could not complete this request. Please try again or contact Support.';
    }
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

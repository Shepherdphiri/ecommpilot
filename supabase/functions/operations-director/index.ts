import { GoogleGenAI, Type } from 'npm:@google/genai@1.30.0';
import { corsHeaders, handleCorsPreflight } from '../_shared/cors.ts';
import { requireWorkspaceAuth, ResponseError } from '../_shared/supabase.ts';

Deno.serve(async (req: Request) => {
  const preflight = handleCorsPreflight(req);
  if (preflight) return preflight;

  try {
    const body = await req.json();
    const workspaceId = String(body.workspaceId ?? '');
    const question = String(body.question ?? 'What should I focus on today?').trim();

    const auth = await requireWorkspaceAuth(req, workspaceId);

    // Query live Supabase PostgreSQL tables exclusively (never local demo data)
    const [
      wsRes,
      productsRes,
      channelsRes,
      inventoryRes,
      ordersRes,
      issuesRes,
      tasksRes,
      recsRes,
    ] = await Promise.all([
      auth.adminClient.from('workspaces').select('name, default_currency').eq('id', workspaceId).single(),
      auth.adminClient.from('products').select('id, master_sku, title, category').eq('workspace_id', workspaceId).limit(100),
      auth.adminClient.from('product_channels').select('id, channel, channel_sku, selling_price, unit_cost, listing_status, buy_box_owned, return_rate_pct').eq('workspace_id', workspaceId).limit(100),
      auth.adminClient.from('inventory_snapshots').select('product_channel_id, available_inventory, days_cover, lead_time_days, daily_velocity, dispatch_sla_breach_pct').eq('workspace_id', workspaceId).eq('is_current', true).limit(100),
      auth.adminClient.from('orders').select('channel, order_status, gross_amount, sla_breached, ordered_at').eq('workspace_id', workspaceId).order('ordered_at', { ascending: false }).limit(50),
      auth.adminClient.from('issues').select('decision_key, channel, sku, product_title, category, severity, title, root_cause, status').eq('workspace_id', workspaceId).in('status', ['open', 'in_progress']).limit(40),
      auth.adminClient.from('tasks').select('task_code, channel, sku, product_title, priority, assigned_role, status, due_date').eq('workspace_id', workspaceId).neq('status', 'Resolved').neq('status', 'Cancelled').limit(40),
      auth.adminClient.from('recommendations').select('decision_key, channel, sku, recommended_action, expected_result, owner_role, estimated_revenue_at_risk_14d, estimated_net_margin_risk_14d, estimated_recoverable_margin_14d, confidence_score, lifecycle_status').eq('workspace_id', workspaceId).in('lifecycle_status', ['presented', 'accepted']).order('priority_score', { ascending: false }).limit(25),
    ]);

    if (wsRes.error) throw wsRes.error;
    if (productsRes.error) throw productsRes.error;
    if (channelsRes.error) throw channelsRes.error;
    if (inventoryRes.error) throw inventoryRes.error;
    if (ordersRes.error) throw ordersRes.error;
    if (issuesRes.error) throw issuesRes.error;
    if (tasksRes.error) throw tasksRes.error;
    if (recsRes.error) throw recsRes.error;

    const workspace = wsRes.data;
    const currency = workspace?.default_currency ?? 'ZAR';
    const recs = recsRes.data ?? [];
    const issues = issuesRes.data ?? [];
    const tasks = tasksRes.data ?? [];
    const channels = channelsRes.data ?? [];
    const inventory = inventoryRes.data ?? [];
    const orders = ordersRes.data ?? [];
    const products = productsRes.data ?? [];

    const total14dMarginRisk = recs.reduce((s, r) => s + Number(r.estimated_net_margin_risk_14d ?? 0), 0);
    const total14dRecMargin = recs.reduce((s, r) => s + Number(r.estimated_recoverable_margin_14d ?? 0), 0);

    const buildDeterministicLiveAnswer = () => {
      const topRecs = recs.slice(0, 4);
      return {
        question,
        headlineDecision:
          topRecs.length > 0
            ? `${topRecs[0].recommended_action} (${topRecs[0].channel} · ${topRecs[0].sku})`
            : 'No open critical decisions found in workspace database.',
        directAnswer:
          topRecs.length > 0
            ? `Across ${products.length} catalog SKUs (${channels.length} channel listings, ${inventory.length} active inventory snapshots, ${orders.length} recent orders), Supabase tracks ${issues.length} open issues and ${tasks.length} active tasks representing ${currency} ${Math.round(total14dMarginRisk).toLocaleString()} in 14d net margin risk and ${currency} ${Math.round(total14dRecMargin).toLocaleString()} in recoverable margin.`
            : `Your workspace (${workspace?.name ?? 'Merchant'}) has zero open critical alerts across ${products.length} SKUs. Upload fresh marketplace exports in Data Centers to run diagnostics.`,
        actionPlan: topRecs.map((r, idx) => ({
          step: idx + 1,
          marketplace: r.channel,
          action: r.recommended_action,
          owner: r.owner_role,
          expectedRecovery: `${currency} ${Math.round(Number(r.estimated_recoverable_margin_14d ?? 0)).toLocaleString()}`,
        })),
        generatedAt: new Date().toISOString(),
      };
    };

    const apiKey = Deno.env.get('GEMINI_API_KEY');
    if (!apiKey) {
      return new Response(
        JSON.stringify({ ok: true, answer: buildDeterministicLiveAnswer() }),
        { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
      );
    }

    const ai = new GoogleGenAI({ apiKey });
    const liveContext = {
      workspace: workspace?.name ?? 'Merchant',
      currency,
      counts: {
        products: products.length,
        productChannels: channels.length,
        inventorySnapshots: inventory.length,
        recentOrders: orders.length,
        openIssues: issues.length,
        openTasks: tasks.length,
      },
      total14dNetMarginRisk: Math.round(total14dMarginRisk),
      total14dRecoverableMargin: Math.round(total14dRecMargin),
      topRecommendations: recs.slice(0, 10),
      openIssues: issues.slice(0, 12),
      activeTasks: tasks.slice(0, 12),
    };

    let answer = buildDeterministicLiveAnswer();
    try {
      const response = await ai.models.generateContent({
        model: 'gemini-2.5-flash',
        contents: [
          'You are the Head of Ecommerce Operations Director for EcomPilot AI.',
          'Base your answer STRICTLY on the live Supabase PostgreSQL records below. Never invent SKUs or numbers.',
          `Live Database State:\n${JSON.stringify(liveContext)}`,
          `Merchant Question: ${question}`,
        ].join('\n\n'),
        config: {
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
      };
    } catch (aiErr) {
      console.warn('Operations Director Gemini fallback triggered:', aiErr instanceof Error ? aiErr.message : aiErr);
    }

    return new Response(JSON.stringify({ ok: true, answer }), {
      status: 200,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  } catch (err) {
    const status = err instanceof ResponseError ? err.status : 500;
    return new Response(
      JSON.stringify({ error: err instanceof Error ? err.message : 'Operations Director failed.' }),
      { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
    );
  }
});

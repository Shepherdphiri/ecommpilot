import { corsHeaders, handleCorsPreflight } from '../_shared/cors.ts';
import { ResponseError } from '../_shared/supabase.ts';
import { executeVerifiedMarketplaceUpload } from '../_shared/uploadProcessor.ts';

const ALLOWED_SLOTS = ['shopify_products', 'shopify_inventory', 'shopify_orders'] as const;

Deno.serve(async (req: Request) => {
  const preflight = handleCorsPreflight(req);
  if (preflight) return preflight;

  try {
    const { result } = await executeVerifiedMarketplaceUpload({
      req,
      allowedSlots: ALLOWED_SLOTS,
      resolveChannel: () => 'shopify',
    });

    return new Response(JSON.stringify({ ok: true, result, rebuildPending: true }), {
      status: 200,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  } catch (err) {
    const status = err instanceof ResponseError ? err.status : 500;
    return new Response(
      JSON.stringify({ error: err instanceof Error ? err.message : 'Shopify upload processing failed.' }),
      { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
    );
  }
});

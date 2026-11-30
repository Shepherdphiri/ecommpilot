import { corsHeaders, handleCorsPreflight } from '../_shared/cors.ts';
import { ResponseError } from '../_shared/supabase.ts';
import { executeVerifiedMarketplaceUpload, MarketplaceChannel } from '../_shared/uploadProcessor.ts';

const ALLOWED_SLOTS = [
  'amazon_listings',
  'amazon_orders',
  'amazon_fba_inventory',
  'amazon_pricing',
  'amazon_vendor_edi',
] as const;

Deno.serve(async (req: Request) => {
  const preflight = handleCorsPreflight(req);
  if (preflight) return preflight;

  try {
    const { result } = await executeVerifiedMarketplaceUpload({
      req,
      allowedSlots: ALLOWED_SLOTS,
      resolveChannel: (slotId): MarketplaceChannel =>
        slotId === 'amazon_vendor_edi' ? 'amazon_vendor' : 'amazon_sp',
    });

    return new Response(JSON.stringify({ ok: true, result, rebuildPending: true }), {
      status: 200,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  } catch (err) {
    const status = err instanceof ResponseError ? err.status : 500;
    return new Response(
      JSON.stringify({ error: err instanceof Error ? err.message : 'Amazon upload processing failed.' }),
      { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
    );
  }
});

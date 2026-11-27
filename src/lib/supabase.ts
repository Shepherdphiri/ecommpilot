import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { ChannelId, MarketplaceFeedSlotId } from '../engine/types.ts';

const supabaseUrl = (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.trim() || '';
const supabaseAnonKey = (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined)?.trim() || '';

let clientInstance: SupabaseClient | null = null;

export function isSupabaseConfigured(): boolean {
  return Boolean(supabaseUrl && supabaseAnonKey);
}

export function getSupabaseClient(): SupabaseClient {
  if (!isSupabaseConfigured()) {
    throw new Error('Supabase environment variables (VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY) are not configured.');
  }
  if (!clientInstance) {
    clientInstance = createClient(supabaseUrl, supabaseAnonKey, {
      auth: {
        autoRefreshToken: true,
        persistSession: true,
        detectSessionInUrl: true,
      },
    });
  }
  return clientInstance;
}

export const CHANNEL_STORAGE_BUCKETS: Record<ChannelId, string> = {
  shopify: 'shopify-uploads',
  takealot: 'takealot-uploads',
  amazon_sp: 'amazon-uploads',
  amazon_vendor: 'amazon-uploads',
  makro: 'makro-uploads',
  leroy_merlin: 'leroy-uploads',
};

export const CHANNEL_PROCESSOR_FUNCTIONS: Record<ChannelId, string> = {
  shopify: 'process-shopify-upload',
  takealot: 'process-takealot-upload',
  amazon_sp: 'process-amazon-upload',
  amazon_vendor: 'process-amazon-upload',
  makro: 'process-makro-upload',
  leroy_merlin: 'process-leroy-upload',
};

export const SLOT_TO_CHANNEL: Record<MarketplaceFeedSlotId, ChannelId> = {
  shopify_products: 'shopify',
  shopify_inventory: 'shopify',
  shopify_orders: 'shopify',
  takealot_offers: 'takealot',
  takealot_sales: 'takealot',
  takealot_inventory: 'takealot',
  amazon_listings: 'amazon_sp',
  amazon_orders: 'amazon_sp',
  amazon_fba_inventory: 'amazon_sp',
  amazon_pricing: 'amazon_sp',
  makro_products: 'makro',
  makro_inventory: 'makro',
  makro_orders: 'makro',
  leroy_products: 'leroy_merlin',
  leroy_inventory: 'leroy_merlin',
  leroy_orders: 'leroy_merlin',
  amazon_vendor_edi: 'amazon_vendor',
};

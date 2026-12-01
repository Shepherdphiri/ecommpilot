import { errorResponse, handleCorsPreflight, jsonResponse } from '../_shared/cors.ts';
import { getShopifyAccessToken, shopifyApiVersion } from '../_shared/shopify.ts';
import {
  completeWorkspacePoint,
  requireWorkspaceAuth,
  reserveWorkspacePoint,
  refundWorkspacePoint,
  ResponseError,
} from '../_shared/supabase.ts';

type ShopifyVariant = {
  id: string;
  sku: string | null;
  barcode: string | null;
  price: string;
  inventoryQuantity: number | null;
};

type ShopifyProduct = {
  id: string;
  title: string;
  vendor: string | null;
  productType: string | null;
  status: 'ACTIVE' | 'ARCHIVED' | 'DRAFT';
  variants: {
    edges: Array<{ cursor: string; node: ShopifyVariant }>;
    pageInfo: { hasNextPage: boolean; endCursor: string | null };
  };
};

type ShopifyGraphqlResponse<T> = {
  data?: T;
  errors?: Array<{ message: string; extensions?: { code?: string } }>;
};

const PRODUCT_PAGE_QUERY = `
  query Products($cursor: String) {
    products(first: 50, after: $cursor) {
      edges {
        cursor
        node {
          id
          title
          vendor
          productType
          status
          variants(first: 10) {
            edges {
              cursor
              node {
                id
                sku
                barcode
                price
                inventoryQuantity
              }
            }
            pageInfo { hasNextPage endCursor }
          }
        }
      }
      pageInfo { hasNextPage endCursor }
    }
  }
`;

const VARIANT_PAGE_QUERY = `
  query ProductVariants($id: ID!, $cursor: String) {
    product(id: $id) {
      variants(first: 250, after: $cursor) {
        edges {
          cursor
          node {
            id
            sku
            barcode
            price
            inventoryQuantity
          }
        }
        pageInfo { hasNextPage endCursor }
      }
    }
  }
`;

async function shopifyGraphql<T>(
  shop: string,
  accessToken: string,
  query: string,
  variables: Record<string, unknown>,
): Promise<T> {
  const endpoint = `https://${shop}/admin/api/${shopifyApiVersion()}/graphql.json`;
  for (let attempt = 0; attempt < 4; attempt++) {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Shopify-Access-Token': accessToken,
      },
      body: JSON.stringify({ query, variables }),
    });

    if (response.status === 429 || response.status === 503) {
      if (attempt === 3) throw new Error(`Shopify API is rate-limiting requests (HTTP ${response.status}).`);
      const retryAfterSeconds = Number(response.headers.get('Retry-After'));
      await new Promise((resolve) =>
        setTimeout(resolve, Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0
          ? retryAfterSeconds * 1000
          : 1000 * (attempt + 1)),
      );
      continue;
    }

    if (!response.ok) throw new Error(`Shopify API request failed with HTTP ${response.status}.`);
    const payload = (await response.json()) as ShopifyGraphqlResponse<T>;
    if (payload.errors?.length) {
      const throttled = payload.errors.some((item) => item.extensions?.code === 'THROTTLED');
      if (throttled && attempt < 3) {
        await new Promise((resolve) => setTimeout(resolve, 1000 * (attempt + 1)));
        continue;
      }
      throw new Error(`Shopify API returned an error: ${payload.errors.map((item) => item.message).join('; ')}`);
    }
    if (!payload.data) throw new Error('Shopify API response did not contain data.');
    return payload.data;
  }
  throw new Error('Shopify API retry limit reached.');
}

async function loadProducts(shop: string, accessToken: string): Promise<ShopifyProduct[]> {
  const allProducts: ShopifyProduct[] = [];
  let cursor: string | null = null;
  let hasNextPage = true;

  while (hasNextPage) {
    const data = await shopifyGraphql<{
      products: {
        edges: Array<{ cursor: string; node: ShopifyProduct }>;
        pageInfo: { hasNextPage: boolean; endCursor: string | null };
      };
    }>(shop, accessToken, PRODUCT_PAGE_QUERY, { cursor });

    for (const edge of data.products.edges) {
      const product = edge.node;
      let variants = [...product.variants.edges];
      let variantHasNextPage = product.variants.pageInfo.hasNextPage;
      let variantCursor = product.variants.pageInfo.endCursor;

      while (variantHasNextPage) {
        if (!variantCursor) throw new Error('Shopify returned an invalid variant pagination cursor.');
        const variantData = await shopifyGraphql<{
          product: {
            variants: {
              edges: Array<{ cursor: string; node: ShopifyVariant }>;
              pageInfo: { hasNextPage: boolean; endCursor: string | null };
            };
          } | null;
        }>(shop, accessToken, VARIANT_PAGE_QUERY, { id: product.id, cursor: variantCursor });

        if (!variantData.product) throw new Error('A Shopify product disappeared during sync.');
        variants = variants.concat(variantData.product.variants.edges);
        variantHasNextPage = variantData.product.variants.pageInfo.hasNextPage;
        variantCursor = variantData.product.variants.pageInfo.endCursor;
      }

      allProducts.push({
        ...product,
        variants: {
          edges: variants,
          pageInfo: { hasNextPage: false, endCursor: variantCursor },
        },
      });
    }

    hasNextPage = data.products.pageInfo.hasNextPage;
    cursor = data.products.pageInfo.endCursor;
    if (hasNextPage && !cursor) throw new Error('Shopify returned an invalid product pagination cursor.');
  }
  return allProducts;
}

Deno.serve(async (req: Request) => {
  const preflight = handleCorsPreflight(req);
  if (preflight) return preflight;
  if (req.method !== 'POST') return errorResponse('Method not allowed.', 405);

  let adminClient: Awaited<ReturnType<typeof requireWorkspaceAuth>>['adminClient'] | undefined;
  let syncRunId: string | undefined;
  let connectionId: string | undefined;
  let pointReservationId: string | undefined;

  try {
    const body = await req.json();
    if (typeof body.workspaceId !== 'string') {
      throw new ResponseError('workspaceId is required.', 400);
    }
    const auth = await requireWorkspaceAuth(req, body.workspaceId, [
      'Owner',
      'Admin',
      'Marketplace Manager',
    ]);
    adminClient = auth.adminClient;
    pointReservationId = await reserveWorkspacePoint(
      adminClient,
      auth.workspaceId,
      auth.userId,
      'marketplace_api_sync:shopify',
    );

    const { data: connection, error: connectionError } = await adminClient
      .from('marketplace_connections')
      .select('id, external_store_id, status')
      .eq('workspace_id', auth.workspaceId)
      .eq('channel', 'shopify')
      .maybeSingle();
    if (connectionError) throw new Error(`Unable to load Shopify connection: ${connectionError.message}`);
    if (!connection || connection.status !== 'connected' || !connection.external_store_id) {
      throw new ResponseError('Connect a Shopify store before syncing.', 409);
    }
    connectionId = connection.id;

    const now = new Date().toISOString();
    const { error: staleRunsError } = await adminClient
      .from('marketplace_sync_runs')
      .update({
        status: 'failed',
        error_message: 'Sync did not finish within the allowed run window.',
        completed_at: now,
      })
      .eq('connection_id', connection.id)
      .eq('status', 'running')
      .lt('started_at', new Date(Date.now() - 30 * 60 * 1000).toISOString());
    if (staleRunsError) throw new Error(`Unable to check active Shopify syncs: ${staleRunsError.message}`);

    const { data: run, error: runError } = await adminClient
      .from('marketplace_sync_runs')
      .insert({
        workspace_id: auth.workspaceId,
        connection_id: connection.id,
        actor_user_id: auth.userId,
        status: 'running',
      })
      .select('id')
      .single();
    if (runError?.code === '23505') {
      throw new ResponseError('A Shopify sync is already running for this workspace.', 409);
    }
    if (runError || !run) throw new Error(`Unable to record sync run: ${runError?.message ?? 'unknown error'}`);
    syncRunId = run.id;

    const accessToken = await getShopifyAccessToken(
      adminClient,
      connection.id,
      connection.external_store_id,
    );
    const storeInfo = await shopifyGraphql<{ shop: { currencyCode: string } }>(
      connection.external_store_id,
      accessToken,
      'query StoreCurrency { shop { currencyCode } }',
      {},
    );
    const { data: workspace, error: workspaceError } = await adminClient
      .from('workspaces')
      .select('default_currency')
      .eq('id', auth.workspaceId)
      .single();
    if (workspaceError || !workspace) {
      throw new Error(`Unable to load workspace currency: ${workspaceError?.message ?? 'not found'}`);
    }
    if (storeInfo.shop.currencyCode !== workspace.default_currency) {
      throw new ResponseError(
        `Shopify currency (${storeInfo.shop.currencyCode}) does not match the workspace currency (${workspace.default_currency}). Align the currencies before syncing prices.`,
        422,
      );
    }
    const products = await loadProducts(connection.external_store_id, accessToken);
    const bySku = new Map<string, { product: ShopifyProduct; variant: ShopifyVariant }>();
    let skippedVariants = 0;

    for (const product of products) {
      for (const { node: variant } of product.variants.edges) {
        const sku = variant.sku?.trim();
        const price = Number(variant.price);
        if (!sku || !Number.isFinite(price) || price <= 0 || price >= 10_000_000_000) {
          skippedVariants++;
          continue;
        }
        if (bySku.has(sku)) {
          throw new ResponseError(
            `Shopify contains duplicate variant SKU "${sku}". Resolve duplicate SKUs before syncing.`,
            422,
          );
        }
        bySku.set(sku, { product, variant });
      }
    }

    const skuRows = Array.from(bySku.entries());
    if (skuRows.length === 0) {
      const { error: connectionUpdateError } = await adminClient
        .from('marketplace_connections')
        .update({ status: 'connected', last_synced_at: now })
        .eq('id', connection.id);
      if (connectionUpdateError) {
        throw new Error(`Unable to update Shopify connection status: ${connectionUpdateError.message}`);
      }
      const { error: runUpdateError } = await adminClient
        .from('marketplace_sync_runs')
        .update({ status: 'completed', completed_at: now })
        .eq('id', run.id);
      if (runUpdateError) throw new Error(`Unable to complete sync record: ${runUpdateError.message}`);
      await completeWorkspacePoint(adminClient, pointReservationId);
      pointReservationId = undefined;
      return jsonResponse({
        productsSynced: 0,
        inventorySynced: 0,
        skippedVariants,
        completedAt: now,
      });
    }

    const productRows = skuRows.map(([sku, { product, variant }]) => ({
      workspace_id: auth.workspaceId,
      master_sku: sku,
      normalized_match_key: sku.toLowerCase(),
      title: product.title,
      category: product.productType?.trim() || 'Shopify',
      collection: 'Core Bestsellers',
      brand: product.vendor?.trim() || null,
      gtin_barcode: variant.barcode?.trim() || null,
    }));

    for (let offset = 0; offset < productRows.length; offset += 500) {
      const { error: productError } = await adminClient
        .from('products')
        .upsert(productRows.slice(offset, offset + 500), {
          onConflict: 'workspace_id,master_sku',
          ignoreDuplicates: true,
        });
      if (productError) throw new Error(`Unable to save Shopify products: ${productError.message}`);
    }

    const savedProducts: Array<{ id: string; master_sku: string }> = [];
    for (let offset = 0; offset < skuRows.length; offset += 500) {
      const { data, error: savedProductsError } = await adminClient
        .from('products')
        .select('id, master_sku')
        .eq('workspace_id', auth.workspaceId)
        .in('master_sku', skuRows.slice(offset, offset + 500).map(([sku]) => sku));
      if (savedProductsError) {
        throw new Error(`Unable to load synced products: ${savedProductsError.message}`);
      }
      savedProducts.push(...(data ?? []));
    }

    const productIdBySku = new Map((savedProducts ?? []).map((product) => [product.master_sku, product.id]));
    const channelRows = skuRows.map(([sku, { product, variant }]) => {
      const productId = productIdBySku.get(sku);
      if (!productId) throw new Error(`Unable to link Shopify SKU "${sku}" to its product record.`);
      return {
        workspace_id: auth.workspaceId,
        product_id: productId,
        channel: 'shopify',
        channel_sku: sku,
        source_origin: 'api_connector',
        channel_title: product.title,
        category: product.productType?.trim() || 'Shopify',
        collection: 'Core Bestsellers',
        brand: product.vendor?.trim() || null,
        gtin_barcode: variant.barcode?.trim() || null,
        selling_price: Number(variant.price),
        has_brand_attribute: Boolean(product.vendor?.trim()),
        has_barcode_gtin: Boolean(variant.barcode?.trim()),
        listing_status:
          product.status === 'ACTIVE'
            ? 'active'
            : product.status === 'DRAFT'
              ? 'draft'
              : 'non_buyable',
        last_synced_at: now,
      };
    });

    const savedChannels: Array<{ id: string; channel_sku: string }> = [];
    for (let offset = 0; offset < channelRows.length; offset += 500) {
      const { data, error: channelError } = await adminClient
        .from('product_channels')
        .upsert(channelRows.slice(offset, offset + 500), {
          onConflict: 'workspace_id,channel,channel_sku',
        })
        .select('id, channel_sku');
      if (channelError) throw new Error(`Unable to save Shopify offers: ${channelError.message}`);
      savedChannels.push(...(data ?? []));
    }

    const variantBySku = new Map(skuRows.map(([sku, value]) => [sku, value.variant]));
    const inventoryRows = savedChannels.flatMap((channel) => {
      const variant = variantBySku.get(channel.channel_sku);
      if (variant?.inventoryQuantity === null || variant?.inventoryQuantity === undefined) return [];
      return [{
        workspace_id: auth.workspaceId,
        product_channel_id: channel.id,
        stock_on_hand: Math.max(0, Math.floor(variant.inventoryQuantity)),
        reserved_stock: 0,
        inbound_stock: 0,
        is_current: true,
        sync_latency_minutes: 0,
        snapshot_at: now,
      }];
    });

    const channelIds = savedChannels.map((channel) => channel.id);
    for (let offset = 0; offset < channelIds.length; offset += 500) {
      const { error: staleError } = await adminClient
        .from('inventory_snapshots')
        .update({ is_current: false })
        .eq('workspace_id', auth.workspaceId)
        .eq('is_current', true)
        .in('product_channel_id', channelIds.slice(offset, offset + 500));
      if (staleError) throw new Error(`Unable to archive previous Shopify inventory: ${staleError.message}`);
    }
    for (let offset = 0; offset < inventoryRows.length; offset += 500) {
      const { error: inventoryError } = await adminClient
        .from('inventory_snapshots')
        .insert(inventoryRows.slice(offset, offset + 500));
      if (inventoryError) throw new Error(`Unable to save Shopify inventory: ${inventoryError.message}`);
    }

    const { error: connectionUpdateError } = await adminClient
      .from('marketplace_connections')
      .update({ status: 'connected', last_synced_at: now })
      .eq('id', connection.id);
    if (connectionUpdateError) {
      throw new Error(`Unable to update Shopify connection status: ${connectionUpdateError.message}`);
    }

    const { error: runUpdateError } = await adminClient
      .from('marketplace_sync_runs')
      .update({
        status: 'completed',
        products_synced: channelRows.length,
        inventory_synced: inventoryRows.length,
        completed_at: now,
      })
      .eq('id', run.id);
    if (runUpdateError) throw new Error(`Unable to complete sync record: ${runUpdateError.message}`);

    await completeWorkspacePoint(adminClient, pointReservationId);
    pointReservationId = undefined;
    return jsonResponse({
      productsSynced: channelRows.length,
      inventorySynced: inventoryRows.length,
      skippedVariants,
      completedAt: now,
    });
  } catch (error) {
    let message = error instanceof Error ? error.message : 'Shopify sync failed.';
    console.error('Shopify sync failed:', message);
    if (adminClient && pointReservationId) {
      try {
        await refundWorkspacePoint(adminClient, pointReservationId, message);
      } catch (refundError) {
        message += ` Point refund failed: ${refundError instanceof Error ? refundError.message : 'unknown error'}.`;
      }
    }
    if (adminClient && syncRunId) {
      const now = new Date().toISOString();
      await adminClient
        .from('marketplace_sync_runs')
        .update({ status: 'failed', error_message: message.slice(0, 1000), completed_at: now })
        .eq('id', syncRunId);
    }
    if (
      adminClient &&
      connectionId &&
      (/Reconnect the store|Shopify API request failed with HTTP (401|403)|Shopify token refresh failed/.test(message))
    ) {
      await adminClient
        .from('marketplace_connections')
        .update({ status: 'error' })
        .eq('id', connectionId);
    }
    const status = error instanceof ResponseError ? error.status : 500;
    return errorResponse(
      status === 500 ? 'Shopify sync failed. Review the sync history and reconnect if credentials expired.' : message,
      status,
    );
  }
});

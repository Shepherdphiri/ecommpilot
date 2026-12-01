import React, { useCallback, useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, Loader2, RefreshCw, Store } from 'lucide-react';
import { CHANNEL_LIST } from '../engine/connectors.ts';
import { ChannelId } from '../engine/types.ts';
import { getSupabaseClient } from '../lib/supabase.ts';

type SyncRun = {
  id: string;
  status: 'running' | 'completed' | 'failed';
  products_synced: number;
  inventory_synced: number;
  error_message: string | null;
  started_at: string;
  completed_at: string | null;
};

type ShopifyConnection = {
  id: string;
  account_label: string;
  external_store_id: string | null;
  status: 'connected' | 'disconnected' | 'error';
  last_synced_at: string | null;
};

type ApiConnection = {
  id: string;
  channel: ChannelId;
  account_label: string;
  status: string;
  credentials_configured_at: string | null;
};

interface MarketplaceIntegrationsViewProps {
  workspaceId: string;
  workspaceRole: string;
  supabaseEnabled: boolean;
  canWriteOperations: boolean;
  onOpenUpload: (channel: ChannelId) => void;
}

function formatDate(value: string | null): string {
  if (!value) return 'Never';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'Unknown' : date.toLocaleString();
}

export const MarketplaceIntegrationsView: React.FC<MarketplaceIntegrationsViewProps> = ({
  workspaceId,
  workspaceRole,
  supabaseEnabled,
  canWriteOperations,
  onOpenUpload,
}) => {
  const [shopDomain, setShopDomain] = useState('');
  const [connection, setConnection] = useState<ShopifyConnection | null>(null);
  const [apiConnections, setApiConnections] = useState<Partial<Record<ChannelId, ApiConnection>>>({});
  const [accountLabels, setAccountLabels] = useState<Partial<Record<ChannelId, string>>>({});
  const [credentialInputs, setCredentialInputs] = useState<Partial<Record<ChannelId, string>>>({});
  const [syncRuns, setSyncRuns] = useState<SyncRun[]>([]);
  const [loading, setLoading] = useState(true);
  const [working, setWorking] = useState(false);
  const [savingChannel, setSavingChannel] = useState<ChannelId | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const canManage = ['Owner', 'Admin', 'Marketplace Manager'].includes(workspaceRole);

  const loadConnections = useCallback(async () => {
    if (!supabaseEnabled || !workspaceId) {
      setLoading(false);
      return;
    }

    setLoading(true);
    setError('');
    const sb = getSupabaseClient();
    const [connectionResult, runsResult] = await Promise.all([
      sb
        .from('marketplace_connections')
        .select('id, channel, account_label, external_store_id, status, last_synced_at, credentials_configured_at')
        .eq('workspace_id', workspaceId)
        .order('created_at', { ascending: false }),
      sb
        .from('marketplace_sync_runs')
        .select('id, status, products_synced, inventory_synced, error_message, started_at, completed_at')
        .eq('workspace_id', workspaceId)
        .order('started_at', { ascending: false })
        .limit(5),
    ]);

    if (connectionResult.error) setError(connectionResult.error.message);
    else {
      const connections = connectionResult.data ?? [];
      const shopifyConnection = connections.find((row) => row.channel === 'shopify');
      setConnection(shopifyConnection as ShopifyConnection | undefined ?? null);
      setApiConnections(Object.fromEntries(
        connections
          .filter((row) => row.channel !== 'shopify')
          .map((row) => [row.channel, row as ApiConnection]),
      ));
      if (shopifyConnection?.external_store_id) {
        setShopDomain(shopifyConnection.external_store_id);
      }
    }
    if (runsResult.error) setError((current) => current || runsResult.error.message);
    else setSyncRuns((runsResult.data ?? []) as SyncRun[]);
    setLoading(false);
  }, [supabaseEnabled, workspaceId]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const result = params.get('shopify');
    if (result) {
      params.delete('shopify');
      params.delete('view');
      const query = params.toString();
      window.history.replaceState({}, '', `${window.location.pathname}${query ? `?${query}` : ''}`);
    }
    void loadConnections().then(() => {
      if (result === 'connected') {
        setNotice('Shopify is connected. Run a sync to import the current catalog and inventory.');
      }
      if (result === 'denied') setError('Shopify authorization was declined.');
      if (result === 'error') {
        setError('Shopify could not be connected. Check the app configuration and try again.');
      }
    });
  }, [loadConnections]);

  const handleConnect = async () => {
    const normalizedDomain = shopDomain.trim().toLowerCase();
    const normalizedShop = normalizedDomain.endsWith('.myshopify.com')
      ? normalizedDomain
      : `${normalizedDomain}.myshopify.com`;
    if (!/^(?=.{1,253}$)[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(normalizedShop)) {
      setError('Enter your Shopify store name or its myshopify.com domain.');
      return;
    }

    setWorking(true);
    setError('');
    try {
      const { data, error: invokeError } = await getSupabaseClient().functions.invoke(
        'shopify-oauth-start',
        { body: { workspaceId, shopDomain: normalizedShop } },
      );
      if (invokeError) throw new Error(invokeError.message);
      if (typeof data?.authorizationUrl !== 'string') {
        throw new Error(data?.error || 'Shopify did not return an authorization link.');
      }
      window.location.assign(data.authorizationUrl);
    } catch (connectError) {
      setError(connectError instanceof Error ? connectError.message : 'Unable to start Shopify connection.');
      setWorking(false);
    }
  };

  const handleSync = async () => {
    setWorking(true);
    setError('');
    setNotice('');
    try {
      const { data, error: invokeError } = await getSupabaseClient().functions.invoke(
        'shopify-sync',
        { body: { workspaceId } },
      );
      if (invokeError) throw new Error(invokeError.message);
      if (data?.error) throw new Error(String(data.error));
      const skippedMessage = data.skippedVariants
        ? ` ${data.skippedVariants} variants without a usable SKU or price were skipped.`
        : '';
      setNotice(
        `Sync complete: ${data.productsSynced} products/offers and ${data.inventorySynced} inventory records updated.${skippedMessage}`,
      );
      await loadConnections();
    } catch (syncError) {
      await loadConnections();
      setError(syncError instanceof Error ? syncError.message : 'Shopify sync failed.');
    } finally {
      setWorking(false);
    }
  };

  const handleDisconnect = async () => {
    if (!connection) return;
    const confirmed = window.confirm(
      'Disconnect Shopify? EcomPilot will stop syncing this store. Previously imported data will remain in the workspace.',
    );
    if (!confirmed) return;

    setWorking(true);
    setError('');
    try {
      const { data, error: invokeError } = await getSupabaseClient().functions.invoke(
        'shopify-disconnect',
        { body: { workspaceId } },
      );
      if (invokeError) throw new Error(invokeError.message);
      if (!data?.disconnected) throw new Error(data?.error || 'Unable to disconnect Shopify.');
      setNotice('Shopify has been disconnected. Imported workspace data was kept.');
      await loadConnections();
    } catch (disconnectError) {
      setError(disconnectError instanceof Error ? disconnectError.message : 'Unable to disconnect Shopify.');
    } finally {
      setWorking(false);
    }
  };

  const saveApiCredentials = async (channel: ChannelId) => {
    const credentials = credentialInputs[channel]?.trim();
    if (!credentials) {
      setError('Enter the API credential issued by the marketplace.');
      return;
    }

    setSavingChannel(channel);
    setError('');
    setNotice('');
    try {
      const { data, error: invokeError } = await getSupabaseClient().functions.invoke(
        'marketplace-api-credentials',
        {
          body: {
            action: 'save',
            workspaceId,
            channel,
            accountLabel: accountLabels[channel]?.trim() || undefined,
            credentials,
          },
        },
      );
      if (invokeError) throw new Error(invokeError.message);
      if (data?.error) throw new Error(String(data.error));
      setCredentialInputs((current) => ({ ...current, [channel]: '' }));
      setNotice(`${data.accountLabel} API credential saved securely. Automatic sync is not enabled for this marketplace yet.`);
      await loadConnections();
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'Unable to save marketplace API credentials.');
    } finally {
      setSavingChannel(null);
    }
  };

  const disconnectApiCredentials = async (channel: ChannelId) => {
    if (!window.confirm('Remove this saved API credential? Previously imported workspace data will remain.')) return;
    setSavingChannel(channel);
    setError('');
    setNotice('');
    try {
      const { data, error: invokeError } = await getSupabaseClient().functions.invoke(
        'marketplace-api-credentials',
        { body: { action: 'disconnect', workspaceId, channel } },
      );
      if (invokeError) throw new Error(invokeError.message);
      if (!data?.disconnected) throw new Error(data?.error || 'Unable to remove API credentials.');
      setNotice('Saved API credentials removed. Previously imported workspace data was kept.');
      await loadConnections();
    } catch (disconnectError) {
      setError(disconnectError instanceof Error ? disconnectError.message : 'Unable to remove API credentials.');
    } finally {
      setSavingChannel(null);
    }
  };

  if (!supabaseEnabled) {
    return (
      <div className="rounded-xl border border-amber-200 bg-amber-50 p-5 text-sm text-amber-900">
        Live marketplace connections require the Supabase-backed workspace.
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <header>
        <p className="text-xs font-bold uppercase tracking-wide text-blue-700">Data connections</p>
        <h1 className="mt-1 text-2xl font-bold text-slate-900">Marketplace Integrations</h1>
        <p className="mt-2 max-w-3xl text-sm text-slate-600">
          Connect commerce platforms to bring live catalog and inventory data into this workspace.
          Connections are read-only; EcomPilot will not change products, prices, or stock in your store.
        </p>
        <p className="mt-1 max-w-3xl text-xs text-slate-500">
          Shopify sync is started manually from this page; scheduled automatic sync is not enabled yet.
        </p>
        <p className="mt-1 max-w-3xl text-xs text-slate-500">
          Shopify prices sync only when the store currency matches this workspace&apos;s currency.
        </p>
      </header>

      {error && (
        <div role="alert" className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">
          <AlertCircle size={17} className="mt-0.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}
      {notice && (
        <div role="status" className="flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900">
          <CheckCircle2 size={17} className="mt-0.5 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="rounded-lg bg-emerald-50 p-2 text-emerald-700"><Store size={22} /></div>
            <div>
              <h2 className="text-lg font-bold text-slate-900">Shopify</h2>
              <p className="mt-1 text-sm text-slate-600">
                Product listings and current inventory · read-only API access
              </p>
            </div>
          </div>
          <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${
            connection?.status === 'connected'
              ? 'bg-emerald-100 text-emerald-800'
              : connection?.status === 'error'
                ? 'bg-red-100 text-red-800'
                : 'bg-slate-100 text-slate-700'
          }`}>
            {loading ? 'Checking…' : connection?.status ?? 'Not connected'}
          </span>
        </div>

        {connection?.status === 'connected' ? (
          <div className="mt-5 space-y-4">
            <div className="grid gap-3 rounded-lg bg-slate-50 p-4 text-sm sm:grid-cols-2">
              <div><span className="text-slate-500">Store</span><div className="font-semibold text-slate-900">{connection.external_store_id ?? connection.account_label}</div></div>
              <div><span className="text-slate-500">Last successful sync</span><div className="font-semibold text-slate-900">{formatDate(connection.last_synced_at)}</div></div>
            </div>
            <div className="flex flex-wrap gap-2">
              {canManage && (
                <button
                  type="button"
                  disabled={!canWriteOperations || working || loading}
                  onClick={() => void handleSync()}
                  className="inline-flex items-center gap-2 rounded-lg bg-blue-700 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-800 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {working ? <Loader2 className="animate-spin" size={16} /> : <RefreshCw size={16} />}
                  Sync now
                </button>
              )}
              {canManage && (
                <button
                  type="button"
                  disabled={!canWriteOperations || working || loading}
                  onClick={() => void handleDisconnect()}
                  className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60"
                >
                  Disconnect
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="mt-5 space-y-4">
            <div className="rounded-lg border border-blue-100 bg-blue-50 p-4 text-sm text-blue-950">
              <p className="font-semibold">One-time Shopify app setup</p>
              <p className="mt-1">
                Create a Shopify app with <code>read_products</code> and <code>read_inventory</code>
                {' '}access. Set its redirect URL to{' '}
                <code>https://&lt;project-ref&gt;.supabase.co/functions/v1/shopify-oauth-callback</code>.
                Store credentials only in Supabase Edge Function Secrets; never paste them here.
              </p>
              <p className="mt-2 text-xs">
                Required secrets: <code>SHOPIFY_CLIENT_ID</code>, <code>SHOPIFY_CLIENT_SECRET</code>,
                <code> SHOPIFY_REDIRECT_URI</code>, <code>MARKETPLACE_CREDENTIALS_ENCRYPTION_KEY</code>, and
                <code> APP_BASE_URL</code>.
              </p>
            </div>
            <div className="flex flex-col gap-2 sm:flex-row">
              <input
                value={shopDomain}
                onChange={(event) => setShopDomain(event.target.value)}
                disabled={!canManage || !canWriteOperations || working}
                placeholder="your-store or your-store.myshopify.com"
                aria-label="Shopify store domain"
                className="min-w-0 flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
              {canManage && (
                <button
                  type="button"
                  disabled={!canWriteOperations || working || loading}
                  onClick={() => void handleConnect()}
                  className="inline-flex items-center justify-center gap-2 rounded-lg bg-blue-700 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-800 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {working && <Loader2 className="animate-spin" size={16} />}
                  Connect Shopify
                </button>
              )}
            </div>
          </div>
        )}

        {syncRuns.length > 0 && (
          <div className="mt-6 border-t border-slate-100 pt-4">
            <h3 className="text-sm font-bold text-slate-800">Recent syncs</h3>
            <div className="mt-2 divide-y divide-slate-100">
              {syncRuns.map((run) => (
                <div key={run.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-xs">
                  <span className="text-slate-600">{formatDate(run.started_at)}</span>
                  <span className="font-medium text-slate-800">
                    {run.status === 'completed'
                      ? `${run.products_synced} offers · ${run.inventory_synced} inventory records`
                      : run.status === 'failed'
                        ? run.error_message || 'Sync failed'
                        : 'Sync in progress'}
                  </span>
                  <span className={run.status === 'completed' ? 'text-emerald-700' : run.status === 'failed' ? 'text-red-700' : 'text-blue-700'}>
                    {run.status}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      <section className="rounded-xl border border-slate-200 bg-white p-5">
        <h2 className="text-lg font-bold text-slate-900">Connect marketplace API credentials</h2>
        <p className="mt-1 text-sm text-slate-600">
          Save each marketplace&apos;s API key or access credential here. Credentials are encrypted on the server
          and never displayed again. Saving credentials does not enable automatic data sync yet.
        </p>
        <div className="mt-4 grid gap-4 xl:grid-cols-2">
          {CHANNEL_LIST
            .filter((marketplace) => marketplace.id !== 'shopify')
            .map((marketplace) => {
              const channel = marketplace.id;
              const savedConnection = apiConnections[channel];
              const saving = savingChannel === channel;
              return (
                <div key={channel} className="rounded-lg border border-slate-200 p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <h3 className="font-semibold text-slate-900">{marketplace.name}</h3>
                      <p className="mt-1 text-xs text-slate-500">{marketplace.protocol}</p>
                    </div>
                    <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${
                      savedConnection?.credentials_configured_at
                        ? 'bg-emerald-100 text-emerald-800'
                        : 'bg-slate-100 text-slate-600'
                    }`}>
                      {savedConnection?.credentials_configured_at ? 'Credentials saved' : 'Not configured'}
                    </span>
                  </div>
                  {canManage && canWriteOperations && (
                    <div className="mt-4 space-y-2">
                      <input
                        type="text"
                        value={accountLabels[channel] ?? savedConnection?.account_label ?? ''}
                        onChange={(event) => setAccountLabels((current) => ({ ...current, [channel]: event.target.value }))}
                        placeholder="Account label (optional)"
                        aria-label={`${marketplace.name} account label`}
                        maxLength={120}
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                      />
                      <input
                        type="password"
                        value={credentialInputs[channel] ?? ''}
                        onChange={(event) => setCredentialInputs((current) => ({ ...current, [channel]: event.target.value }))}
                        placeholder="API key, token, or credential issued by marketplace"
                        aria-label={`${marketplace.name} API credential`}
                        autoComplete="new-password"
                        maxLength={4096}
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                      />
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          disabled={saving || !credentialInputs[channel]?.trim()}
                          onClick={() => void saveApiCredentials(channel)}
                          className="rounded-lg bg-blue-700 px-3 py-2 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
                        >
                          {saving ? 'Saving…' : 'Save credentials'}
                        </button>
                        {savedConnection?.credentials_configured_at && (
                          <button
                            type="button"
                            disabled={saving}
                            onClick={() => void disconnectApiCredentials(channel)}
                            className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                          >
                            Remove saved credentials
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                  {savedConnection?.credentials_configured_at && (
                    <p className="mt-3 text-xs text-slate-500">
                      Saved {formatDate(savedConnection.credentials_configured_at)}. Sync is not available yet.
                    </p>
                  )}
                </div>
              );
            })}
        </div>
      </section>

      <section className="rounded-xl border border-slate-200 bg-white p-5">
        <h2 className="text-lg font-bold text-slate-900">Upload marketplace data</h2>
        <p className="mt-1 text-sm text-slate-600">
          Import CSV/JSON files for any marketplace when your workspace has points available. Each successful upload uses one point.
        </p>
        <div className="mt-4 flex flex-wrap gap-2">
          {CHANNEL_LIST.map((marketplace) => (
            <button
              key={marketplace.id}
              type="button"
              disabled={!canWriteOperations}
              onClick={() => onOpenUpload(marketplace.id)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
            >
              Upload {marketplace.name}
            </button>
          ))}
        </div>
      </section>
    </div>
  );
};

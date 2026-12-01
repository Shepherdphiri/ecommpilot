import React, { FormEvent, useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, KeyRound, Loader2, Sparkles } from 'lucide-react';
import {
  fetchPlatformAiSettings,
  savePlatformGeminiApiKey,
} from '../lib/platformAiSettingsService.ts';

interface PlatformAiSettingsViewProps {
  supabaseEnabled: boolean;
}

export const PlatformAiSettingsView: React.FC<PlatformAiSettingsViewProps> = ({
  supabaseEnabled,
}) => {
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [apiKey, setApiKey] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    let active = true;
    if (!supabaseEnabled) {
      setLoading(false);
      return;
    }
    void fetchPlatformAiSettings()
      .then(({ configured: hasKey }) => {
        if (active) setConfigured(hasKey);
      })
      .catch((error: unknown) => {
        if (active) {
          setFeedback({
            type: 'err',
            text: error instanceof Error ? error.message : 'Unable to check AI settings.',
          });
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [supabaseEnabled]);

  const saveKey = async (event: FormEvent) => {
    event.preventDefault();
    const cleanKey = apiKey.trim();
    if (cleanKey.length < 20 || cleanKey.length > 512) {
      setFeedback({ type: 'err', text: 'Enter a Gemini API key between 20 and 512 characters.' });
      return;
    }
    setSaving(true);
    setFeedback(null);
    try {
      await savePlatformGeminiApiKey(cleanKey);
      setConfigured(true);
      setApiKey('');
      setFeedback({ type: 'ok', text: 'Gemini API key saved securely. Operations Director AI is enabled.' });
    } catch (error) {
      setFeedback({
        type: 'err',
        text: error instanceof Error ? error.message : 'Unable to save the Gemini API key.',
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="max-w-3xl space-y-5">
      <div className="rounded-xl border border-slate-200 bg-white p-6">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-violet-50 text-violet-700">
            <Sparkles className="h-5 w-5" />
          </div>
          <div>
            <h2 className="text-base font-semibold text-slate-900">Operations Director AI</h2>
            <p className="mt-1 text-sm leading-6 text-slate-600">
              Configure the platform-wide Google Gemini API key used to generate AI answers from live workspace metrics.
            </p>
          </div>
        </div>

        <div className="mt-5 flex items-center gap-2 rounded-lg border px-3.5 py-3 text-sm">
          {loading ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin text-slate-500" />
              <span className="text-slate-600">Checking API configuration…</span>
            </>
          ) : configured ? (
            <>
              <CheckCircle2 className="h-4 w-4 text-emerald-700" />
              <span className="font-medium text-emerald-900">Gemini API key is configured</span>
            </>
          ) : configured === false ? (
            <>
              <KeyRound className="h-4 w-4 text-amber-700" />
              <span className="font-medium text-amber-900">AI key not configured; deterministic answers are active</span>
            </>
          ) : (
            <>
              <AlertCircle className="h-4 w-4 text-red-700" />
              <span className="font-medium text-red-900">Unable to verify API configuration</span>
            </>
          )}
        </div>

        {feedback && (
          <div
            role={feedback.type === 'err' ? 'alert' : 'status'}
            className={`mt-4 rounded-lg border px-3.5 py-3 text-sm ${
              feedback.type === 'ok'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                : 'border-red-200 bg-red-50 text-red-800'
            }`}
          >
            {feedback.text}
          </div>
        )}

        {!supabaseEnabled ? (
          <p className="mt-5 rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-3 text-sm text-amber-900">
            Platform AI settings require the Supabase backend.
          </p>
        ) : (
          <form onSubmit={(event) => void saveKey(event)} className="mt-5 space-y-4">
            <div>
              <label htmlFor="platform-gemini-api-key" className="block text-xs font-medium text-slate-700">
                Google Gemini API key
              </label>
              <input
                id="platform-gemini-api-key"
                type="password"
                autoComplete="new-password"
                value={apiKey}
                onChange={(event) => setApiKey(event.target.value)}
                maxLength={512}
                placeholder={configured ? 'Enter a replacement key' : 'Paste your Gemini API key'}
                className="mt-1.5 w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 outline-none focus:border-violet-500 focus:ring-2 focus:ring-violet-100"
              />
              <p className="mt-1.5 text-xs leading-5 text-slate-500">
                Create a key in{' '}
                <a
                  href="https://aistudio.google.com/app/apikey"
                  target="_blank"
                  rel="noreferrer"
                  className="font-medium text-blue-700 underline"
                >
                  Google AI Studio
                </a>
                . The key is encrypted in Supabase Vault, never returned to the browser, and can be replaced here.
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-xs text-slate-500">
                This platform-wide key is used for Operations Director requests across workspaces.
              </p>
              <button
                type="submit"
                disabled={saving || loading || apiKey.trim().length < 20}
                className="inline-flex items-center gap-2 rounded-lg bg-violet-700 px-4 py-2.5 text-xs font-semibold text-white hover:bg-violet-800 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <KeyRound className="h-4 w-4" />}
                {saving ? 'Saving securely…' : configured ? 'Replace API key' : 'Save API key'}
              </button>
            </div>
          </form>
        )}
      </div>
    </section>
  );
};

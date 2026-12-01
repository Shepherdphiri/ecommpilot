import { getSupabaseClient } from './supabase.ts';

interface PlatformAiSettingsResponse {
  ok: boolean;
  configured: boolean;
  error?: string;
}

async function invokePlatformAiSettings(
  body: { action: 'status' } | { action: 'save'; apiKey: string },
): Promise<PlatformAiSettingsResponse> {
  const { data, error } = await getSupabaseClient().functions.invoke(
    'manage-platform-ai-settings',
    { body },
  );
  if (error) {
    if (error.context instanceof Response) {
      const responseBody = await error.context.clone().json().catch(() => null);
      if (
        responseBody &&
        typeof responseBody === 'object' &&
        'error' in responseBody &&
        typeof responseBody.error === 'string' &&
        responseBody.error.trim()
      ) {
        throw new Error(responseBody.error);
      }
    }
    throw new Error(error.message || 'Platform AI settings request failed.');
  }
  if (
    !data ||
    typeof data !== 'object' ||
    !('configured' in data) ||
    typeof data.configured !== 'boolean'
  ) {
    throw new Error('Platform AI settings returned an unexpected response.');
  }
  return data as PlatformAiSettingsResponse;
}

export async function fetchPlatformAiSettings(): Promise<{ configured: boolean }> {
  const response = await invokePlatformAiSettings({ action: 'status' });
  return { configured: response.configured };
}

export async function savePlatformGeminiApiKey(apiKey: string): Promise<void> {
  await invokePlatformAiSettings({ action: 'save', apiKey });
}

function decodeBase64(value: string): Uint8Array {
  const binary = atob(value);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

function encodeBase64(value: Uint8Array): string {
  let binary = '';
  for (const byte of value) binary += String.fromCharCode(byte);
  return btoa(binary);
}

async function getEncryptionKey(): Promise<CryptoKey> {
  const encodedKey = Deno.env.get('MARKETPLACE_CREDENTIALS_ENCRYPTION_KEY');
  if (!encodedKey) throw new Error('MARKETPLACE_CREDENTIALS_ENCRYPTION_KEY is not configured.');
  const rawKey = decodeBase64(encodedKey);
  if (rawKey.byteLength !== 32) {
    throw new Error('MARKETPLACE_CREDENTIALS_ENCRYPTION_KEY must be a base64-encoded 32-byte key.');
  }
  return crypto.subtle.importKey('raw', rawKey, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

export async function encryptMarketplaceCredentials(credentials: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await getEncryptionKey();
  const encrypted = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    new TextEncoder().encode(credentials),
  );
  return `v1:${encodeBase64(iv)}:${encodeBase64(new Uint8Array(encrypted))}`;
}

export async function decryptMarketplaceCredentials(ciphertext: string): Promise<string> {
  const [version, encodedIv, encodedValue] = ciphertext.split(':');
  if (version !== 'v1' || !encodedIv || !encodedValue) {
    throw new Error('Stored marketplace credentials have an unsupported encryption format.');
  }

  const key = await getEncryptionKey();
  const plaintext = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: decodeBase64(encodedIv) },
    key,
    decodeBase64(encodedValue),
  );
  return new TextDecoder().decode(plaintext);
}

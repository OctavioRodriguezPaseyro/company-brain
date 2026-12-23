import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { KeyDestroyedError, LocalKms } from './kms.js';

export interface SealedFields {
  ciphertexts: Buffer[];
  wrappedDek: Buffer;
  keyId: string;
}

/** Encrypts each field with one fresh data key, then wraps that key with the KEK. */
export function sealFields(kms: LocalKms, keyId: string, fields: string[]): SealedFields {
  const dek = randomBytes(32);
  const ciphertexts = fields.map((field) => {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', dek, iv);
    const ciphertext = Buffer.concat([cipher.update(field, 'utf8'), cipher.final()]);
    return Buffer.concat([iv, ciphertext, cipher.getAuthTag()]);
  });
  return { ciphertexts, wrappedDek: kms.wrap(keyId, dek), keyId };
}

export function openField(
  kms: LocalKms,
  sealed: { wrappedDek: Buffer; keyId: string },
  ciphertext: Buffer,
  destroyed: boolean,
): string {
  if (destroyed) throw new KeyDestroyedError();
  const dek = kms.unwrap(sealed.keyId, sealed.wrappedDek, false);
  const iv = ciphertext.subarray(0, 12);
  const tag = ciphertext.subarray(ciphertext.length - 16);
  const payload = ciphertext.subarray(12, ciphertext.length - 16);
  const decipher = createDecipheriv('aes-256-gcm', dek, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(payload), decipher.final()]).toString('utf8');
}

// Process-wide KMS handle, configured once at startup (same pattern as the pool).
let kms: LocalKms | undefined;

export function setKms(instance?: LocalKms): void {
  kms = instance;
}

export function getKms(): LocalKms | undefined {
  return kms;
}

/** Builds a KMS from COMPANY_BRAIN_MASTER_KEY (base64, 32 bytes) when set. */
export function kmsFromEnv(env: NodeJS.ProcessEnv = process.env): LocalKms | undefined {
  const raw = env.COMPANY_BRAIN_MASTER_KEY;
  if (!raw) return undefined;
  const key = Buffer.from(raw, 'base64');
  if (key.length !== 32) throw new Error('COMPANY_BRAIN_MASTER_KEY must be 32 bytes of base64');
  return new LocalKms(key);
}

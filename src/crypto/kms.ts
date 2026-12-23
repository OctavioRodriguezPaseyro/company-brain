import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';

export class KeyDestroyedError extends Error {
  constructor() {
    super('key has been destroyed');
    this.name = 'KeyDestroyedError';
  }
}

/**
 * Local KMS stub for development and self-hosting without a cloud KMS.
 *
 * Each key-encryption key is derived from a master key, and "destruction" is a
 * durable tombstone: the wrapped data key becomes unusable through this
 * service. This is NOT cryptographic erasure of real KMS key material (the
 * master still exists) and is never proof of legal erasure - production
 * deployments must use a real KMS whose key material is actually deleted
 * (docs/legal/ERASURE-ASSESSMENT.md).
 */
export class LocalKms {
  constructor(private readonly masterKey: Buffer) {
    if (masterKey.length !== 32) throw new Error('master key must be 32 bytes');
  }

  private kek(keyId: string): Buffer {
    return createHmac('sha256', this.masterKey).update(`kek:${keyId}`).digest();
  }

  /** Wraps a data key with the key-encryption key of keyId (AES-256-GCM). */
  wrap(keyId: string, dek: Buffer): Buffer {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.kek(keyId), iv);
    const ciphertext = Buffer.concat([cipher.update(dek), cipher.final()]);
    return Buffer.concat([iv, ciphertext, cipher.getAuthTag()]);
  }

  unwrap(keyId: string, wrapped: Buffer, destroyed: boolean): Buffer {
    if (destroyed) throw new KeyDestroyedError();
    const iv = wrapped.subarray(0, 12);
    const tag = wrapped.subarray(wrapped.length - 16);
    const ciphertext = wrapped.subarray(12, wrapped.length - 16);
    const decipher = createDecipheriv('aes-256-gcm', this.kek(keyId), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  }
}

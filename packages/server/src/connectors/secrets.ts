/**
 * Connector credentials at rest (SDD-156, WO-1101): AES-256-GCM with a key from the environment. What is
 * sealed is tied to its project and connector, so a row's ciphertext opens nowhere else. Without a key
 * there is no box: nothing can be saved, and nothing saved can be used.
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

export interface SecretBox {
  seal(secret: string, boundTo: string): string;
  /** Throws when the key, the binding or the text is not what it was sealed with. */
  open(sealed: string, boundTo: string): string;
}

export function createSecretBox(keyHex: string | undefined): SecretBox | undefined {
  if (!keyHex) return undefined;
  const key = Buffer.from(keyHex, 'hex');
  if (key.length !== 32) throw new Error('the connector key must be 32 bytes');
  return {
    seal(secret, boundTo) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv).setAAD(Buffer.from(boundTo));
      const body = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
      return ['v1', iv, cipher.getAuthTag(), body].map((part) => (typeof part === 'string' ? part : part.toString('base64'))).join('.');
    },
    open(sealed, boundTo) {
      const [version, iv, tag, body] = sealed.split('.');
      if (version !== 'v1' || !iv || !tag || body === undefined) throw new Error('not a sealed secret');
      const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'), { authTagLength: 16 }).setAAD(Buffer.from(boundTo));
      decipher.setAuthTag(Buffer.from(tag, 'base64'));
      return Buffer.concat([decipher.update(Buffer.from(body, 'base64')), decipher.final()]).toString('utf8');
    },
  };
}

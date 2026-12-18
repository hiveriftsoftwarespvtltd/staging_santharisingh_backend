import * as crypto from 'crypto';
import { CcavenueResponseParams } from './interfaces/ccavenue.interface';

/**
 * Standard CCAvenue Non-Seamless IV: 16 bytes 0x00..0x0f per official Node.js merchant kit.
 */
export const CCAVENUE_IV = Buffer.from([
  0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07,
  0x08, 0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x0e, 0x0f,
]);

/**
 * Derives the 128-bit AES key as the raw MD5 digest of the CCAvenue working key.
 */
export function deriveCcavenueAesKey(workingKey: string): Buffer {
  if (!workingKey || typeof workingKey !== 'string') {
    throw new Error('CCAvenue working key is required.');
  }
  return crypto.createHash('md5').update(workingKey, 'utf8').digest();
}

/**
 * Encrypts a URL-encoded parameter string using AES-128-CBC (PKCS#7 padding) + hex output.
 */
export function encryptCcavenuePayload(plainText: string, workingKey: string): string {
  const key = deriveCcavenueAesKey(workingKey);
  const cipher = crypto.createCipheriv('aes-128-cbc', key, CCAVENUE_IV);
  let encrypted = cipher.update(plainText, 'utf8', 'hex');
  encrypted += cipher.final('hex');
  return encrypted;
}

/**
 * Decrypts a hex-encoded CCAvenue encResp payload using AES-128-CBC (PKCS#7 padding).
 */
export function decryptCcavenuePayload(encHexText: string, workingKey: string): string {
  const sanitized = (encHexText || '').trim();
  if (!sanitized || sanitized.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(sanitized)) {
    throw new Error('Malformed encrypted CCAvenue payload.');
  }
  const key = deriveCcavenueAesKey(workingKey);
  const decipher = crypto.createDecipheriv('aes-128-cbc', key, CCAVENUE_IV);
  let decrypted = decipher.update(sanitized, 'hex', 'utf8');
  decrypted += decipher.final('utf8');
  return decrypted;
}

/**
 * Serializes CCAvenue request key/value parameters using standard application/x-www-form-urlencoded rules.
 */
export function serializeCcavenueParams(params: Record<string, string | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null) {
      search.append(key, String(value));
    }
  }
  return search.toString();
}

/**
 * Parses decrypted CCAvenue key=value&... response parameters safely.
 */
export function parseCcavenueResponse(decrypted: string): CcavenueResponseParams {
  const parsed: CcavenueResponseParams = {};
  const search = new URLSearchParams(decrypted);
  for (const [key, value] of search.entries()) {
    parsed[key] = value;
  }
  return parsed;
}

const SENSITIVE_GATEWAY_KEYS = new Set([
  'card_number',
  'card_no',
  'cvv',
  'pin',
  'upi_pin',
  'bank_account',
  'encRequest',
  'encResp',
  'working_key',
]);

/**
 * Strips any potentially sensitive payment instrument keys before persisting gateway metadata.
 */
export function redactCcavenuePayload(
  payload: Record<string, unknown>,
): Record<string, string | number | boolean | null> {
  const safe: Record<string, string | number | boolean | null> = {};
  for (const [k, v] of Object.entries(payload)) {
    if (SENSITIVE_GATEWAY_KEYS.has(k.toLowerCase())) continue;
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' || v === null) {
      safe[k] = v;
    }
  }
  return safe;
}

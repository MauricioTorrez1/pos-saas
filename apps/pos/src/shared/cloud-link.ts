/**
 * «Conectar a la nube» (E1-82, ADR 0117): the owner joins this register to the core with the QR or the short key the
 * operator command printed. The key and the device credential never reach the screen after the connection is made.
 */

/** The characters of a key, as the core draws them: Crockford's base32 without I, L, O and U. */
/** A key at the end of a text, alone or after a sign, as a garbled QR still ends. */
const KEY_PATTERN = /(?:^|[^0-9A-Z])([0-9A-HJKMNP-TV-Z]{4})-?([0-9A-HJKMNP-TV-Z]{4})$/;

/** Longest text the screen may send: a QR holds the address of the core and the key. */
export const MAX_CLOUD_INPUT_LENGTH = 300;

/** How a scanned QR or a typed key was read. */
export interface EnrollmentInput {
  /** The key without the dash, such as `K7M4Q2XP`, or null if none was found. */
  readonly key: string | null;
  /** The address of the core found in the QR, or null if there was none or it came garbled. */
  readonly coreUrl: string | null;
}

/**
 * Reads what the scanner or the owner typed. A 2D scanner types the QR as `https://core#K7M4-Q2XP`; a keyboard of another
 * layout can garble `:` or `/`, so the key is taken from the end of the text whatever comes before it, and the address only
 * when it is a clean address.
 *
 * @param text the text of the field
 * @returns the key and the address found in it
 */
export function parseEnrollmentInput(text: string): EnrollmentInput {
  const trimmed = text.trim();
  const hashAt = trimmed.lastIndexOf('#');
  const keyPart = (hashAt === -1 ? trimmed : trimmed.slice(hashAt + 1)).replace(/\s+/g, '').toUpperCase();
  const match = KEY_PATTERN.exec(keyPart);
  const key = match === null ? null : `${match[1]}${match[2]}`;
  const coreUrl = hashAt === -1 ? null : normalizeCoreUrl(trimmed.slice(0, hashAt));
  return { key, coreUrl };
}

/**
 * Checks the address of the core: https, or http only on this computer, for development and tests.
 *
 * @param text the address as typed or scanned
 * @returns the address without a slash at the end, or null if it is not a valid one
 */
export function normalizeCoreUrl(text: string): string | null {
  let url: URL;
  try {
    url = new URL(text.trim());
  } catch {
    return null;
  }
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  const allowed = url.protocol === 'https:' || (url.protocol === 'http:' && local);
  if (!allowed || url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '') {
    return null;
  }
  return url.toString().replace(/\/+$/, '');
}

/**
 * Formats a key to show it.
 *
 * @param key the key without the dash
 * @returns the key as the command prints it, such as `K7M4-Q2XP`
 */
export function formatEnrollmentKey(key: string): string {
  return `${key.slice(0, 4)}-${key.slice(4)}`;
}

/** Where the connection of this register comes from. */
export type CloudLinkSource =
  /** Nobody connected it. */
  | 'none'
  /** The owner connected it from this screen. */
  | 'enrolled'
  /** `POS_SYNC_URL` was set when the register started, which wins over what is saved (development and tests). */
  | 'environment';

/** How the connection with the core stands. */
export interface CloudLinkStatus {
  readonly source: CloudLinkSource;
  /** Whether the loops that talk to the core are running. */
  readonly connected: boolean;
  /** Whether Windows can protect the credential. Without it, the register cannot connect from this screen. */
  readonly canStoreCredential: boolean;
  /** The address of the core, or null when it is not connected. */
  readonly coreUrl: string | null;
  /** The code of this register in the core, such as `C1`, when it was connected from this screen. */
  readonly registerCode: string | null;
  /** When it was connected, in ISO 8601. */
  readonly connectedAt: string | null;
  /** The last push that reached the core, in ISO 8601; null if none did since the register started. */
  readonly lastSyncAt: string | null;
  /** Why the last push or pull failed, if it did. */
  readonly lastError: string | null;
  /** Operations in the outbox that the core has not confirmed yet. */
  readonly pending: number;
}

/** What the owner sends to connect. */
export interface ConnectCloudRequest {
  /** The text of the QR or the key. */
  readonly input: string;
  /** The address of the core, when the QR did not bring it. */
  readonly coreUrl: string;
}

/** How connecting ended. */
export type ConnectCloudResult =
  | { readonly status: 'connected'; readonly cloud: CloudLinkStatus }
  /** No key in the text. */
  | { readonly status: 'invalid_input' }
  /** No valid address, in the QR or in the field. */
  | { readonly status: 'invalid_core_url' }
  /** The core said the key is wrong, used or expired. */
  | { readonly status: 'rejected' }
  /** Too many wrong keys lately; the core asks to wait. */
  | { readonly status: 'too_many_attempts'; readonly retryAfterSeconds: number }
  /** The core could not be reached, or answered something else. */
  | { readonly status: 'unreachable'; readonly message: string }
  /** Windows cannot protect the credential on this computer. */
  | { readonly status: 'no_secure_storage' }
  /** `POS_SYNC_URL` is set, so this screen does not change the connection. */
  | { readonly status: 'managed_by_environment' };

/** The bridge of «Conectar a la nube». Only the owner may use it. */
export interface CloudApi {
  cloudStatus(): Promise<CloudLinkStatus>;
  connectCloud(request: ConnectCloudRequest): Promise<ConnectCloudResult>;
  disconnectCloud(): Promise<CloudLinkStatus>;
}

/** The channels of the bridge. */
export const CLOUD_CHANNELS = {
  cloudStatus: 'cloud:status',
  connectCloud: 'cloud:connect',
  disconnectCloud: 'cloud:disconnect',
} as const;

/**
 * Checks the request that crossed the bridge.
 *
 * @param value whatever the screen sent
 * @returns the request
 * @throws TypeError if it is not two texts of a sensible length
 */
export function parseConnectCloudRequest(value: unknown): ConnectCloudRequest {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError('Expected a request to connect');
  }
  const { input, coreUrl } = value as Record<string, unknown>;
  if (typeof input !== 'string' || input.length > MAX_CLOUD_INPUT_LENGTH || typeof coreUrl !== 'string' || coreUrl.length > MAX_CLOUD_INPUT_LENGTH) {
    throw new TypeError(`Expected an input and an address of at most ${MAX_CLOUD_INPUT_LENGTH} characters`);
  }
  return { input, coreUrl };
}

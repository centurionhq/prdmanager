/** Names one agent turn, so «Detener» can stop that one on the server. */
export const newTurnId = (): string => Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');

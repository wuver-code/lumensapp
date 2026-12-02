// Lightweight end-to-end encryption helpers using WebCrypto.
// Each user generates an ECDH P-256 keypair on first launch. Public key is published
// to their profile; private key NEVER leaves the device (stored in localStorage).
// Messages are encrypted per-recipient using a shared AES-GCM key derived from ECDH.

const PRIV_KEY = "lumens.privKey.v1";
const PUB_KEY = "lumens.pubKey.v1";

async function exportJwk(key: CryptoKey) {
  return JSON.stringify(await crypto.subtle.exportKey("jwk", key));
}
async function importPriv(jwk: string) {
  return crypto.subtle.importKey("jwk", JSON.parse(jwk), { name: "ECDH", namedCurve: "P-256" }, true, ["deriveKey"]);
}
async function importPub(jwk: string) {
  return crypto.subtle.importKey("jwk", JSON.parse(jwk), { name: "ECDH", namedCurve: "P-256" }, true, []);
}

export async function ensureKeypair(): Promise<{ publicKey: string }> {
  let pub = localStorage.getItem(PUB_KEY);
  let priv = localStorage.getItem(PRIV_KEY);
  if (!pub || !priv) {
    const kp = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveKey"]);
    priv = await exportJwk(kp.privateKey);
    pub = await exportJwk(kp.publicKey);
    localStorage.setItem(PRIV_KEY, priv);
    localStorage.setItem(PUB_KEY, pub);
  }
  return { publicKey: pub };
}

async function deriveAes(theirPubJwk: string): Promise<CryptoKey> {
  const myPriv = await importPriv(localStorage.getItem(PRIV_KEY)!);
  const theirPub = await importPub(theirPubJwk);
  return crypto.subtle.deriveKey(
    { name: "ECDH", public: theirPub },
    myPriv,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

const b64 = (buf: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export async function encryptFor(theirPubJwk: string, plaintext: string) {
  const key = await deriveAes(theirPubJwk);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(plaintext));
  return { iv: b64(iv.buffer), ct: b64(ct) };
}

export async function decryptFrom(theirPubJwk: string, payload: { iv: string; ct: string }) {
  const key = await deriveAes(theirPubJwk);
  const pt = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: unb64(payload.iv) },
    key,
    unb64(payload.ct),
  );
  return new TextDecoder().decode(pt);
}

export type EncryptedMediaKey = { iv: string; ct: string };

export async function encryptMediaFor(theirPubJwk: string, plaintext: Blob): Promise<{
  ciphertext: Blob;
  fileIv: string;
  keyEnvelope: EncryptedMediaKey;
}> {
  const fileKey = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt", "decrypt"]);
  const fileIv = crypto.getRandomValues(new Uint8Array(12));
  const rawKey = await crypto.subtle.exportKey("raw", fileKey);
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: fileIv },
    fileKey,
    await plaintext.arrayBuffer(),
  );
  const keyEnvelope = await encryptFor(theirPubJwk, b64(rawKey));

  return {
    ciphertext: new Blob([ciphertext], { type: "application/octet-stream" }),
    fileIv: b64(fileIv.buffer),
    keyEnvelope,
  };
}

export async function decryptMediaFrom(
  theirPubJwk: string,
  ciphertext: Blob,
  fileIv: string,
  keyEnvelope: EncryptedMediaKey,
  mimeType: string,
): Promise<Blob> {
  const rawKey = unb64(await decryptFrom(theirPubJwk, keyEnvelope));
  const fileKey = await crypto.subtle.importKey("raw", rawKey, { name: "AES-GCM" }, false, ["decrypt"]);
  const plaintext = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: unb64(fileIv) },
    fileKey,
    await ciphertext.arrayBuffer(),
  );
  return new Blob([plaintext], { type: mimeType });
}

// ---- Backup / restore the device keypair so users can move between devices ----

export function exportKeypairBackup(): string {
  const pub = localStorage.getItem(PUB_KEY);
  const priv = localStorage.getItem(PRIV_KEY);
  if (!pub || !priv) throw new Error("No keypair on this device yet.");
  return JSON.stringify({ v: 1, kind: "lumens-e2ee-backup", pub, priv }, null, 2);
}

export async function importKeypairBackup(json: string): Promise<{ publicKey: string }> {
  const parsed = JSON.parse(json);
  if (parsed?.kind !== "lumens-e2ee-backup" || !parsed.pub || !parsed.priv) {
    throw new Error("This file is not a valid seyo! key backup.");
  }
  // Validate by importing
  await importPriv(parsed.priv);
  await importPub(parsed.pub);
  localStorage.setItem(PRIV_KEY, parsed.priv);
  localStorage.setItem(PUB_KEY, parsed.pub);
  return { publicKey: parsed.pub };
}

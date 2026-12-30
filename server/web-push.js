const encoder = new TextEncoder();
const trustedPushHosts = new Set(["fcm.googleapis.com", "updates.push.services.mozilla.com", "web.push.apple.com"]);

function base64url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function decodeBase64url(value) {
  const normalized = value.replaceAll("-", "+").replaceAll("_", "/");
  return Uint8Array.from(atob(normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=")), (character) => character.charCodeAt(0));
}

function encodeJson(value) {
  return base64url(encoder.encode(JSON.stringify(value)));
}

export function validatePushEndpoint(value) {
  if (typeof value !== "string" || value.length > 4096) throw new Error("push endpoint must be a valid HTTPS URL");
  let endpoint;
  try { endpoint = new URL(value); } catch { throw new Error("push endpoint must be a valid HTTPS URL"); }
  const trustedHost = trustedPushHosts.has(endpoint.hostname);
  if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password || endpoint.port && endpoint.port !== "443" || !trustedHost || endpoint.hash) {
    throw new Error("push endpoint is not an approved public push service");
  }
  return endpoint.toString();
}

export function validateVapidCredential(value) {
  const credential = typeof value === "string" ? JSON.parse(value) : value;
  const key = credential?.privateJwk;
  if (credential?.subject !== "https://hanix.mossmsp.com" || key?.kty !== "EC" || key?.crv !== "P-256" || !key.x || !key.y || !key.d) {
    throw new Error("Portal VAPID credential is invalid");
  }
  return { subject: credential.subject, privateJwk: key, publicKey: base64url(Uint8Array.from([4, ...decodeBase64url(key.x), ...decodeBase64url(key.y)])) };
}

export async function generateVapidCredential() {
  const keys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const privateJwk = await crypto.subtle.exportKey("jwk", keys.privateKey);
  return { subject: "https://hanix.mossmsp.com", privateJwk: { kty: privateJwk.kty, crv: privateJwk.crv, x: privateJwk.x, y: privateJwk.y, d: privateJwk.d } };
}

export async function sendPayloadFreePush(endpointValue, credentialValue, fetchImpl = fetch, now = Date.now()) {
  const endpoint = new URL(validatePushEndpoint(endpointValue));
  const credential = validateVapidCredential(credentialValue);
  const header = encodeJson({ typ: "JWT", alg: "ES256" });
  const payload = encodeJson({ aud: endpoint.origin, exp: Math.floor(now / 1000) + 12 * 60 * 60, sub: credential.subject });
  const signingInput = `${header}.${payload}`;
  const signingKey = await crypto.subtle.importKey("jwk", credential.privateJwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, signingKey, encoder.encode(signingInput));
  const token = `${signingInput}.${base64url(new Uint8Array(signature))}`;
  return fetchImpl(endpoint.toString(), {
    method: "POST",
    headers: { Authorization: `vapid t=${token}, k=${credential.publicKey}`, TTL: "60", Urgency: "normal" },
    signal: AbortSignal.timeout(5000),
  });
}

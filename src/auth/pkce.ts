/**
 * PKCE (RFC 7636) + CSRF state for Kaggle's authorization-code flow.
 * Kaggle only supports S256, and public clients must send the challenge.
 */
import crypto from "node:crypto";

export interface PkcePair {
  codeVerifier: string;
  codeChallenge: string;
  codeChallengeMethod: "S256";
}

function base64url(buf: Buffer): string {
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** RFC 7636 §4.1: 43–128 chars of [A-Za-z0-9-_]. 48 random bytes -> 64 chars. */
export function generateCodeVerifier(bytes = 48): string {
  return base64url(crypto.randomBytes(bytes));
}

export function codeChallengeFrom(verifier: string): string {
  return base64url(crypto.createHash("sha256").update(verifier, "ascii").digest());
}

export function createPkce(): PkcePair {
  const codeVerifier = generateCodeVerifier();
  return { codeVerifier, codeChallenge: codeChallengeFrom(codeVerifier), codeChallengeMethod: "S256" };
}

/** Kaggle requires state of 20–128 chars. */
export function createState(chars = 32): string {
  return base64url(crypto.randomBytes(chars)).slice(0, 43);
}

export function assertVerifierUsable(verifier: string): void {
  if (verifier.length < 43 || verifier.length > 128) {
    throw new Error(`code_verifier must be 43-128 chars (got ${verifier.length})`);
  }
  if (!/^[A-Za-z0-9\-_.~]+$/.test(verifier)) {
    throw new Error("code_verifier must be unreserved URI characters");
  }
}

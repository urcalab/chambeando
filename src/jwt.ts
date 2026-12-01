import { sign } from "node:crypto";

const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");

/** Un JWT firmado con RS256: la identidad de la persona para Vatio y el acceso a Firebase. */
export function signJwt(claims: Record<string, unknown>, privateKeyPem: string): string {
  const head = `${b64({ alg: "RS256", typ: "JWT" })}.${b64(claims)}`;
  return `${head}.${sign("RSA-SHA256", Buffer.from(head), privateKeyPem).toString("base64url")}`;
}

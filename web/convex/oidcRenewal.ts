import {
  authOidcHandoffResponseSchema,
  type AuthOidcHandoffResponse,
} from "@maudecode/cowtail-protocol";
import { type Infer, v } from "convex/values";

export const oidcRenewalReceipt = v.object({
  tokenHash: v.string(),
  refreshHash: v.string(),
  recoverUntil: v.number(),
  iv: v.bytes(),
  ciphertext: v.bytes(),
});

type RenewalReceipt = Infer<typeof oidcRenewalReceipt>;
type RenewalCredentials = { sessionToken: string; refreshToken: string };

async function receiptKey({ sessionToken, refreshToken }: RenewalCredentials) {
  // The previous credential pair can open the receipt. The stored hashes cannot.
  const material = new TextEncoder().encode(
    JSON.stringify(["cowtail-oidc-renewal-receipt-v1", sessionToken, refreshToken]),
  );
  const key = await crypto.subtle.digest("SHA-256", material);
  return await crypto.subtle.importKey("raw", key, "AES-GCM", false, ["encrypt", "decrypt"]);
}

export async function sealRenewalResponse(
  credentials: RenewalCredentials,
  response: AuthOidcHandoffResponse,
) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    await receiptKey(credentials),
    new TextEncoder().encode(JSON.stringify(response)),
  );
  return { iv: iv.buffer, ciphertext };
}

export async function openRenewalResponse(
  credentials: RenewalCredentials,
  receipt: RenewalReceipt,
) {
  const plaintext = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: receipt.iv },
    await receiptKey(credentials),
    receipt.ciphertext,
  );
  return authOidcHandoffResponseSchema.parse(JSON.parse(new TextDecoder().decode(plaintext)));
}

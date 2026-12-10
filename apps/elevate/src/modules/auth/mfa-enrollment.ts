import "server-only";

import { cookies } from "next/headers";
import { z } from "zod";
import { fieldCrypto } from "@/lib/crypto";

// The unfinished authenticator setup, kept so that a reload of /mfa shows the same QR code. Supabase never
// hands the key out again, so without this every reload had to delete the factor and make a new one: the
// code already scanned stopped working, and the person was emailed that a verification method was removed.
// Encrypted and bound to the person, readable by the server only, and gone after 15 minutes.

const COOKIE = "elevate_mfa_setup";
const LIFETIME_SECONDS = 15 * 60;

const schema = z.object({ factorId: z.string(), secret: z.string(), uri: z.string(), expiresAt: z.number() });

export type PendingEnrollment = { factorId: string; secret: string; uri: string };

const context = (userId: string) => `mfa_enrollment:${userId}`;

const options = (maxAge: number) => ({
  httpOnly: true,
  sameSite: "strict" as const,
  secure: process.env.NODE_ENV === "production",
  path: "/mfa",
  maxAge,
});

export async function readPendingEnrollment(userId: string): Promise<PendingEnrollment | null> {
  const stored = (await cookies()).get(COOKIE)?.value;
  if (!stored) return null;
  try {
    const { expiresAt, ...pending } = schema.parse(JSON.parse(fieldCrypto().decrypt(stored, context(userId))));
    return expiresAt > Date.now() ? pending : null;
  } catch {
    return null; // another person's, tampered with, or from a retired key
  }
}

export async function savePendingEnrollment(userId: string, pending: PendingEnrollment): Promise<void> {
  const payload = JSON.stringify({ ...pending, expiresAt: Date.now() + LIFETIME_SECONDS * 1000 });
  (await cookies()).set(COOKIE, fieldCrypto().encrypt(payload, context(userId)), options(LIFETIME_SECONDS));
}

export async function clearPendingEnrollment(): Promise<void> {
  (await cookies()).set(COOKIE, "", options(0));
}

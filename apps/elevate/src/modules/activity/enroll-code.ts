import { unstable_rethrow } from "next/navigation";

// What the "Add this computer" window keeps about a code. Runs in the browser, so it holds no secrets and no server imports.

export type EnrollCode = { code: string; expiresAt: number };
type Made = { ok: true; data: { code: string; validForSeconds: number } } | { ok: false; error: string };

/**
 * Asks for a code. The countdown starts when the code arrives, on this computer's own clock: comparing the server's expiry time with a
 * computer whose clock is wrong would show a new code as already expired. A request that gets no answer says what to do about it.
 */
export async function requestCode(create: () => Promise<Made>, now: () => number = Date.now): Promise<({ ok: true } & EnrollCode) | { ok: false; error: string }> {
  try {
    const result = await create();
    if (!result.ok) return result;
    return { ok: true, code: result.data.code, expiresAt: now() + result.data.validForSeconds * 1000 };
  } catch (error) {
    unstable_rethrow(error); // a redirect to sign-in must still happen
    return { ok: false, error: "Could not get a code. Check your internet connection, reload the page and try again." };
  }
}

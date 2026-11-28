// Where to write when you cannot get into ELEVATE. Pure.

export const DEFAULT_SUPPORT_EMAIL = "elitehelpdesk@ersva.com";

/** The support address for this deployment (SUPPORT_EMAIL), else the default. Safe in server and client components. */
export const supportAddress = (): string => process.env.SUPPORT_EMAIL?.trim() || DEFAULT_SUPPORT_EMAIL;

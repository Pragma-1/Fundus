export type OidcMock = {
  base: string;
  clientId: string;
  clientSecret: string;
  certFile: string;
  cert: Buffer;
  user: Record<string, unknown>;
  tamper: ((claims: Record<string, unknown>) => Record<string, unknown>) | null;
  sign: "ok" | "other" | "none" | "hs256";
  lastAuth: Record<string, string> | null;
  tokenRequests: number;
  close: () => Promise<void>;
  authorize: (url: string) => Promise<string | null>;
};
export function startOidcMock(opts?: {
  clientId?: string;
  clientSecret?: string;
  tls?: { key: Buffer; cert: Buffer; certFile: string };
}): Promise<OidcMock>;

export const PRO_KEY: string;
export const FREE_KEY: string;
export function fakeTranslate(text: string, target: string): string;
export type DeeplMock = {
  url: string;
  seen: { path: string; auth: string; body: Record<string, unknown> | null }[];
  mode: "ok" | "quota" | "busy" | "key" | "huge";
  keys: Set<string>;
  texts: () => string[];
  close: () => Promise<void>;
};
export function startDeeplMock(): Promise<DeeplMock>;

/** Public Testnet metadata origins permitted by the browser policy; not an asset endorsement. */
export const ASSET_INFORMATION_ORIGINS = ["https://testanchor.stellar.org"] as const;

export function allowsAssetInformationDomain(domain: string): boolean {
  return ASSET_INFORMATION_ORIGINS.some((origin) => origin === `https://${domain}`);
}

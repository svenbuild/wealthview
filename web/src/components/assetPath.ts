/** Address of an asset's detail page. */
export function assetPath(assetId: string): string {
  return `/assets/${encodeURIComponent(assetId)}`;
}

/** Address of the page of an account: the money of one currency on it. */
export function accountLink(accountId: string, assetId: string): string {
  return `/accounts/${encodeURIComponent(accountId)}/${encodeURIComponent(assetId)}`;
}

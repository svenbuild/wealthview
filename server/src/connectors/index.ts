// Connector registry. A new source = a new folder + one line here (and its kind in shared SOURCE_KINDS).
import type { Connector, SourceKind } from '@wealthview/shared';
import { demoSourceData } from '../demo/story';
import { createFakeConnector, type FakeSourceData } from './fake/index';
import { finanzenInvestConnector } from './finanzeninvest/index';
import { onekeyConnector } from './hardwarewallet/index';
import { krakenConnector } from './kraken/index';
import { raiffeisenConnector } from './raiffeisen/index';
import { revolutConnector } from './revolut/index';
import { revolutxConnector } from './revolutx/index';

export const connectors: Record<SourceKind, Connector> = {
  kraken: krakenConnector,
  revolutx: revolutxConnector,
  onekey: onekeyConnector,
  revolut: revolutConnector,
  raiffeisen: raiffeisenConnector,
  finanzeninvest: finanzenInvestConnector,
};

const NO_DATA: FakeSourceData = { accounts: [], balances: [], entries: [] };
const demoData: Partial<Record<SourceKind, FakeSourceData>> = demoSourceData;

/** Demo mode: every source kind maps to the fake connector serving the demo story of that kind (none for kinds the story lacks). */
export const demoConnectors = Object.fromEntries(
  Object.values(connectors).map((connector) => [connector.kind, createFakeConnector(connector, demoData[connector.kind] ?? NO_DATA)]),
) as Record<SourceKind, Connector>;

export function connectorRegistry(demo: boolean): Record<SourceKind, Connector> {
  return demo ? demoConnectors : connectors;
}

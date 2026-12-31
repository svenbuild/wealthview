// The public part of the key pair the server made: it is all the provider gets.
import type { SourceKind } from '@wealthview/shared';
import { useApi } from '../../../api/useApi';
import { PageState } from '../../../components/layout/Page';
import { CopyKey } from './Steps';

export function PublicKey({ kind, fileName }: { kind: SourceKind; fileName?: string }) {
  const key = useApi('publicKey', { params: { kind } });
  return (
    <>
      <PageState loading={key.loading} error={key.error} quiet />
      {key.data ? <CopyKey label="Public key" value={key.data.publicKey} fileName={fileName} /> : null}
    </>
  );
}

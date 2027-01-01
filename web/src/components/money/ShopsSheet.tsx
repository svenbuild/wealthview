// The shops the app does not know: a category picked, or with an AI set up a few words it makes one of. It counts for every payment
// there, old and new, and is never asked again.
import { useState } from 'react';
import type { ShopAnswerRequest, ShopAnswerResponse, SpendingCategory, UnknownShop, UnknownShopsResponse } from '@wealthview/shared';
import { apiRequest } from '../../api/client';
import { Select } from '../layout/Select';
import { Sheet } from '../layout/Sheet';
import { ActionNote, useAction } from '../manage/manage';
import { Value } from '../Value';

/** What was made of the words; also said in the booking's editor. */
export const answerText = ({ name, category, problem }: ShopAnswerResponse) => (category ? `${name}: ${category.name}` : problem ? `${name}: saved. ${problem} (Settings, AI)` : `${name}: saved, and will be sorted as soon as possible`);

interface ShopsSheetProps extends UnknownShopsResponse {
  onClose(): void;
  onChanged(): void;
}

export function ShopsSheet({ shops, categories, words, onClose, onChanged }: ShopsSheetProps) {
  // As it was when it opened: a sorted one stays, to be changed.
  const [shown] = useState(shops);
  return (
    <Sheet title="What kind of shops are these?" onClose={onClose}>
      <ul className="list shop-list">
        {shown.map((shop) => (
          <Shop key={shop.entryId} shop={shop} categories={categories} hasWords={words} onChanged={onChanged} />
        ))}
      </ul>
    </Sheet>
  );
}

function Shop({ shop, categories, hasWords, onChanged }: { shop: UnknownShop; categories: SpendingCategory[]; hasWords: boolean; onChanged(): void }) {
  const [words, setWords] = useState(shop.text ?? '');
  const [answer, setAnswer] = useState<ShopAnswerResponse | null>(null);
  const action = useAction();
  const send = (body: ShopAnswerRequest) =>
    action.run(async () => {
      setAnswer(await apiRequest('answerShop', { params: { entryId: shop.entryId }, body }));
      onChanged();
      return null;
    });
  // A category the AI made is not in the list yet.
  const list = answer?.category && !categories.some((item) => item.id === answer.category!.id) ? [...categories, answer.category] : categories;
  return (
    <li>
      <b>{shop.name}</b>
      <Value value={shop.amount} format="money" />
      <Select aria-label={`Category of ${shop.name}`} value={answer?.category?.id ?? ''} disabled={action.busy} onChange={(event) => void send({ category: event.target.value })}>
        <option value="" disabled>
          Category
        </option>
        {list.map((item) => (
          <option key={item.id} value={item.id}>
            {item.name}
          </option>
        ))}
      </Select>
      {hasWords ? (
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void send({ text: words });
        }}
      >
        <input value={words} maxLength={200} placeholder="or describe it" aria-label={`Description of ${shop.name}`} onChange={(event) => setWords(event.target.value)} />
        <button type="submit" disabled={action.busy || words.trim() === ''}>
          {action.busy ? 'Sorting' : 'Send'}
        </button>
      </form>
      ) : null}
      {answer ? <p role="status">{answerText(answer)}</p> : null}
      <ActionNote action={action} />
    </li>
  );
}

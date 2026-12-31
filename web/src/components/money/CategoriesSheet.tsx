// The categories of spending: other names, new ones, and the user's own ones deleted.
import { useState } from 'react';
import type { SpendingCategory } from '@wealthview/shared';
import { apiRequest } from '../../api/client';
import { Icon } from '../layout/icons';
import { Sheet } from '../layout/Sheet';
import { ActionNote, useAction } from '../manage/manage';

interface CategoriesSheetProps {
  categories: SpendingCategory[];
  onClose(): void;
  onChanged(): void;
}

export function CategoriesSheet({ categories, onClose, onChanged }: CategoriesSheetProps) {
  const [name, setName] = useState('');
  const action = useAction();
  const store = (task: () => Promise<unknown>) =>
    action.run(async () => {
      await task();
      onChanged();
      return null;
    });
  const rename = (category: SpendingCategory, next: string) => {
    if (next !== '' && next !== category.name) void store(() => apiRequest('renameCategory', { params: { categoryId: category.id }, body: { name: next } }));
  };
  return (
    <Sheet title="Categories" onClose={onClose}>
      <ul className="list category-names">
        {categories.map((category) => (
          <li key={category.id}>
            <input key={category.name} defaultValue={category.name} maxLength={40} aria-label={`Name of ${category.name}`} onBlur={(event) => rename(category, event.target.value.trim())} />
            {category.own ? (
              <button type="button" className="quiet" aria-label={`Delete ${category.name}`} disabled={action.busy} onClick={() => store(() => apiRequest('deleteCategory', { params: { categoryId: category.id }, body: {} }))}>
                <Icon name="Close" size={18} />
              </button>
            ) : null}
          </li>
        ))}
        <li>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void store(() => apiRequest('addCategory', { body: { name } })).then((done) => done && setName(''));
            }}
          >
            <input value={name} maxLength={40} placeholder="New category" aria-label="New category" onChange={(event) => setName(event.target.value)} />
            <button type="submit" className="primary" disabled={action.busy || name.trim() === ''}>
              Add
            </button>
          </form>
        </li>
      </ul>
      <ActionNote action={action} />
    </Sheet>
  );
}

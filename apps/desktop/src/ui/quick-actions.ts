import { groupPrice } from './model-price';
import { modelTitle } from './model-title';
import type { CatalogModel } from './model-types';

export type QuickItem = { id: string; label: string };
export const QUICK_KIND = {
  PAGE: 'page',
  CHAT: 'chat',
  MODEL: 'model',
} as const;
type QuickKind = (typeof QUICK_KIND)[keyof typeof QUICK_KIND];
export type QuickAction = QuickItem & { key: string; kind: QuickKind };

export function quickActions(
  lists: Readonly<Record<'pages' | 'chats' | 'models', readonly QuickItem[]>>,
  query: string,
): readonly QuickAction[] {
  const needle = query.trim().toLowerCase();
  const matches = (items: readonly QuickItem[], kind: QuickKind) =>
    items
      .filter(({ label }) => label.toLowerCase().includes(needle))
      .map(({ id, label }) => ({ id, label, kind, key: kind + '-' + id }));
  const pages = matches(lists.pages, QUICK_KIND.PAGE);
  const chats = matches(lists.chats, QUICK_KIND.CHAT);
  const models = matches(lists.models, QUICK_KIND.MODEL);
  return needle
    ? [...pages, ...models, ...chats]
    : [...pages, ...chats, ...models];
}

export function quickModels(models: readonly CatalogModel[]) {
  return [...new Set(models.map(({ name }) => name))].map((name) => {
    const offers = models.filter((model) => model.name === name);
    return {
      id: name,
      label: modelTitle(name),
      detail: groupPrice(offers),
      listing: offers[0],
      free: offers.find((offer) => offer.free),
    };
  });
}

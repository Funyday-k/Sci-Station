import { requestJSON } from "./api-client";

export interface FavoriteChange {
  model_id: string;
  favorite: boolean;
}

export type ModelFavorites = (change?: FavoriteChange) => Promise<string[]>;

// A picker can close while a save is in flight. A different seat that opens
// immediately afterwards must read the result, even across a route change.
let pendingWrite: Promise<void> = Promise.resolve();
// Keep an unacknowledged change in this workspace document only. Another
// picker must be able to offer a retry if the first one has already closed.
const unsaved = new Map<string, FavoriteChange>();

export function unconfirmedFavorite(ids: ReadonlySet<string>, available: (id: string) => boolean) {
  let retry: FavoriteChange | undefined;
  for (const [id, change] of unsaved) {
    if (ids.has(id) === change.favorite) unsaved.delete(id);
    else if (!retry && available(id)) retry = change;
  }
  return retry;
}

export const workspaceModelFavorites: ModelFavorites = (change) => {
  const result = pendingWrite.then(async () => {
    const response = await requestJSON<{ model_ids: string[] }>("/api/studio/model-favorites", {
      trusted: true, body: change,
    });
    if (!Array.isArray(response?.model_ids) || !response.model_ids.every(id => typeof id === "string")) {
      throw new Error("Invalid workspace model favorites");
    }
    return response.model_ids;
  });
  if (change) pendingWrite = result.then(() => {
    unsaved.delete(change.model_id);
  }, () => { unsaved.set(change.model_id, change); });
  return result;
};

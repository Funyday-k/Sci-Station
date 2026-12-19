import { requestJSON } from "./api-client";

export interface FavoriteChange {
  model_id: string;
  favorite: boolean;
}

export type ModelFavorites = (change?: FavoriteChange) => Promise<string[]>;

// A picker can close while a save is in flight. A different seat that opens
// immediately afterwards must read the result, even across a route change.
let pendingWrite: Promise<void> = Promise.resolve();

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
  if (change) pendingWrite = result.then(() => {}, () => {});
  return result;
};

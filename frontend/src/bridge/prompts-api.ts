import { requestJSON } from "@/bridge/api-client";

const PROMPT_SETTINGS_PATH = "/api/studio/prompt-settings";

export type PromptSurface = "planner" | "tool_loop" | "paper_summary";

export interface PromptTemplateDraft {
  id: string;
  surface: PromptSurface;
  title: string;
  description?: string;
  system?: string;
  body: string;
  enabled: boolean;
  active: boolean;
}

export interface PromptTemplate extends PromptTemplateDraft {
  version: number;
  digest: string;
}

export interface PromptLibrary {
  schema_version: number;
  revision: number;
  templates: PromptTemplate[];
}

export type PromptChangeInput = { revision: number } & (
  | { action: "edit" | "suggest"; template: PromptTemplateDraft }
  | { action: "restore"; template: Pick<PromptTemplateDraft, "surface"> }
  | { action: "remove"; template: Pick<PromptTemplateDraft, "id" | "surface"> }
);

export interface PromptReviewChange {
  before: PromptTemplate | null;
  after: PromptTemplate | null;
}

export interface PromptReview {
  id: string;
  surface: PromptSurface;
  source: string;
  rationale: string;
  changes: PromptReviewChange[];
}

export interface PromptReviewDecision {
  id: string;
  action: "apply" | "discard";
}

export interface PromptAuthorTurn {
  role: "user" | "assistant";
  text: string;
}

export interface PromptAuthorDraft {
  title: string;
  description: string;
  system: string;
  body: string;
}

export interface PromptAuthorInput {
  revision: number;
  surface: PromptSurface;
  template_id: string;
  project: string;
  model: string;
  effort: string;
  language: "zh-Hans" | "en";
  turns: PromptAuthorTurn[];
  prior_draft?: PromptAuthorDraft;
}

export interface PromptAuthorResult {
  message: string;
  draft?: PromptAuthorDraft;
}

export function fetchPromptLibrary(): Promise<PromptLibrary> {
  return requestJSON<PromptLibrary>(PROMPT_SETTINGS_PATH);
}

export function previewPromptChange(input: PromptChangeInput): Promise<PromptReview> {
  return requestJSON<PromptReview>(PROMPT_SETTINGS_PATH + "/preview", { body: input });
}

export function decidePromptReview(input: PromptReviewDecision): Promise<PromptLibrary> {
  return requestJSON<PromptLibrary>(PROMPT_SETTINGS_PATH + "/decision", { body: input });
}

export function authorPromptTurn(input: PromptAuthorInput, signal?: AbortSignal): Promise<PromptAuthorResult> {
  return requestJSON<PromptAuthorResult>(PROMPT_SETTINGS_PATH + "/author", { body: input, signal });
}

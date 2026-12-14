export interface ApiOperation {
  path: string;
  method: string;
  summary: string;
  parameters: { name: string; location: string; required: boolean }[];
  requestTypes: string[];
  requestRequired: boolean;
  statuses: string[];
  responseTypes: string[];
}

export function groupsFor(contract: unknown): Map<string, ApiOperation[]>;

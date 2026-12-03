export interface ModelEntry {
  model: string;
  baseUrl: string;
}

export function resolveModel(
  role: string,
  map: Record<string, ModelEntry>,
  deps?: { logger?: { warn: (e: unknown) => void } }
): ModelEntry {
  const entry = map[role];
  if (entry !== undefined) {
    return entry;
  }

  const reasonEntry = map['reason'];
  if (reasonEntry === undefined) {
    throw new Error(`[llm-router] map['reason'] missing — internal invariant violated`);
  }

  deps?.logger?.warn({
    event: 'llm.routing.fallback',
    requested: role,
    used: 'reason',
  });

  return reasonEntry;
}

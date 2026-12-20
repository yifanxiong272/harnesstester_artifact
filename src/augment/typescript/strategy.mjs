export const DEFAULT_STRATEGY = "contract_directed";
export const STRATEGIES = [DEFAULT_STRATEGY, "contract_agnostic", "guidance_only", "retriever_only"];

export function isContractDirected(strategy = DEFAULT_STRATEGY) {
  if (!STRATEGIES.includes(strategy)) {
    throw new Error(`Unknown augmentation strategy: ${strategy}`);
  }
  return strategy === DEFAULT_STRATEGY;
}

export function usesGuidance(strategy = DEFAULT_STRATEGY) {
  return isContractDirected(strategy) || strategy === "guidance_only";
}

export function allowsContext(strategy = DEFAULT_STRATEGY) {
  return isContractDirected(strategy) || strategy === "retriever_only";
}

export function acceptancePolicyFor(strategy = DEFAULT_STRATEGY) {
  return isContractDirected(strategy) ? "passing_subset" : "candidate_atomic";
}

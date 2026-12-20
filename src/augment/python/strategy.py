DEFAULT_STRATEGY = "contract_directed"
STRATEGIES = (DEFAULT_STRATEGY, "contract_agnostic", "guidance_only", "retriever_only")


def is_contract_directed(strategy: str = DEFAULT_STRATEGY) -> bool:
    if strategy not in STRATEGIES:
        raise ValueError(f"unknown augmentation strategy: {strategy!r}")
    return strategy == DEFAULT_STRATEGY


def uses_guidance(strategy: str = DEFAULT_STRATEGY) -> bool:
    return is_contract_directed(strategy) or strategy == "guidance_only"


def allows_context(strategy: str = DEFAULT_STRATEGY) -> bool:
    return is_contract_directed(strategy) or strategy == "retriever_only"


def acceptance_policy_for(strategy: str = DEFAULT_STRATEGY) -> str:
    return "passing_subset" if is_contract_directed(strategy) else "candidate_atomic"

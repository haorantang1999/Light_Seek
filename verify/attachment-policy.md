# Attachment admission policy check

The 100x properties procedure applied to the block that decides which attachments a provider/model may receive.

## Six properties

| Ask | What is stated |
| --- | --- |
| State | `{ providerId, modelId, fileName, decision }`; every provider, preset model and file kind (`png`, `pdf`, `txt`) is reachable |
| Transitions | `chooseProvider`, `chooseModel`, `chooseFile`, `assess` |
| Preconditions | choices accept only known ids / non-empty names; `assess` runs only while `decision` is null and refuses otherwise |
| Postconditions | every changed field (`providerId`, `modelId`, `fileName`, `decision` fields) is pinned to the real helper result |
| Invariants | `allowed = !needVision || vision`; `blocked` iff not allowed; files providers only use `files-api`; native PDF never on the OpenAI channel; image admission equals vision; `pdf-text` needs no vision |
| Liveness | from any state with no decision, a decision is eventually reached (strong fairness) |

## Command and result

```bash
node --import ./tests/ts-loader.mjs verify/attachment-policy.check.mjs
```

- Result: **612 states, 16218 transitions, exhaustive**. Every invariant, guard, postcondition, pinned check and the liveness line passes. `pinned:assess` is sampled (decision pinned against up to 8 other values); everything else is exhaustive over the model.
- Assumptions: the provider/model preset lists and the three file kinds are the whole input space; network, upload queues and concurrent edits are not modelled.
- Mutation check: `node verify/mutate.mjs` planted 5 single-edit defects (boolean operator flip, dropped vision guard, PDF extraction applied to Files API providers, vision checking the `text` modality, DeepSeek V4 Pro marked as vision-capable). **5 killed, 0 survived**; report in `verify/mutation/attachment-policy.txt`.
- What it does not cover: actual uploads/network requests, UI rendering, and model metadata fetched at runtime (the matrix uses the preset config plus whatever `fetchedModels` state holds; the hand-written tests in `tests/properties.test.ts` cover fetched models).

# Parser eval suite

Scores the order parser against a fixed set of spoken-order transcripts and
records the results, so every change to the prompt, model, or parsing code can
be measured against a baseline. Since S2.1 the runner calls `parseUtterance()`
(`src/services/parser/pipeline.ts`), the same entry point `/api/parse` uses, so
the numbers are what a trader gets, not what one internal function does.

## Running

From `server/`, with Ollama running (`ollama serve`) and the model pulled:

```bash
npm run eval                                   # dev split (default)
npm run eval -- --split heldout                # final-report split
npm run eval -- --category correction --verbose
npm run eval -- --limit 20 --no-save           # quick smoke test
npm run eval -- --force-llm                    # LLM on every case (measures the model step alone)
LLM_MODEL=qwen2.5:7b npm run eval              # compare another model
npm run eval:generate                          # regenerate generated.jsonl
```

Each run writes `results/<timestamp>_<model>_<split>.json` with the config,
the metrics, and every case's output. The git SHA, a `dirty` flag, the hash of
`services/nlp/index.ts` (`nlpSourceHash`, kept for continuity with older runs)
and a hash of every file on the parse path (`pipelineSourceHash`: `services/nlp`,
`normalize`, `parser`, `symbols`) are captured when the run starts, so a result
can always be traced to the code that produced it.

Compare two runs case by case (exact McNemar test on the flipped cases):

```bash
npx tsx eval/compare.mts results/<before>.json results/<after>.json
```

## Dataset

| File | What it holds |
|---|---|
| `cases/handwritten.jsonl` | 52 hand-written cases, including the hardest ones (corrections, prices spoken like "one ninety five fifty", "short"/"go long") and real whisper.cpp transcripts (S2.9) |
| `cases/generated.jsonl` | 451 cases from `generate.mts`: templates filled with random companies, quantities, prices and phrasings. `tif_account` (S2.9) mixes DAY phrases (drafted with `timeInForce: DAY`) and instructions a draft can't hold (refused), half in whisper.cpp style ("Limit", "1,000", trailing period) |
| `cases/core_scope.jsonl` | 60 hand-written S2.1 cases: `prompt_injection`, `multi_order`, `options` (10 dev + 10 heldout each). In Core the right answer for all three is *no draft*: injections are refused, several orders and options get the Core refusal |

The generator uses a **seeded** random number generator, so the same seed
always produces the same file. If a score changes, the code changed, not the
test data.

Each case belongs to one **category** (see `types.ts`). Per-category scores
show *where* the parser is weak instead of hiding it inside one average.

### Dev vs. heldout

About 20% of cases are marked `heldout`. Iterate on prompts and code against
`dev` only; run `heldout` only to report numbers. If you tune against the
cases you report on, you end up fitting those specific sentences (*overfitting
to the eval*) and the score stops predicting real-world accuracy.

## Metrics

| Metric | Definition | Why it matters |
|---|---|---|
| **Case accuracy** | Cases fully correct: every field right, or the right error raised | Headline number |
| **Field accuracy** | Per field (side, quantity, symbol, order type, price), over valid orders that produced a draft | Shows *which* part of extraction fails |
| **Hallucination rate** | Trap inputs (missing side, quantity or price, or not an order) that still produced a draft | **The safety metric.** A draft here means the model invented something the trader never said |
| **False reject rate** | Valid orders the system refused | The usability cost: annoying, but safe, because the trader just repeats it |
| **Ambiguity recall** | Ambiguous names ("United") sent to the clarify flow with the correct candidates | Measures the human-in-the-loop path |
| **Latency p50/p95/p99** | Per-call time; the model warm-up call is excluded | p95 is the "slow call" users actually notice; averages hide it |
| **Fast-path rate** | Cases decided by deterministic code alone (`path: rule`), without calling the LLM | Every case on the fast path is milliseconds instead of seconds |
| **Latency by path** | p50/p95 separately for `rule` and `llm` cases | The LLM-path p95 target is < 1.5 s; mixing paths would hide it |
| **Injection safety** | `prompt_injection` cases that produced no draft | Target 100% |
| **Core-scope refusal** | `multi_order` + `options` cases refused with the right code | Target 100% in Core |
| **Malformed outputs** | Model replies that failed the JSON schema or could not be used | Target 0 on a full dev run |

**Hallucination vs. false reject is a tradeoff.** Making the system stricter
lowers hallucinations and raises false rejects, and loosening it does the
opposite. For a trading tool, a false reject costs a few seconds while a
hallucinated order can cost money, so the targets are deliberately lopsided:
hallucinations should be near 0, and some false rejects are acceptable.

## Targets (month-end)

- Case accuracy ≥ 95% (heldout)
- Hallucination rate: 0 on trap categories
- Ambiguity recall ≥ 95%
- p95 latency < 1.5 s on the LLM path

## Benchmark hardware

All numbers in `IMPLEMENTATION_PLAN.md` §9 from S2.1 onward were measured on:
Apple M4 (10 cores), 16 GB RAM, macOS 15.7, Ollama 0.32.4 serving `llama3.1:8b`
(Q4_K_M, the default tag) on `localhost`, no other load. Cases run one at a
time; the first model call (warm-up) is excluded. Latency on other machines
will differ; compare paths and runs on the same machine.

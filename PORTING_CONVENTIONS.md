# Porting Conventions: strands_evals (Python) → evals-ts (TypeScript)

This is a **complete, faithful 1:1 port**. Every Python source file maps to one TS file;
every Python test file maps to one TS test file with the same tests.

## Source of truth

- Python: `/Volumes/workplace/strands/src/evals/src/strands_evals/**`
- Python tests: `/Volumes/workplace/strands/src/evals/tests/strands_evals/**`
- TS target: `/Volumes/workplace/strands/src/evals-ts/src/**`

## File mapping

- One Python `.py` → one TS file, kebab-case name:
  `correctness_evaluator.py` → `correctness-evaluator.ts`,
  `test_correctness_evaluator.py` → `correctness-evaluator.test.ts`.
- Python `__init__.py` → `index.ts` in the same directory, re-exporting the same public names.
- Directory layout mirrors Python exactly (e.g. `evaluators/prompt_templates/correctness/` →
  `evaluators/prompt-templates/correctness/`).
- Place each test file NEXT TO the module it tests, mirroring the Python `tests/` tree under `src/`.
  (e.g. Python `tests/strands_evals/types/test_trace.py` → TS `src/types/trace.test.ts`.)

## Naming

- **Identifiers: idiomatic camelCase.** `expected_output` → `expectedOutput`, `test_pass` → `testPass`,
  `_get_last_turn` → `getLastTurn` (drop Python's leading-underscore privacy; use TS `private`/`protected`
  or a trailing convention only where a test needs access — prefer `protected` + a test subclass).
- **Class names: identical** (`CorrectnessEvaluator`, `EvaluationReport`).
- **Enum member VALUES: identical strings** (`"Perfectly Correct"`). Enum member keys: PascalCase
  (`CorrectnessScore.PerfectlyCorrect = 'Perfectly Correct'`).
- **JSON / wire format: snake_case** — `toJSON()` emits snake_case keys, `fromJSON()`/`validate()` accept
  snake_case (and tolerate camelCase). This preserves file/report compatibility with Python.
- Module-level constants keep their Python name (e.g. `DEFAULT_BEDROCK_MODEL_ID`).

## Type mapping

- Python `Enum(str, Enum)` → TS `enum` (string-valued).
- Python `TypedDict` → TS `interface` (+ optional runtime normalizer if a test needs it).
- Python `BaseModel` **data model** → TS **class** with:
  - constructor taking a single options object (camelCase keys),
  - instance fields, defaults applied with `??`,
  - runtime validation ONLY where Python has a validator / where a test asserts it
    (throw `Error`/`TypeError` — Python raises `ValueError`/`ValidationError`; tests use `pytest.raises(ValueError)`),
  - `toJSON()` and `static fromJSON()` / `static validate()` where serialization is used or tested
    (`model_dump` → `toJSON`, `model_validate` → `fromJSON`/`validate`, `model_dump_json` → `JSON.stringify(x.toJSON())`,
    `model_validate_json` → `fromJSON(JSON.parse(s))`).
- Python `BaseModel` used purely as an **LLM structured-output schema** → keep a **zod schema**
  (the SDK's `invoke(..., { structuredOutputSchema })` needs zod). If the same type is ALSO constructed
  directly in tests, provide BOTH a class and a `zod` schema, or a class with a `.schema` static.
- `Model | str | None` (strands model) → `Model | string | null`.

## Async

- Python sync methods that call the LLM (`agent(prompt, structured_output_model=...)`) → TS `async`
  returning `Promise`, using `Agent.invoke(prompt, { structuredOutputSchema })`. `evaluate()` stays sync
  where Python is sync EXCEPT it must call the model — see existing `Evaluator.invokeStructured`.
  Follow the existing evaluator base-class pattern already in `src/evaluators/evaluator.ts`.
- `asyncio.to_thread` / `run_async` → just `await` in TS.
- Node has **no synchronous network I/O**: methods that download over HTTP (e.g. `ImageData.toBytes`) are
  `async` in TS even though Python is sync. This is the one allowed structural deviation; document it in a comment.

## LLM judge testing pattern (CRITICAL)

Python mocks the SDK Agent: `@patch("...module.Agent")` then sets
`mock_result.structured_output = SomeRating(...)`.
In TS, the evaluator calls `new Agent(config).invoke(prompt, { structuredOutputSchema })` and reads
`result.structuredOutput`. Mock it with vitest:

```ts
import { Agent } from '@strands-agents/sdk'
vi.mock('@strands-agents/sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@strands-agents/sdk')>()
  return { ...actual, Agent: vi.fn() }
})
// in test:
vi.mocked(Agent).mockImplementation(() => ({ invoke: async () => ({ structuredOutput: {...} }) }) as any)
```

Prefer injecting via the evaluator's existing structured-output helper. Match Python's asserted score/label/reason.

## Comments / docstrings

- Port every Python docstring to a JSDoc `/** ... */` on the class/method, preserving wording.
- Port inline `#` comments to `//` at the same location with the same text.

## Tests

- Translate EVERY Python test function to a vitest `test(...)`/`it(...)`. Keep the same test names
  (snake_case Python name → readable string). `pytest.mark.parametrize` → `test.each([...])`.
  `pytest.fixture` → a local factory function or `beforeEach`. `pytest.raises(X, match="msg")` →
  `expect(() => ...).toThrow(/msg/)`.
- Do NOT invent tests that Python doesn't have; do NOT drop tests Python has.
- A ported test must exercise the same behavior as the Python original (legitimate, not trivially true).

## Verification (each subsystem, before reporting done)

1. `npx tsc --noEmit` is clean for your files.
2. `npx vitest run <your test files>` all pass.
3. Compare each ported file to its Python source method-by-method; confirm no missing methods/fields.

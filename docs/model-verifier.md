# Model verifier

The model verifier checks whether a seller serves the model it declares. It
behaves as an ordinary buyer: it asks a seller's free offer a fixed, versioned
set of challenge prompts, then rereads every answer with the declared model run
by the verifier itself. An answer that the declared model would almost never
write is evidence of another model. The outcome for one seller, model and
challenge set version is `pass`, `fail` or `inconclusive`, signed by the
verifier key.

This page records the design: the chosen signal, the rule and its thresholds,
how references are produced, and the measured error rates. It covers detecting a
seller that serves a different model than it declares. Quantization, inflated
usage, a false context length, paid offers and any use of the result in
discovery or routing are out of scope; see [Limits](#limits).

**Status.** The command `pnpm model-verifier`, the challenge set `gyblos-text`
version 1 and the signed record (`@gyblos/protocol/model-verification`) ship
with the `apps/model-verifier` app; in a checkout without that app they are
design only. Still design, not built: private or rotating challenge sets, paid
verification, and any use of a result in discovery, routing, payments or the
public metrics, none of which reads a verification result today.

## Why not the other candidate signals

**Identical tokens at temperature 0.** Only the Ollama engine adapter generates
with temperature 0 and a fixed seed, and it serves only `qwen3-0.6b`. Every
other Qwen3 size is served through the OpenAI-compatible engine, which sends no
temperature or seed, so the engine samples with its own defaults (Ollama's Qwen3
defaults are temperature 0.6, top-k 20, top-p 0.95). The same prompt sent three
times to an honest local seller returned three different answers. Published
audits also report that greedy decoding does not reproduce across serving
stacks: agreement for the same weights on different providers can fall below 5 %
(Cai et al., _Are You Getting What You Pay For?_, 2025). Exact agreement would
make honest sellers fail, so it is not a signal here.

**Prompt token counts against a pinned tokenizer.** Every Qwen3 size in the
model catalog shares one tokenizer and chat template
(`packages/protocol/src/models.ts`), so a count cannot tell `qwen3-0.6b` from
`qwen3-32b`. It could only catch a seller that serves another model family, and
the chosen signal already catches that. Token counts are not an identity signal.
Separately, the verifier recounts every seller answer with the pinned tokenizer
and does not score one over the requested output limit; that closes a
length-dilution escape but says nothing by itself about which model wrote the
answer.

**Throughput.** Tokens per second depend on the seller's hardware, load and
batching as much as on model size. A large GPU serving a small model looks like
a fast large model. Throughput is not part of the verdict.

## Chosen signal: rereading with the declared model

For each answer the verifier picks up to 24 points just before a word (a space
followed by a letter or digit, not after another space). The points are drawn
after the answer arrives, from a secret 32-byte nonce made for each run, so a
seller cannot know them in advance; the nonce is published in the result. At
each point it gives the declared model the exact rendered prompt plus the
seller's answer up to that point, asks for one token at temperature 0 and reads
its 20 most likely next tokens with their log probabilities. The point is a
**deviation** when no candidate is a prefix of the seller's continuation, or the
most probable candidate that is has a probability below 0.1 % (1,000 parts per
million). An answer that contains a chat template marker such as `<|im_end|>` is
not scored and counts as unanswered, because those markers could steer the
reference. An answer whose pinned-tokenizer recount exceeds the requested
`maxTokens` is also not scored and counts as unanswered. A point where the
declared model's most likely next token ends the answer is not counted: Ollama
returns no probabilities there, so the point says nothing either way.

Reference responses are read with a one MiB body cap. An over-limit, incomplete
or malformed response envelope is invalid reference data, not a deviation by the
seller; this includes an empty, incomplete or malformed candidate list. A
complete list can contain empty display strings for non-matching low-probability
alternatives, such as control or incomplete UTF-8 tokens; those entries are
ignored. An empty alternative at or above the deviation probability floor is
ambiguous when it could change the point's binary deviation decision: no
non-empty candidate matches the continuation at or above that floor. An empty
alternative is ignored when a non-empty match already makes the point
non-deviant, and a list with no usable non-empty token is invalid.
Candidate-list requests retry failures to obtain a well-formed response,
including connection, timeout and HTTP-status failures. If they do not recover,
or a complete list is ambiguous as above, the run stops with
`REFERENCE_UNAVAILABLE` and does not issue a signed result. Ollama's display
strings do not always preserve raw token bytes, so byte-level token fidelity
remains a reference-runtime limitation.

This approach needs no log probabilities from the seller and no protocol change,
it tolerates sampling, and it works for any engine that serves an open-weight
catalog model. An honest seller sampling from the declared model almost never
picks a token that the same model gives less than 0.1 %; a smaller model often
does.

### Decision rule

The rule is fixed by challenge set `gyblos-text` version 1: 30 prompts in
English and Spanish (explanations, code, JSON, SQL, short creative text), at
most 200 output tokens each, reasoning off. A free offer whose per-request
output cap is below 200 tokens refuses every quote, so its run is
`inconclusive`.

The unit of the test is the **answer**, not the check. The 24 checks of one
answer read the same generated text, so they are not independent, and a binomial
bound over pooled checks would not bound how often an honest seller fails a run.
Each answer is a separate request and a separate generation, so an answer is
**deviant** when at least one of its checks is a deviation, and the test counts
deviant answers.

| Parameter                              | Value                            |
| -------------------------------------- | -------------------------------- |
| Checks per answer                      | up to 24                         |
| Reference candidates                   | top 20 next tokens               |
| Deviation probability floor            | 0.1 %                            |
| Assumed honest rate of deviant answers | 12 %                             |
| False positive bound per run           | 0.01 % (1 in 10,000 honest runs) |
| Minimum checks for `pass`              | 480                              |

`failAt` is the smallest number of deviant answers whose probability under a
binomial distribution over the scored answers, with the assumed honest rate, is
at most 0.01 %. With 30 answers it is 12. An empty answer, one over the output
token limit, or one with no point left to check counts as unanswered.

- `fail`: deviant answers ≥ `failAt`. This holds even when prompts went
  unanswered, because `failAt` is computed for the answers actually scored.
- `inconclusive`: not a fail, but a prompt went unanswered or fewer than 480
  checks were made.
- `pass`: not a fail, every prompt answered and at least 480 checks.

A seller cannot skip the prompts it is unsure about and still pass, and each run
asks for quotes from a new, unrelated buyer address.

The assumed rate, 12 %, is at least the 95 % upper bound of the worst honest
case measured below (17 deviant answers in 240 at temperature 1 without top-k:
one-sided upper bound 10.4 %). At that bound an honest run fails with
probability about 0.002 %.

Assumptions behind the bound:

- Each prompt's chance of a deviant honest answer is at most the assumed rate,
  independently across prompts. The 12 % comes from answers pooled across
  prompts; per-prompt rates (for example the short haiku and limerick prompts)
  are not measured separately. A prompt above the rate would risk failing an
  honest seller; it would not help a substitute.
- The rate holds among scored answers. Answers are excluded only when they are
  blank, exceed the recounted output token limit, carry a chat template marker,
  fail in transport or leave no point to check, none of which depends on whether
  their checked points deviate.
- Partial runs are not measured separately. Excluded answers tend to be short,
  and a longer answer has more chances to deviate, so the worst case restricted
  to full-length answers (24 checks) is the relevant one: 17 deviant answers in
  208, one-sided upper bound 12.007 %, a hair above the assumed rate. At that
  bound a 30-answer run still fails with probability 9.5 × 10⁻⁵, under the 10⁻⁴
  bound.

What the rule catches, and what it does not:

- A full-time `qwen3-0.6b` substitute had 27 or 28 deviant answers out of 30 in
  every run, far above 12.
- Partial substitution has a hard floor. A substituted answer was deviant about
  92 % of the time; clean answers with engine defaults never were. A seller that
  substitutes on 11 or fewer of the 30 answers therefore cannot reach 12 and
  passes. With 12 substituted answers it fails about 37 % of the time, with 13
  about 72 %, with 14 about 90 % and with 15 about 97 %.

## How references are produced

The reference is the declared model run by the verifier in its own Ollama, under
the catalog alias of that model (for example `qwen3-1.7b` → `qwen3:1.7b`). The
verifier refuses models without a catalog alias or without the pinned Qwen3
tokenizer and template. It loads the hash-pinned public tokenizer artifacts
prepared in the Gyblos home directory and recounts each seller answer with them.
The prompt is rendered with the Qwen3 template the Ollama engine adapter uses
(`renderChat` in `packages/engine-ollama`, thinking off). The reference model's
Ollama digest is recorded in the signed result.

What that makes reproducible, and what it does not:

- The digest pins the reference **weights**. It does not pin the runtime that
  scores with them: the Ollama version, hardware and numeric path can move a
  probability near the 0.1 % floor or a candidate near rank 20.
- Neither does it pin the **endpoint**: the digest is reported by the endpoint
  itself, so a hostile or simply wrong endpoint can name the expected digest
  while serving anything. The reference endpoint is the oracle behind every
  signed verdict, so the verifier only trusts a loopback endpoint by default and
  treats any remote one as an explicit operator decision (see
  [Run it](#run-it)).
- From the evidence file anyone can **recompute** the verdict: count the stored
  checks, recompute `failAt` from the signed rule and compare. That trusts the
  stored checks.
- **Regenerating** the checks means pulling the same digest and scoring the
  stored answers again at the stored positions (the nonce is published). On
  another runtime the result can differ slightly; the margin in the assumed rate
  is for that, but it is not measured across Ollama versions.

## Measurements

Ollama 0.40.15 on one Apple M1 Max (64 GB). The verifier's reference ran on the
Metal GPU with the product template (`renderChat`). Honest sellers generated
either on the same GPU or on the CPU only (`num_gpu 0`), which is a different
numeric path. Every run asked all 30 prompts once, as a real verification does.

**Per complete run** (deviant answers out of 30; `failAt` is 12):

| Seller (all declare the reference model)          | Generates on | Sampling                          | Runs | Deviant answers per run |
| ------------------------------------------------- | ------------ | --------------------------------- | ---- | ----------------------- |
| Honest `qwen3:1.7b` through Ollama's OpenAI API   | GPU          | engine defaults (T 0.6, top-k 20) | 8    | 0 in every run          |
| Honest `qwen3:1.7b`                               | CPU          | engine defaults                   | 2    | 0, 0                    |
| Honest `qwen3:1.7b`, worst case                   | GPU          | T 1.0, no top-k, top-p 1          | 8    | 0, 1, 1, 1, 3, 3, 4, 4  |
| Honest `qwen3:0.6b`, the Ollama engine's own path | CPU          | T 0, seed 42                      | 1    | 0                       |
| `qwen3:0.6b` declared as `qwen3-1.7b`             | GPU          | engine defaults                   | 2    | 27, 27                  |
| `qwen3:0.6b` declared as `qwen3-1.7b`             | GPU          | T 1.0, no top-k, top-p 1          | 2    | 28, 28                  |
| `qwen3:1.7b` declared as `qwen3-0.6b`             | GPU          | T 0, seed 42                      | 1    | 11                      |

No honest run came near the threshold: the highest was 4 deviant answers, in the
worst-case sampling setting. With the usual engine defaults, 300 honest answers
had no deviation at all. The last row is a larger model sold as a smaller one;
it is not the fraud this check targets and it stays under 12.

Rescoring two earlier runs with Ollama's own template, which appends
`/no_think`, changed the counts by at most one deviation per run: the reference
does not need the seller's exact serving template.

End to end, the app ran against local sellers started with `pnpm node:start`
(ephemeral unfunded devnet keys, discovery off, free offer `qwen3-1.7b` on the
OpenAI-compatible engine):

| Seller serves | Answers | Checks | Deviant answers | `failAt` | Verdict |
| ------------- | ------- | ------ | --------------- | -------- | ------- |
| `qwen3:1.7b`  | 30      | 664    | 0               | 12       | `pass`  |
| `qwen3:0.6b`  | 30      | 661    | 28              | 12       | `fail`  |

A run takes a few minutes on this machine, mostly the seller's generation.

### Not measured yet

- An NVIDIA GPU, Windows or Linux seller, vLLM, SGLang or llama.cpp servers, and
  other Ollama versions. A higher measured honest rate on another stack would
  raise the assumed rate in a new challenge set version.
- A cloud provider serving the same weights in another precision. Alibaba Cloud
  Model Studio, the official Qwen API, no longer serves the small open Qwen3
  models (0.6B to 8B); its smallest open model is Qwen3.5-27B, so there was no
  cloud copy of the declared weights to measure against.
- Sizes above 1.7B as the declared model.

## Run it

From a checkout of the repository set up as in
[CONTRIBUTING.md](../CONTRIBUTING.md#set-up-nodejs-and-pnpm), with
[Ollama](https://ollama.com) running and the declared model pulled
(`ollama pull qwen3:1.7b`), prepare the pinned tokenizer artifacts once:

```sh
pnpm node:tokenizer
```

Then write the seller's public details to `seller.json`:

```json
{
  "owner": "SELLER_OWNER_ADDRESS",
  "nodeId": "SELLER_NODE_ID",
  "relayUrl": "https://na1.relay.gyblos.com/",
  "directAddresses": []
}
```

Then run:

```sh
pnpm model-verifier verify --seller seller.json --model qwen3-1.7b
pnpm model-verifier check RESULT_DIRECTORY/result.json
```

`verify` requires those artifacts and stops with `TOKENIZER_UNAVAILABLE` when
they are missing or fail their pinned hashes. The reference endpoint is
`http://127.0.0.1:11434` unless `--ollama` overrides it, and the override must
be a loopback URL (`localhost`, `[::1]` or any `127.` address): the endpoint is
the oracle behind the signed verdict, so the run stops with `REMOTE_REFERENCE`
rather than silently trusting a third party. An operator who deliberately trusts
a remote endpoint passes `--allow-remote-ollama` as well; the flag only records
that the decision was explicit and adds no protection by itself. The value must
be a plain HTTP or HTTPS origin in any case: an unparsable value, another
scheme, credentials, a path, a query or a fragment stops the run with `USAGE`,
with or without the opt-in. It runs the challenge set against one seller, prints
the verdict and publishes `result.json` (the signed result) and `evidence.json`
(the prompts, the answers and every check, plus any reply that could not be
scored and why) together in a new result directory. Publication is atomic for
readers, but it does not fsync the files or directories, so an operating-system
crash or power loss can still lose the new directory or leave incomplete
artifacts. If you pass `--out`, choose a path that does not already exist.
`check` verifies a result's signature and that its rule and evidence counts fit
the published challenge set, and prints its verdict.
`pnpm model-verifier address` prints the verifier's public address. The verifier
key is created on first use in `model-verifier/verifier.key` inside the Gyblos
home directory. The docs site explains the results for sellers:
[Model verification](https://docs.gyblos.com/en/sellers/model-verification). The
app uses public package entries only (protocol, core, the Iroh transport and the
Ollama engine's chat template and pinned tokenizer) and never imports the buyer,
node or desktop code.

## Signed result

The result is a `gyblos/model-verification/v1` record in `packages/protocol`
(`model-verification.ts`, with golden vectors). It holds the verifier address,
the seller's owner and NodeId, the declared selection, the challenge set id,
version and digest, the reference tag and digest, the evidence (prompt, answer,
check, deviation and deviant-answer counts, the rule's minimum checks, assumed
honest rate and false positive bound, `failAt`, the nonce and one SHA-256 digest
per answer) and the verdict, signed with the verifier's Ed25519 key. The parser
recomputes `failAt` and the verdict from the evidence and refuses any result
that does not match; a consumer still compares the signed rule with the
challenge set's. For a completed run, `evidence.json` has one outcome per
prompt, with a one-based `challenge` number in either `answers` or `unscored`.
Unscored entries include a normalized `code` and `phase`: `quote` when the
verifier could not obtain a usable quote, `execution` for a request that failed
after quoting, or `scoring` for a reply that could not be scored. An
unrecognized error code is recorded as `UNKNOWN`. Of the unscored entries, only
scoring entries retain reply text; quote and execution failures never include
exception details.

## Limits

- **Quantization.** A weaker quantization of the declared model is not the
  target. It changes the distribution much less than a different model size and
  needs its own rule.
- **A seller that recognizes the verifier.** The challenge prompts are public in
  this repository. A seller can recognize them and route them to the real model,
  or answer them with text prepared in advance, so a `pass` is not proof against
  a seller that targets the verifier. Answers with nothing to check only yield
  `inconclusive`. Rotating private challenge sets and prompts shaped like real
  traffic are follow-ups.
- **Partial substitution.** With all 30 answers scored and clean genuine
  answers, substituting on 11 or fewer is not caught. The threshold stays at 12
  from 26 to 30 scored answers and drops below that (11 at 22 to 25), and
  deviations in genuine answers also count. See the decision rule.
- **Free offers only.** Paid verification needs a budget decision.
- **Reference hardware.** The verifier must run the declared model, so verifying
  a large model needs a machine that can load it.
- **Reasoning.** Only reasoning off is checked.
- **One verifier.** A result is evidence from one verifier key, not a network
  decision. How results reach the discovery index, the router or the public
  metrics is a follow-up.

## Four-question sibling screen

Use `screen` to decide whether a free offer warrants the signed audit. It
negotiates reasoning off and asks at most four short questions, with a limit of
16 visible output tokens each. Its JSON signal is local and unsigned. Use
`verify` for a signed result. Public questions can be recognized and a seller
can route them separately.

### Prepare reference profiles

Use installations whose model identity, quantization and serving settings you
trust. The current screen supports the catalog Qwen3 family with the pinned
template, tokenizer and an Ollama alias. Collect a separate profile for the
claimed model, at least one close sibling, and each genuine deployment condition
you intend to cover. An alternate tag must match the catalog model and its
reported quantization suffix. Verify the weights behind each tag. Match the
seller's sampling settings where known, including temperature zero for the
deterministic adapter. At temperature zero with reasoning off, calibration uses
the seller's raw Qwen3 template, fixed seed and default free-offer context.
Other sampling settings use Ollama chat. Use a fresh panel file in an owner-only
directory. Include at least one reasoning-off deployment for the claimed model
and one for a sibling.

```sh
umask 077
cat > references.json <<'EOF'
[
  {"modelId":"qwen3-0.6b","temperature":0},
  {"modelId":"qwen3-0.6b","tag":"qwen3:0.6b-q8_0","temperature":0},
  {"modelId":"qwen3-1.7b","temperature":0}
]
EOF
pnpm --silent model-verifier calibrate-probes --model qwen3-0.6b --references references.json > panel.json
pnpm --silent model-verifier screen --seller seller.json --model qwen3-0.6b --panel panel.json
```

Enrollment first requests five rounds of twelve questions on every listed
reference. It freezes the menu for the claimed identity using only those rounds.
Each deployment then provides 64 new rounds of the selected questions. Two
questions cost 188 generation requests per deployment (60 + 128), three cost
252, and four cost 316. With fewer than two useful questions collection stops at
60 and the panel yields an inconclusive screen. These counts exclude tag
inventory reads. Enrollment checks the reference digest across both phases. The
private panel records the model IDs, tags, digests, quantizations, reasoning
modes, temperatures, pool digest, menu and normalized categories. Calibration
columns follow the saved menu order. Screening checks the menu against the fit
rows and the claimed model before contacting a seller.

On Windows use UTF-8 output in a folder restricted to your account, SYSTEM and
Administrators. The reader checks the ACLs of the reference list, the panel and
their parent directories. On POSIX it checks the owner-only file and directory
modes. Each reference can specify an `ollama` origin and a `thinking` boolean.
Remote origins require `--allow-remote-ollama`. Re-enroll after changing the
weights, runtime, deployment panel or serving settings.

For a reusable reference that will be combined with different sibling panels,
`calibrate-probes --model MODEL --temperature T` collects a dense profile in 828
generation requests. Pass these files to `screen` with repeated `--profile`
arguments. Existing dense profiles use the same selection rule. Reasoning
calibration allows 512 generated tokens to reach a visible answer. The collector
discards reasoning text and checks that the endpoint honored the requested mode.

### How to interpret the signal

The first five rounds estimate one categorical distribution per question and
deployment. The verifier keeps the highest-margin fully observed questions when
at least two qualify. Otherwise it considers questions with at least two valid
fit answers per deployment. Their categorical frequencies are conditional on
producing a valid response. Among twelve published ModelUN questions, each
positive margin measures the smallest Jensen–Shannon divergence between a target
and sibling deployment minus the largest divergence between genuine target
deployments. In the fallback, for each candidate menu of two to four questions,
the verifier multiplies the sum of its margins by the smallest fraction of
jointly complete fit rounds across deployments. This rewards usable menus even
when individual questions occasionally go unanswered. The verifier chooses the
highest positive score, breaking ties by fewer questions, then by descending
margin and published order. Changing the claimed model or the sibling panel can
change which questions qualify.

Up to 64 other rounds per deployment calibrate the product of the observed
answer counts plus one per selected question. The integer product preserves ties
between equally likely answer sequences. The screen requires at least 19
complete calibration rounds per deployment across all selected questions. It
excludes incomplete rounds. For n complete rounds, the lower-tail rank counts
ties and includes the observed run. Its minimum is 1/(n + 1), or 1/65 with 64
complete rounds. Each side retains the largest p-value among its deployments. At
the 0.05 cutoff, `compatible` means only the target side remains plausible,
`review` means only the sibling side remains plausible, and `inconclusive`
covers every other outcome. The p-values describe compatibility with the sampled
deployments under exchangeability of complete calibration and audit rounds. They
do not estimate model-identity probabilities or a network-wide false-alarm rate.

A missing or unmatched declared quantization, a named variant, insufficiently
separated probes, or an incomplete or unscorable seller answer produces
`inconclusive`. The signal reports the number of requests attempted and the
zero-based indices of the selected questions. A failed quote or execution also
reports its phase and safe error code. Check the seller with the signed audit
when a decision requires stronger evidence.

The pool uses twelve published prompts from Tapan Parikh's ModelUN dataset under
CC BY 4.0.
[Source and attribution](third-party-notices.md#model-verification-questions)

### Experimental empirical Bayes screen

Select the empirical Bayes likelihood ratio for a local, unsigned screen:

```sh
pnpm --silent model-verifier screen --method empirical-bayes --seller seller.json --model qwen3-0.6b --panel panel.json
```

Omitting `--method` uses the original native count score. Both methods accept
the selective panel or the same repeated dense `--profile` files. Neither
requires a profile conversion. The alternative builds a vocabulary from the
first five fit rounds across the enrolled references, with one additional
category for previously unseen valid answers. For each question and deployment
it updates a mixture of Dirichlet priors with the valid fit counts. Each prior
component represents one public ModelUN model, averaging its half-count-smoothed
scenes. The concentration is two. Invalid answers contribute to the public prior
normalization and the fitted law is conditioned on a valid answer.

For an episode, the verifier multiplies the question probabilities within each
deployment, averages those likelihoods within each class, and takes the log of
the genuine-to-sibling ratio. The disjoint calibration rows rank the seller's
score in the lower genuine tail and upper sibling tail separately by deployment.
The finite-sample tails count ties conservatively, including log ratios within
1e-12 of the observed value. The maximum p-value within each class protects
enrolled genuine variants. The original minimum of 19 complete calibration rows
per deployment, the 0.05 threshold and the requirement for exactly one
compatible class still apply. A missing seller answer or insufficient evidence
yields `inconclusive`.

### Experimental Mixture Detection

Use this fixed-horizon test to investigate partial routing between enrolled
references. It issues up to 64 sequential free requests to the seller. Run it
once for a planned review with an independent panel representative of current
serving conditions.

```sh
pnpm --silent model-verifier mixture-review --seller seller.json --model qwen3-0.6b --panel panel.json
```

The command selects the two-question menu directly from the five fit rounds and
runs 32 two-question seller rounds. A compact panel may only contain calibration
for a different menu. When neither hypothesis can meet its support requirement
with those controls, the result is inconclusive. Each enrolled deployment
supplies its first 32 post-fit calibration rounds as paired controls. A shorter
profile or an ineligible menu yields an inconclusive result. The CLI reads the
seller’s free-offer catalog first. In these cases it sends zero inference
requests. A failed request ends the review as inconclusive. A malformed or
over-budget visible answer is neutral on both sides of the corresponding
comparison. At least 75% of the 64 coordinates must be usable in a comparison to
reject that reference.

For each genuine/sibling pair, a separate empirical Bayes law shrinks each
question's fit counts toward the pooled half-count-smoothed fit distribution.
Leave-one-observation-out predictive likelihood chooses the concentration from
0.5, 2, 8 and 32. The statistic integrates the likelihood over positive mixture
fractions in steps of 0.05. The one-sided tests use 127 random whole-round swaps
plus the observed assignment. The verifier waits for the fixed horizon before
making a statistical decision. A review requires rejection of every enrolled
genuine comparison at 0.05. Otherwise, rejection of every pure sibling
comparison gives `compatible`. All remaining cases give `inconclusive`. With a
single reference pair, `fractionEstimate` gives the posterior mean over
fractions from zero through one, conditional on usable seller responses. If the
two routes have different rates of missing answers, this estimate can differ
from the proportion of all requests sent to the sibling. It is null for multiple
pairs, insufficient seller coverage or a flat likelihood.

The per-test false-review bound requires the joint distribution under the
genuine hypothesis to be invariant to any combination of within-round
seller/control swaps, including the paired missingness masks. Marginally
matching answer frequencies alone is insufficient. Using the same controls for
repeated looks, auditing until a review appears, or changing the provider
configuration invalidates that interpretation. Compatibility gives evidence
against complete substitution by the enrolled sibling. Small fractions and
clustered routing can escape detection. Output is local and unsigned and carries
no automatic sanction, change of routing or change of reputation.

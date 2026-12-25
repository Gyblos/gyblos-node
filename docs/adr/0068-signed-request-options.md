# ADR 0068: Carry request options signed to the seller's engine

- Status: Accepted
- Date: 2026-12-25
- Owners: Gyblos maintainers

## Context

The buyer's local APIs accept `temperature`, `top_p`, penalties, `seed`, JSON
output and "one tool call at a time", as OpenAI and Anthropic do, but nothing
carried them to the seller. Some were ignored and others refused.

Sellers of earlier releases refuse a field they do not know. Engines and hosted
providers differ: some reject an option, some accept it and ignore it, and the
same provider can do one thing for one model and another for the next. The buyer
cannot see which happened.

## Decision

- **One signed field.** An execution input may carry `options`, an object with
  only what was asked. It is part of the request the buyer signs. A request that
  asks for nothing has no field and keeps its exact bytes, so there is no new
  protocol version. Decimals travel as whole millionths.
- **Announced in the quote.** The buyer puts the names it needs in the offer
  query. The seller signs in the offer the ones that offer serves. A request
  with an option its offer does not list is refused by both sides. An earlier
  seller refuses the query before any payment.
- **Declared by the owner.** `options` in each `[[offers]]` entry says what the
  engine applies. Only the native Ollama engine, whose requests the seller
  builds itself, serves options without being told. An API engine serves none
  until its owner lists them, because an accepted option may still be ignored.
- **A refused option costs nothing.** When the engine rejects a request that
  carries options, the seller answers `UNSUPPORTED`, releases the reservation
  and keeps its offer up. The buyer treats it as "this seller does not serve
  this", never as a seller that is down.
- **An engine's refusal never excludes a seller.** An engine also rejects a
  malformed question, or one value of an option it does serve. So for ten
  minutes that seller only goes last for the option. The buyer remembers this
  once the question gets an answer, or at once when the option was needed, so a
  seller that lists an option it does not serve cannot hold every question. Once
  the question got an answer, the buyer also leaves an optional option out of
  that seller's quote; with `failover = "never"` it does so at once, because it
  can't ask again. Only a seller whose offer comes back without the option is
  excluded for it, also for ten minutes. A paid question ends when a second
  seller rejects it. A free one goes on without an optional option that two
  sellers rejected.
- **A free question stays free.** After a free seller refuses an option, only
  another free seller may take the question, as after a lost connection. The
  next question follows the usual rules, so a paid seller that serves the option
  can come before that free one.
- **An optional option does not lengthen the search.** The buyer asks the same
  few sellers for a price as without options. When none of them serves it, the
  question goes without it. The buyer remembers who does not serve it, so the
  next question reaches other sellers. The seller that served the conversation
  before keeps the preference it has without options, until another one that
  serves the option quotes in time. So the search itself does not spread a paid
  conversation over many channels.
- **Without a seller that serves them.** Sampling, penalties and `seed` in Chat
  Completions and Messages are preferred: the buyer looks first for a seller
  that serves them, and otherwise sends the request without them, as before.
  JSON output, one tool call at a time, and sampling in Responses are required:
  the request fails with a clear error and no charge.
- **One tool call at a time.** The seller's program always enforces it, so every
  offer announces it, whatever its engine. It stops the engine when a second
  call starts, delivers the first when it is whole and charges for the text and
  that call. An OpenAI-type engine may write two calls at once, so there a first
  call without arguments is whole only when the answer ends. The buyer refuses
  to sign for more than one call. The owner may list the name so that the engine
  also receives it. Without tools, or with a tool choice of `none`, it asks for
  nothing.
- **A stopped engine is paid for what was delivered.** Stopping leaves no final
  provider count. When the provider counts as it writes, a declared bill uses
  its count at the end of the first call. Otherwise it is the stopped-answer
  estimate, within the declared bounds. The seller never learns from either. A
  live count may already include tokens that were not delivered: reasoning, text
  or a call. So when the first count or its last growth is more than the text it
  covers can hold, a measure of that text takes its place, and the total is
  never more than the delivered part can hold. Reasoning that the provider
  declares but does not send is taken out. The same rule bills an answer that
  the buyer stops.
- **Two kinds of option in one request.** When an engine refuses a request that
  carries preferred and required options, the buyer drops the preferred ones for
  that question, and asks that seller last for the required ones. A paid
  question then asks the same seller once more before it moves to another one. A
  free question has three tries, so it first asks sellers that did not refuse it
  and comes back to the first one only when there is no other.
- **JSON output.** It streams and is paid like any answer, also when it is cut
  by length. The buyer does not check the schema. When an answer that ended on
  its own is not JSON, the buyer delivers and pays it, and does not choose that
  seller for JSON for one hour. It keeps that only in memory.
- **The JSON schema travels as text.** Canonical JSON would reorder its keys,
  and some engines write the answer in that order. It is at most 64 KiB and 128
  levels deep, and counts as input like one more tool. A recounted offer adds
  nothing for it, because its template never holds the schema. Messages has no
  name for a schema, so the buyer sends `response`.
- **Three names for JSON.** An offer lists `json_object`, `json_schema` and
  `json_with_tools` apart, because engines differ in each. Several refuse JSON
  with tools, or stop calling them. The native Ollama engine serves the first
  two; an Anthropic engine has no `json_object`.
- **The Ollama engine serves some schemas only.** It refuses a schema with a
  `pattern`, with a reference that leads back to itself or out of the schema,
  with more than 1,000 values once its references are followed, with more than
  50 choices open at once, or with text and list limits that add up to more than
  100,000. Ollama can also answer 500 to a schema it does not understand, so a
  500 to a request with a schema counts as a refusal. The question then goes to
  another seller, without charge. The other engines receive every schema
  unchanged, because programs written for the OpenAI API use these.
- **Same rules without money.** Free offers and signup credit follow them too.
  Signup credit comes back in full. A free offer keeps counting the refused
  request against its daily limits, as after any engine failure: that is what
  bounds repeated refusals.

## Alternatives

- **A field in the catalog.** Earlier buyers refuse a catalog with a field they
  do not know, so updated sellers would disappear for them.
- **Refusing sampling that no seller serves.** Many programs send a temperature
  by habit. Refusing it would stop programs that work today.
- **Holding JSON until it is complete, and refunding it when it is broken.** It
  would remove streaming, and a buyer could ask for text that cannot be JSON to
  read answers without paying.
- **A schema validator in the buyer.** It adds a large trusted parser for a
  promise only the engine can keep.

## Consequences

- A buyer cannot prove that a temperature, a penalty or a seed was applied. The
  owner's list is a statement, and the guide says so.
- The first request with an option to an earlier seller asks for its price once
  more, at most every ten minutes for each seller.
- No signed offer is written to disk, so going back to an earlier release leaves
  nothing it cannot read. An earlier release does refuse a `config.toml` with
  `options`: the owner removes the key first.

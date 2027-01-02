# ADR 0102: Take Mistral's cache key from the conversation

- Status: Proposed
- Date: 2027-01-02
- Owners: Gyblos maintainers

## Context

Mistral finds its prompt cache more often when the requests of a conversation
carry the same `prompt_cache_key`. The seller did not send one. Mistral suggests
a conversation or session id, but the seller has no conversation id, and a key
made from the buyer would let Mistral group everything that one buyer asks.

## Decision

- The OpenAI-compatible engine sends the key only when the base URL is on
  `mistral.ai`. Other servers could refuse a field they do not know.
- The key is an HMAC of the messages up to and including the first user message,
  which every later turn repeats. The seller stores nothing for it.
- The HMAC uses a random value that lives only while the seller runs, so nobody
  who sees a key later can test guesses of the text against it.
- The key never includes the buyer's identity, wallet or channel.

## Consequences

- Mistral learns nothing new from the key. It can tell that two requests start
  with the same text, and it already receives that text. It cannot link two
  conversations of one buyer that start differently.
- Two buyers that send the same start share a key, as they already share the
  cache of the seller's account.
- After the seller restarts, a conversation gets another key and its next turn
  may miss the cache.
- A conversation whose start the client rewrites gets another key. Its cached
  text no longer matches either.
- Prices, offers and the wire protocol do not change.

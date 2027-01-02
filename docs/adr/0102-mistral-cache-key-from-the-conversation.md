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
- The key is an HMAC of the first user message. The seller stores nothing for
  it. System text is left out because a buyer can add to it in the middle of a
  conversation, and the text before the addition can still be cached.
- The HMAC uses a random value that lives only while the seller runs, so nobody
  who sees a key later can test guesses of the text against it.
- The key never includes the buyer's identity, wallet or channel.

## Consequences

- Mistral learns nothing new from the key. It can tell that two requests have
  the same first user message, and it already receives that message. The key
  does not link two conversations of one buyer whose first messages differ.
- Two buyers with the same first user message share a key. All buyers already
  share the cache of the seller's account, so a buyer that sees cached counts
  can learn that someone sent the same text recently. A shared key can make that
  hit more likely.
- After the seller restarts, a conversation gets another key and its next turn
  may miss the cache.
- A client that rewrites or drops the first user message gets another key, and
  that turn may miss text that is still cached.
- A server on `mistral.ai` that refused the field would fail every request of
  the offer. No setting turns the key off.
- Prices, offers and the wire protocol do not change.

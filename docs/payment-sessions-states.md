# Buyer channel view states

`gyblos buyer channels`, the desktop listing and `@gyblos/node/buyer-channels`
share one derived view of each buyer channel. The view is computed from the pool
row and its child journal every time it is read: nothing stores it, so a
restart, a crash or two readers can never disagree about it.

The eight states, in the order the table below evaluates them:

| State        | Meaning                                                                             |
| ------------ | ----------------------------------------------------------------------------------- |
| `uncertain`  | A request may have been sent; spending and the return are unknown until reconciled. |
| `closed`     | The channel settled; the row keeps its refund for the next listing.                 |
| `opening`    | No child journal yet, an opening in flight, or a session still opening.             |
| `returning`  | The channel is closing, or its withdraw delay has elapsed and a withdrawal may run. |
| `expired`    | The channel expired; the withdraw delay has not elapsed yet.                        |
| `expiring`   | The channel's lifetime ends within the expiring window.                             |
| `recharging` | A recharge was sent and the buyer has not seen it final yet; the channel is live.   |
| `open`       | The channel is live and can take requests.                                          |

The states and the transitions between them are owned by
`packages/node/src/constants.ts` (`BUYER_CHANNEL_STATES`, `BUYER_CHANNEL_CAUSES`
and `BUYER_CHANNEL_VIEW_TRANSITIONS`). `channelState()` in
`packages/node/src/buyer-channels.ts` applies the table in order and returns the
target of the first rule whose cause holds; the last rule is the live channel,
so a row always has a state. Each rule's `from` names the listing states it can
move out of, which is what the diagram draws, while the runtime matches the
cause. An `any` origin means any row the earlier rules do not already claim: an
uncertain row is `uncertain` first and a settled one is `closed`, so the opening
and closing rules never pull a terminal row back.

The diagram below is generated from that table, so a change to the table that is
not regenerated here fails `pnpm statechart:check`, which runs inside
`pnpm lint`.

<!-- statechart:begin -->

```mermaid
stateDiagram-v2
  state "any row" as any
  any --> uncertain : uncertain-request
  any --> closed : session-closed
  any --> opening : channel-opening
  any --> returning : channel-closing
  open --> returning : withdraw-window-elapsed
  expiring --> returning : withdraw-window-elapsed
  expired --> returning : withdraw-window-elapsed
  open --> expired : channel-expired
  expiring --> expired : channel-expired
  open --> expiring : expiring-window
  open --> recharging : channel-recharging
  opening --> open : channel-live
  recharging --> open : channel-live
  closed --> [*]
```

<!-- statechart:end -->

Rows that never funded a channel (proved not created, released or empty) are
left out of the view unless they are uncertain.

Regenerate and verify:

```sh
pnpm statechart:write
pnpm statechart:check
```

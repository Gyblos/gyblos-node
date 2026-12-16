# Architecture decision records

Durable engineering decisions live here instead of in source comments: each
record keeps its context, the decision and its consequences. This table is
generated from the records beside it, so add or edit a record and regenerate it
with `pnpm adr:write`; `pnpm adr:check` fails, inside `pnpm lint`, while the
table is stale.

| ADR                                               | Title                                                                  | Status             | Decision                                                                                                                                                       |
| ------------------------------------------------- | ---------------------------------------------------------------------- | ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [0001](0001-model-reasoning-support.md)           | Expose only verified model reasoning modes                             | Accepted           | The shared catalog is naming metadata, not proof of a model's weights, availability, or audits.                                                                |
| [0002](0002-observation-upload-default.md)        | Enable content-free observations by default                            | Accepted           | Telemetry observations are enabled by default.                                                                                                                 |
| [0003](0003-identity-sponsorship-online-check.md) | Require a real online check before sponsorship                         | Accepted           | Sponsorship permits one registration per canonical device key and owner, subject to positive per-registration and total budget caps.                           |
| [0004](0004-buyer-theme-surfaces.md)              | Distinguish buyer messages from supporting surfaces                    | Accepted           | Render a user's message as a blue-tinted material rather than a text offset on the canvas.                                                                     |
| [0005](0005-desktop-update-policy.md)             | Keep desktop updates user-directed                                     | Superseded by 0008 | Desktop update notices open the official release page in the user's browser.                                                                                   |
| [0006](0006-windows-service-supervision.md)       | Supervise the Windows seller service in a per-home child process       | Accepted           | `gyblos service-run --home <dir> --config <file>` is the Windows service's per-home supervisor.                                                                |
| [0007](0007-startup-refusal-exit.md)              | Exit startup refusals as failures for supervision                      | Accepted           | A startup refusal with a static code is written as one concise line and then terminates the process nonzero, like the unhandled startup rejection it replaces. |
| [0008](0008-desktop-in-app-updates.md)            | Install desktop updates in place from the verified release             | Accepted           | Pressing Update downloads the release archive for the buyer's platform from GitHub release assets only.                                                        |
| [0009](0009-exact-protocol-fee.md)                | Exact protocol fee collection requires a quantized charge and splitter | Proposed           | Keep the confirmed seller-net economics.                                                                                                                       |

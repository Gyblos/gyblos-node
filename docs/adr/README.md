# Architecture decision records

This directory records durable engineering decisions that should not live only
in source comments. Current behavior and contracts remain in their owning
documentation and code.

| ADR                                               | Decision                                                                       |
| ------------------------------------------------- | ------------------------------------------------------------------------------ |
| [0001](0001-model-reasoning-support.md)           | Expose only verified model reasoning modes and conservative defaults.          |
| [0002](0002-observation-upload-default.md)        | Enable content-free observations by default with an explicit opt-out.          |
| [0003](0003-identity-sponsorship-online-check.md) | Keep identity sponsorship unwired until its online check is real.              |
| [0004](0004-buyer-theme-surfaces.md)              | Give buyer messages and supporting labels distinct visual contrast.            |
| [0005](0005-desktop-update-policy.md)             | Superseded by 0008: the desktop host opened releases and never installed code. |
| [0006](0006-windows-service-supervision.md)       | Superseded by the removal of the Windows seller service (2026-12-15, #1318).    |
| [0007](0007-startup-refusal-exit.md)              | Exit startup refusals as failures for supervision.                             |
| [0008](0008-desktop-in-app-updates.md)            | The desktop app downloads a verified release, then installs it on Restart app. |
| [0009](0009-exact-protocol-fee.md)                | Proposed exact-fee migration with quantized 26-atom charges and a splitter.    |

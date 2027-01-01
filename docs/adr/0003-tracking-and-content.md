# ADR 0003 — Campaign links and content safety

## Context

Analytics should identify each campaign and destination without multiplying records per lead. Invalid analytics inputs should not stop email delivery. Landing-page input and campaign copy are untrusted.

## Decision

Create or reuse one tracked link per campaign occurrence and distinct destination. A unique-slug conflict reuses the tracked URL and may refresh its destination. Other persistence errors fall back to the original destination. Exclude unsubscribe, `mailto:`, `tel:` and in-page anchors from promotional tracking. Apply the copy quality gate on save and send; rejected database copy falls back to the seed. Escape subjects, lead names and hrefs before rendering while retaining the editor-owned HTML body. The 25-day seed is a fallback when editable copy is absent.

## Consequences

Delivery continues during tracking outages, but analytics can be incomplete. Collection and rewriting share one HTML tag scanner, which accepts every valid `href` syntax and ignores comments (except Outlook conditional blocks), other attributes and raw-text elements. The tracklink integration only creates links: it does not register opens or clicks. The host application must send those events to the `RegistradorDeEventos` port, because a campaign link does not identify the lead.

## Change

Describe the concrete problem and resulting behavior. Link a related issue when useful.

## Validation

Record the relevant checks and their results. For interface changes, include the views and device sizes inspected. Distinguish fixture checks from live account or runtime verification.

## Review

- [ ] The base is `develop` for routine work, or `main` with head `develop` for an agreed promotion.
- [ ] The diff contains no credentials, databases, personal source exports, or unrelated changes.
- [ ] The guides in `docs/` and the API contract match the change, in this PR.

If this changes what the agent can do, describe a request it should now fulfill or refuse and the closest request on the other side of that boundary. Record the outcome of each.

State any migration, provider cost, or deployment steps a reviewer needs to assess. A PR or merge does not deploy a running host by itself.

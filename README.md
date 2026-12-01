# Aurum — public collaboration workspace

Aurum is a local-first personal finance PWA. This repository is a privacy-reviewed **partial source snapshot**, prepared for external engineering review. It is not yet a complete runnable copy of the original application.

## Help wanted

See [Issue #1](https://github.com/CruiseCao13/-aurum-public/issues/1). Priority: genuine stock/ETF quotes, fuzzy security search, durable watchlists, bank/broker statement parsing and verified ledger posting.

## What is available

- Original security search and watchlist schema, with a standalone regression test using a small synthetic listing fixture.
- Original relevant market UI, quote-vault and bank/broker document parser modules for code review. These depend on modules not yet published and cannot be built in isolation.
- Relevant third-party license notices. Existing upstream licensing remains in effect.

## Reproduce security search

Use Node.js 24 or newer:

```sh
npm install
npm test
```

This command exercises only the security search module, not the full application. The public snapshot has not yet been independently executed or tested.

## Contribute

Fork this repository, create a branch, reproduce an issue, add regression tests and open a pull request. See CONTRIBUTING.md and SECURITY.md. The maintainer controls merging. The private deployment configuration, account data, screenshots, original documents and Git history are intentionally excluded. No deployment or broker credentials are provided.

## Licensing

MIT applies to original Aurum contributions, subject to underlying third-party licenses. See LICENSE and THIRD_PARTY_NOTICES.md. No market-data access or redistribution rights are granted.

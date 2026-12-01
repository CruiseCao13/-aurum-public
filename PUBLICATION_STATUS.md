# Public snapshot status

This is a separately committed source snapshot of the original staging application. All source paths, build definitions, migration schemas and regression test paths have been transferred, with private deployment scripts/configuration and original Git history omitted. The public package's deployment scripts are disabled. The public test host identifiers were replaced with synthetic hosts, and new synthetic image fixtures were generated for the public repository. The original PDF fixture generators are included.

The code has undergone automated screening for common credential patterns and private service identifiers, and selected fixture content and generator sources were reviewed. This is not a formal security audit or a guarantee that no sensitive content remains. Do not publish private statements or financial records.

The build and test workflow records actual CI outcomes. Before a successful run, the snapshot is source-complete for review but not independently certified as runnable. The four real-world blockers remain unresolved. A local Tesseract extraction of the newly created synthetic receipt returned the expected institution, account alias, reference, date, currency and amount; this does not validate the entire import pipeline. No real account, iPhone acceptance, or provider entitlement verification has been performed.

Original deployment logs, historical screenshots, personal ledgers and private repository history are intentionally excluded. Third-party notices are preserved; licensing and market data terms require separate review before commercial distribution.

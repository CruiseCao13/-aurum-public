export type QuoteProviderStatus='not_configured'|'authorization_required'|'working'|'unavailable';
export type QuoteCoverage=Record<'tiger'|'moomoo',QuoteProviderStatus>;

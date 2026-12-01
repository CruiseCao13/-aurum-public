CREATE TABLE market_vault (
  id TEXT PRIMARY KEY,
  expires INTEGER NOT NULL,
  sealed TEXT NOT NULL
) STRICT;
CREATE INDEX market_vault_expiration ON market_vault(expires);

CREATE TABLE market_control (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  generation INTEGER NOT NULL
) STRICT;
INSERT INTO market_control VALUES(1,0);

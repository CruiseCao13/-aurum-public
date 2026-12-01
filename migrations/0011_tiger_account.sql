CREATE TABLE tiger_account_control (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  generation INTEGER NOT NULL CHECK(generation>=0)
) STRICT;
INSERT INTO tiger_account_control VALUES(1,0);

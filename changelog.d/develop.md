### 🐞 Bug Fixes

* `xh-server start` now takes the first free port pair, as documented. Before, a stack kept the pair
  from its first start for good, even after a full stop. `restart` keeps the pair the stack runs on.

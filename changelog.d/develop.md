### 🐞 Bug Fixes

* `xh-server stop` and `restart` now stop only their own app's Grails server. If two apps started at
  the same moment and picked the same ports, stopping one could also stop the other.

### 🎁 New Features

* New `xh-server` command to start, stop, restart and check a Hoist app's local client and Grails
  server, in the background and with a port pair per worktree. It can run either server inline
  against a local hoist-react or hoist-core checkout, run companion packages inline, and set the
  environment of each server. An app can add an `xh-server.json` at its root with an agent login and
  default variables. See the README section "Dev servers with xh-server".

### ⚙️ Technical

* xh-server is TypeScript, compiled to `dist/` by `pnpm build` before publishing. The rest of the
  package is unchanged JS.

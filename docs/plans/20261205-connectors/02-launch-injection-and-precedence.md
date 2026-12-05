# Giving connectors to launches, and the precedence of servers

> Goal: a session gets the connectors its rules select, for every agent, and of servers of one name the connector wins
> over a plugin server, which wins over the account's own server, at run time only.
> Completion criteria: daemon tests show each provider's launch carrying the selected connectors and resolving
> same-name servers in that order; the per-agent behaviour of overriding an account's own server is measured and
> recorded in `docs/agent-cli-reference.md`; no user configuration file is written.

## Technical design

- [ ] The launch's resolution of library packages also returns the selected connectors, recorded with the launch as
  plugins are.
- [ ] A connector is turned into the same common server shape plugin servers use, `${VAR}` references expanded against
  the launch's environment as for plugin servers; a connector naming an unset variable with no default is left out and
  logged.
- [ ] Precedence of servers of one name: connector, then plugin server, then the account's own server. The account's
  configuration file is never written; the override happens only in what the launch gives the agent.
- [ ] The plugin server rule changes with it: a plugin server now overrides the account's own server of the same name
  (the current rule keeps the account's). Two plugins of one name: the first is still kept.
- [ ] Each provider declares how it can override an account's own server for one launch; a provider that cannot is
  declared as such, and the per-agent support table says so.

## Implementation plan

- [ ] Measure, per agent, what happens when a launch-injected MCP server has the name of one in the account's own
  configuration (which one runs, whether both do), and how a launch can make its own win.
- [ ] Extend the launch gathering of library packages with connectors, then merge connectors and plugin servers by the
  precedence above before handing them to the provider.
- [ ] Apply each provider's declared override in its own launch assembly.
- [ ] Update the product docs' plugin MCP server rules and the per-agent support table.

## Notes for the developer

- **Reusable capabilities**: the per-launch extension gathering and MCP server injection built for plugin servers, the
  launch-time variable expansion, the version-use records of a launch.
- **Development notes**: how one agent takes or overrides servers is provider knowledge and stays in that provider
  (provider-neutral core); generic code branches only on what providers declare. Agents that load plugins whole start a
  plugin's servers themselves under their own names, so the precedence there is between the plugin's registration and
  the connector, and has to be measured too.
- **Reference docs**: `docs/product/skills-and-plugins.md` ("Plugin MCP servers", "Support by agent"),
  `docs/product/launching-agents.md` ("What is injected on every launch"), `docs/agent-cli-reference.md` ("Skills and
  plugins per launch"), `docs/conventions/provider-neutral-core.md`.

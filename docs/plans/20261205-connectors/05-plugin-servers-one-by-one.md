# A plugin's MCP servers listed and turned off one by one

> Goal: a plugin's row shows the MCP servers it brings, and each can be turned off on its own, as a single plugin skill
> can, while the rest of the plugin is still given.
> Completion criteria: daemon tests show a turned-off server missing from launches for both kinds of agent (those given
> the servers apart and those loading the plugin whole), kept across the plugin's updates; UI tests and a gallery
> scenario show the listed servers and the switch.

## Technical design

- [ ] A plugin package lists its MCP servers by name, as it lists its skills.
- [ ] Turning one off is kept on the package, beside its turned-off skills, kept across updates; a name no server of the
  current version bears does nothing.
- [ ] For an agent given plugin servers apart, a turned-off server is left out of the launch's MCP configuration; for an
  agent that loads the plugin whole, the launch's trimmed copy of the plugin leaves it out, as it does a turned-off
  skill.

## Implementation plan

- [ ] Read a plugin's server names when it is staged, and carry them in the package.
- [ ] Extend the on/off request with a server, beside its skill form.
- [ ] Extend the launch's trimmed plugin copy and the plugin server gathering.
- [ ] Show the servers in the plugin's rows with their switches.

## Notes for the developer

- **Reusable capabilities**: turning a single plugin skill off (`disabled_skills`) and the trimmed plugin copy a launch
  builds for it.
- **Reference docs**: `docs/product/skills-and-plugins.md` ("Turning skills and plugins on and off", "Plugin MCP
  servers"), `docs/product/skills-and-plugins-settings.md`.

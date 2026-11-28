extension NavigationState {
  /// Report belongs to the selected session and is never offered on a project row.
  public func panelsToOffer(for project: String) -> [PanelKind] {
    [.terminal, .files, .processes].filter { owner != .project(project) || panel != $0 }
  }

  public mutating func openPanel(_ kind: PanelKind, for project: String) {
    archive = nil
    owner = .project(project)
    open(kind)
  }
}

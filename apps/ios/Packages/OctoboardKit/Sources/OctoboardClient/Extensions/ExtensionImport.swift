import Foundation
import OctoboardProtocol

/// The Import sheet's steps and requests, as the desktop's `ImportExtensionDialog.tsx` takes them
/// (`docs/product/skills-and-plugins-settings.md`, "The Import dialog"). On a daemon that inspects a source
/// (`DeviceClient.offersSourceInspection`), Import first asks what the source holds: one package is imported at once,
/// skills are listed to choose from, and a source listing none (a plugin marketplace, a search cut short) is said in a
/// note under the field. On an older daemon of the generation, Import sends the source with `import_extension` alone.
public enum ExtensionImport {
  /// What the daemon found in a source that holds skills rather than one package.
  public struct Listing: Equatable, Sendable {
    public var source: String
    public var skills: [ControlOutput.InspectedSkill]
    public var marketplace: Bool
    /// The daemon's search stopped on its budget, so the skills are only those found.
    public var truncated: Bool

    public init(source: String, skills: [ControlOutput.InspectedSkill], marketplace: Bool, truncated: Bool) {
      self.source = source
      self.skills = skills
      self.marketplace = marketplace
      self.truncated = truncated
    }
  }

  /// Where the sheet is: asking for the source, having found that `source` lists no skill (it is a plugin marketplace,
  /// the search ran out of budget before finding any, or both), or listing the skills a source holds with the paths of
  /// those chosen.
  public enum Step: Equatable, Sendable {
    case source
    case none(source: String, marketplace: Bool, truncated: Bool)
    case skills(Listing, chosen: Set<String>)
  }

  /// What pressing Import came to: packages imported, or the step the sheet moves to.
  public enum Outcome: Equatable, Sendable {
    case imported([ControlOutput.ExtensionPackage])
    case step(Step)
  }

  /// Imports from the source typed. On a daemon that inspects a source, asks what it holds first: one package is
  /// imported with `import_extension`, skills move the sheet to their list (none chosen), and a source that is a
  /// marketplace or whose search was cut short, listing no skill, moves it to the note under the field. A reply that
  /// says none of these is refused as the daemon refuses a source holding nothing, `extension_not_recognised`. A reply
  /// of another kind than the request's, which no daemon sends, is nil: the sheet stays as it is.
  @MainActor
  public static func importSource(_ source: String, client: DeviceClient) async throws(RequestError) -> Outcome? {
    guard client.offersSourceInspection else {
      return try await importOne(source, client: client).map(Outcome.imported)
    }
    guard
      case .extensionSourceInspected(let found) = try await client.request(
        .inspectExtensionSource(.init(source: source)))
    else { return nil }
    return try await outcome(of: found, source: source, client: client)
  }

  /// What an inspection's reply leads to, importing a source that is one package.
  @MainActor
  static func outcome(
    of found: ControlOutput.Event.ExtensionSourceInspected, source: String, client: DeviceClient
  ) async throws(RequestError) -> Outcome? {
    let truncated = found.truncated == true
    if found.package != nil { return try await importOne(source, client: client).map(Outcome.imported) }
    if !found.skills.isEmpty {
      let listing = Listing(source: source, skills: found.skills, marketplace: found.marketplace, truncated: truncated)
      return .step(.skills(listing, chosen: []))
    }
    if found.marketplace || truncated {
      return .step(.none(source: source, marketplace: found.marketplace, truncated: truncated))
    }
    // A reply the daemon does not send (it refuses a source that holds nothing); worded as its refusal is.
    throw .daemon(
      DaemonError(
        code: "extension_not_recognised", params: ["path": source], message: "\(source) is not a skill or plugin"))
  }

  @MainActor
  private static func importOne(
    _ source: String, client: DeviceClient
  ) async throws(RequestError) -> [ControlOutput.ExtensionPackage]? {
    guard case .extensionImported(let reply) = try await client.request(.importExtension(.init(path: source)))
    else { return nil }
    return [reply.extension]
  }

  /// Imports the skills chosen from a listing, all or none, in the listing's order; nil for a reply of another kind.
  @MainActor
  public static func importChosen(
    _ listing: Listing, chosen: Set<String>, client: DeviceClient
  ) async throws(RequestError) -> [ControlOutput.ExtensionPackage]? {
    let request = ControlInput.RequestBody.importExtensionSkills(
      .init(source: listing.source, skills: chosenPaths(listing, chosen: chosen)))
    guard case .extensionSkillsImported(let reply) = try await client.request(request) else { return nil }
    return reply.extensions
  }

  /// The paths of the skills chosen, in the listing's order.
  public static func chosenPaths(_ listing: Listing, chosen: Set<String>) -> [String] {
    listing.skills.map(\.path).filter(chosen.contains)
  }

  /// Whether every skill listed is chosen, so the toggle reads Deselect all.
  public static func allChosen(_ listing: Listing, chosen: Set<String>) -> Bool {
    chosen.count == listing.skills.count
  }

  /// What the toggle over the list chooses: none once all are chosen, else all.
  public static func toggled(_ listing: Listing, chosen: Set<String>) -> Set<String> {
    allChosen(listing, chosen: chosen) ? [] : Set(listing.skills.map(\.path))
  }

  /// What was found of a source that lists no skill (whether it is a marketplace, whether its search was cut short),
  /// which the notes under the field say: nil at another step, or once the field was edited away from that source.
  public static func noteFinding(_ step: Step, field: String) -> (marketplace: Bool, truncated: Bool)? {
    guard case .none(let source, let marketplace, let truncated) = step, source == field else { return nil }
    return (marketplace, truncated)
  }

  /// The key of what the note says of a source that is a plugin marketplace and lists no skill: that it holds nothing
  /// to import, or, where the search ran out of budget, only that it is one (the part not searched may hold skills).
  public static func marketplaceNoteKey(truncated: Bool) -> String {
    truncated ? "settings.extensions.import.marketplaceOnlyTruncated" : "settings.extensions.import.marketplaceOnly"
  }

  /// Whether the buttons that fill the field are shown under it: not for a source that is only a marketplace, unless
  /// its search ran out of budget, the source then possibly holding more.
  public static func showsFieldActions(_ none: (marketplace: Bool, truncated: Bool)?) -> Bool {
    guard let none else { return true }
    return !none.marketplace || none.truncated
  }
}

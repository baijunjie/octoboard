import Foundation
import Observation
import OctoboardProtocol

/// Where a listing the daemon keeps out of `snapshot` stands: asked for and not answered yet, held, or refused before
/// anything was held.
public enum ListingStatus: Equatable, Sendable { case loading, ready, failed }

/// Where one marketplace's catalogue stands: the plugins it offers once read, why it could not be, and whether it is
/// being asked for again.
public struct MarketplaceCatalogue: Equatable, Sendable {
  public var plugins: [ControlOutput.MarketplacePlugin]?
  public var failure: DaemonError?
  /// Whether a read failed for a reason other than a refusal (a dropped connection).
  public var lost = false
  public var attempt = 0
  public var retrying = false

  public init(plugins: [ControlOutput.MarketplacePlugin]? = nil, failure: DaemonError? = nil) {
    self.plugins = plugins
    self.failure = failure
  }

  public var status: ListingStatus {
    if failure != nil || lost { return .failed }
    return plugins == nil ? .loading : .ready
  }
}

/// The extension library as Settings' Skills, plugins and connectors section shows it, kept current while `follow`
/// runs: ported from the desktop window's `useExtensionLibrary`, `useMarketplaceCatalogues`, `useExtensionUpdates` and
/// `useConnectionTests`. The packages and the marketplaces are listed at the start and after every `snapshot`, and
/// replaced by each broadcast of them (a reply that a broadcast overtook is dropped); the packages are also listed again
/// when the app returns to the foreground (`listPackages`), since each listing rechecks which agents' own servers take
/// the place of the library's; each package's rules are asked for once and kept by the broadcasts of them, and asked
/// for again after a snapshot or once a workspace is gone (deleting a workspace deletes the rules naming it without a
/// broadcast); each marketplace's catalogue is read as it appears and again when it is refreshed (its `refreshed_at`
/// changes).
@MainActor
@Observable
public final class ExtensionLibrary {
  public private(set) var packages: [ControlOutput.ExtensionPackage] = []
  public private(set) var packagesStatus = ListingStatus.loading
  public private(set) var packagesFailure: DaemonError?
  /// Why the last listing failed when the daemon did not refuse it: the connection it was lost with, or none to send it on.
  public private(set) var packagesLost: RequestError?
  public private(set) var retryingPackages = false
  /// Why the last listing of the packages failed: the daemon's refusal, or the connection it was lost with.
  public var packagesError: RequestError? { packagesFailure.map { .daemon($0) } ?? packagesLost }
  public private(set) var marketplaces: [ControlOutput.ExtensionMarketplace] = []
  public private(set) var marketplacesStatus = ListingStatus.loading
  public private(set) var marketplacesFailure: DaemonError?
  /// Why the last listing failed when the daemon did not refuse it: the connection it was lost with, or none to send it on.
  public private(set) var marketplacesLost: RequestError?
  public private(set) var retryingMarketplaces = false
  /// Why the last listing of the marketplaces failed: the daemon's refusal, or the connection it was lost with.
  public var marketplacesError: RequestError? { marketplacesFailure.map { .daemon($0) } ?? marketplacesLost }
  /// Each package's rules, by package id; a package whose rules have not been read has none here.
  public private(set) var rules: [String: [ControlOutput.ExtensionRule]] = [:]
  /// The packages this section is updating now, from its own presses (Update, or Update all): one update of a package
  /// runs at a time. An update started elsewhere, such as in a desktop window, is not seen here.
  public private(set) var updating: Set<String> = []
  /// Whether Update all is under way.
  public private(set) var updatingAll = false
  /// The connection tests this section runs now, by `LibraryServer.key`: one per server at a time. What a test found
  /// comes with the library's listing, which the daemon broadcasts when it ends.
  public private(set) var testing: Set<String> = []
  @ObservationIgnored private var heldCatalogues: [String: MarketplaceCatalogue] = [:]
  /// Observed: what the catalogues' readers redraw on.
  private var catalogueTurn = 0

  @ObservationIgnored private var packageBroadcasts = 0
  /// A listing of the packages is out, and another was asked for meanwhile, which follows it.
  @ObservationIgnored private var listingPackages = false
  @ObservationIgnored private var packagesQueued = false
  @ObservationIgnored private var marketplaceBroadcasts = 0
  /// The packages whose rules have been asked for since the last snapshot.
  @ObservationIgnored private var askedRules: Set<String> = []
  /// The packages whose rules a broadcast told since they were last asked for: a reply to that ask is older.
  @ObservationIgnored private var heardRules: Set<String> = []
  /// The catalogue reads made, by catalogue key, with the attempt each was for.
  @ObservationIgnored private var askedCatalogues: [String: Int] = [:]

  public init() {}

  /// Follows the library until the calling task is cancelled.
  public func follow(_ client: DeviceClient) async {
    let token = client.addObserver { [weak self] event in self?.take(event, client: client) }
    defer { client.removeObserver(token) }
    async let packages: Void = listPackages(client)
    async let marketplaces: Void = listMarketplaces(client)
    _ = await (packages, marketplaces)
    while !Task.isCancelled {
      try? await Task.sleep(for: .seconds(3_600))
    }
  }

  /// The catalogue of `marketplace` as last read for its current `refreshed_at`.
  public func catalogue(_ marketplace: ControlOutput.ExtensionMarketplace) -> MarketplaceCatalogue {
    _ = catalogueTurn
    return heldCatalogues[Self.catalogueKey(marketplace)] ?? MarketplaceCatalogue()
  }

  static func catalogueKey(_ marketplace: ControlOutput.ExtensionMarketplace) -> String {
    "\(marketplace.id):\(marketplace.refreshedAt)"
  }

  /// Lists the packages again: after a failure, after a snapshot, or as the app returns to the foreground. One listing
  /// is out at a time; one asked for meanwhile follows it, and one a broadcast overtook is asked for once more, since a
  /// listing is what rechecks the agents' own servers.
  public func listPackages(_ client: DeviceClient, retry: Bool = false) async {
    if retry { retryingPackages = true }
    guard !listingPackages else {
      packagesQueued = true
      return
    }
    listingPackages = true
    defer {
      listingPackages = false
      retryingPackages = false
    }
    var askAgainIfOvertaken = true
    var again = true
    while again {
      again = false
      let seen = packageBroadcasts
      do {
        let reply = try await client.request(.listExtensions)
        if case .extensionList(let listed) = reply, packageBroadcasts == seen {
          takePackages(listed.extensions, client: client)
        } else if case .extensionList = reply, askAgainIfOvertaken {
          askAgainIfOvertaken = false
          again = true
        }
      } catch RequestError.daemon(let error) {
        packagesFailure = error
        packagesLost = nil
        if packagesStatus != .ready { packagesStatus = .failed }
      } catch {
        // Lost with the connection: an earlier refusal is no longer why.
        packagesFailure = nil
        packagesLost = error as? RequestError ?? .connectionLost
        if packagesStatus != .ready { packagesStatus = .failed }
      }
      if packagesQueued {
        // The listing asked for meanwhile is a listing of its own, with its own ask again.
        packagesQueued = false
        askAgainIfOvertaken = true
        again = true
      }
    }
  }

  /// Lists the marketplaces again, as after a failure.
  public func listMarketplaces(_ client: DeviceClient, retry: Bool = false) async {
    let seen = marketplaceBroadcasts
    if retry { retryingMarketplaces = true }
    defer { retryingMarketplaces = false }
    do {
      guard case .extensionMarketplaceList(let listed) = try await client.request(.listExtensionMarketplaces) else {
        return
      }
      guard marketplaceBroadcasts == seen else { return }
      takeMarketplaces(listed.marketplaces, client: client)
    } catch RequestError.daemon(let error) {
      marketplacesFailure = error
      marketplacesLost = nil
      if marketplacesStatus != .ready { marketplacesStatus = .failed }
    } catch {
      // Lost with the connection: an earlier refusal is no longer why.
      marketplacesFailure = nil
      marketplacesLost = error as? RequestError ?? .connectionLost
      if marketplacesStatus != .ready { marketplacesStatus = .failed }
    }
  }

  /// Takes one event of the device's daemon.
  func take(_ event: ControlOutput.Event, client: DeviceClient?) {
    switch event {
    case .snapshot:
      askedRules = []
      guard let client else { return }
      Task { await listPackages(client) }
      Task { await listMarketplaces(client) }
    case .extensionList(let listed) where listed.id == nil:
      packageBroadcasts += 1
      takePackages(listed.extensions, client: client)
    case .extensionMarketplaceList(let listed) where listed.id == nil:
      marketplaceBroadcasts += 1
      takeMarketplaces(listed.marketplaces, client: client)
    case .extensionRules(let told) where told.id == nil:
      heardRules.insert(told.extension)
      rules[told.extension] = told.rules
    case .connectorSignInEnded(let ended):
      // The daemon ends the waiting before it announces the end, but a listing held from before says the run still
      // waits.
      packages = packages.map { pkg in
        pkg.id == ended.extension ? Self.withoutWaitingRun(pkg, server: ended.server, run: ended.run) : pkg
      }
    case .workspaceDeleted:
      askedRules = []
      if let client { askRules(client) }
    default:
      break
    }
  }

  /// `pkg` as its listing says the sign-in `run` of its connector, or of its plugin server `server`, no longer waits;
  /// `pkg` itself where that run is not the one it lists.
  static func withoutWaitingRun(
    _ pkg: ControlOutput.ExtensionPackage, server: String?, run: Int
  ) -> ControlOutput.ExtensionPackage {
    var changed = pkg
    guard let server else {
      if var signIn = pkg.connectorSignIn, signIn.waitingRun == run {
        signIn.waitingRun = nil
        changed.connectorSignIn = signIn
      }
      return changed
    }
    changed.pluginServers = pkg.pluginServers?.map { held in
      guard held.name == server, var signIn = held.signIn, signIn.waitingRun == run else { return held }
      signIn.waitingRun = nil
      var one = held
      one.signIn = signIn
      return one
    }
    return changed
  }

  /// Tests the connection of a connector's server, or of the plugin's MCP server `server`: false where that server's
  /// test is already running. The result comes with the library's listing, broadcast before the reply.
  public func test(_ extension: String, server: String?, client: DeviceClient) async throws(RequestError) -> Bool {
    let key = LibraryServer.key(`extension`, server)
    guard !testing.contains(key) else { return false }
    testing.insert(key)
    defer { testing.remove(key) }
    _ = try await client.request(.testConnector(.init(extension: `extension`, server: server)))
    return true
  }

  private func takePackages(_ listed: [ControlOutput.ExtensionPackage], client: DeviceClient?) {
    packages = listed
    packagesFailure = nil
    packagesLost = nil
    packagesStatus = .ready
    if let client { askRules(client) }
  }

  private func takeMarketplaces(_ listed: [ControlOutput.ExtensionMarketplace], client: DeviceClient?) {
    marketplaces = listed
    marketplacesFailure = nil
    marketplacesLost = nil
    marketplacesStatus = .ready
    if let client { readCatalogues(client) }
  }

  /// Asks for the rules of every package not asked for since the last snapshot.
  private func askRules(_ client: DeviceClient) {
    for pkg in packages where !askedRules.contains(pkg.id) {
      let id = pkg.id
      askedRules.insert(id)
      heardRules.remove(id)
      Task {
        do {
          guard case .extensionRules(let reply) = try await client.request(.getExtensionRules(.init(extension: id)))
          else { return }
          if !heardRules.contains(id) { rules[id] = reply.rules }
        } catch {
          // Asked again on the next snapshot; until then the package says nothing of its rules.
          askedRules.remove(id)
        }
      }
    }
  }

  /// Reads the catalogue of every marketplace whose current `refreshed_at` has no read for its attempt yet.
  private func readCatalogues(_ client: DeviceClient) {
    for marketplace in marketplaces {
      let key = Self.catalogueKey(marketplace)
      let attempt = heldCatalogues[key]?.attempt ?? 0
      guard askedCatalogues[key] != attempt else { continue }
      askedCatalogues[key] = attempt
      let id = marketplace.id
      Task {
        var read = MarketplaceCatalogue()
        read.attempt = attempt
        do {
          if case .marketplacePluginsListed(let listed) = try await client.request(
            .listMarketplacePlugins(.init(marketplace: id)))
          {
            read.plugins = listed.plugins
          }
        } catch RequestError.daemon(let error) {
          read.failure = error
        } catch {
          read.lost = true
        }
        heldCatalogues[key] = read
        catalogueTurn += 1
      }
    }
  }

  /// Reads `marketplace`'s catalogue again after it could not be read, for its row and its plugins alike.
  public func retryCatalogue(_ marketplace: ControlOutput.ExtensionMarketplace, client: DeviceClient) {
    let key = Self.catalogueKey(marketplace)
    var held = heldCatalogues[key] ?? MarketplaceCatalogue()
    held.attempt += 1
    held.retrying = true
    heldCatalogues[key] = held
    catalogueTurn += 1
    readCatalogues(client)
  }

  // MARK: - Updating

  /// What an update did to a package: it installed a newer version (its version, where it states one), or the package
  /// was already up to date.
  public enum UpdateOutcome: Equatable, Sendable {
    case updated(version: String?)
    case current
  }

  /// Marks `id` as being updated; false where it already is.
  private func hold(_ id: String) -> Bool {
    guard !updating.contains(id) else { return false }
    updating.insert(id)
    return true
  }

  /// Updates one package from its marketplace: reads the marketplace's catalogue again, then installs the version it
  /// offers where that is not the one held. Nil where the package is being updated already. Update always checks and
  /// installs in one go.
  public func update(_ pkg: ControlOutput.ExtensionPackage, client: DeviceClient) async throws(RequestError)
    -> UpdateOutcome?
  {
    guard hold(pkg.id) else { return nil }
    defer { updating.remove(pkg.id) }
    if let marketplace = pkg.marketplace {
      _ = try await client.request(.refreshExtensionMarketplace(.init(marketplace: marketplace)))
    }
    return try await install(pkg, client: client)
  }

  /// Installs what the package's marketplace offers now; the package as it was is told apart from the one installed
  /// by its current version, which only a newer version changes.
  private func install(_ pkg: ControlOutput.ExtensionPackage, client: DeviceClient) async throws(RequestError)
    -> UpdateOutcome
  {
    guard
      case .extensionInstalled(let reply) = try await client.request(.installExtensionUpdate(.init(extension: pkg.id)))
    else { return .current }
    return reply.extension.currentVersion == pkg.currentVersion ? .current : .updated(version: reply.extension.version)
  }

  /// What Update all did: how many packages it updated, and each install that failed with its package.
  public struct UpdateAllResult: Sendable {
    public var updated: Int
    public var failures: [(package: ControlOutput.ExtensionPackage, error: RequestError)]
  }

  /// Updates every package a marketplace still added offers another version of, but those already being updated: one
  /// check (which reads every marketplace again), then each newer version installed, all at once. Nil while Update all
  /// is already under way; throws where the check itself failed.
  public func updateAll(client: DeviceClient) async throws(RequestError) -> UpdateAllResult? {
    guard !updatingAll else { return nil }
    updatingAll = true
    defer { updatingAll = false }
    guard case .extensionUpdatesChecked(let checked) = try await client.request(.checkExtensionUpdates) else {
      return UpdateAllResult(updated: 0, failures: [])
    }
    let found = Set(checked.updates.map(\.extension))
    let due = packages.filter { found.contains($0.id) && hold($0.id) }
    let outcomes = await withTaskGroup(
      of: (ControlOutput.ExtensionPackage, Result<UpdateOutcome, RequestError>).self
    ) { group in
      for pkg in due {
        group.addTask {
          do {
            return (pkg, .success(try await self.install(pkg, client: client)))
          } catch {
            return (pkg, .failure(error as? RequestError ?? .connectionLost))
          }
        }
      }
      var all: [(ControlOutput.ExtensionPackage, Result<UpdateOutcome, RequestError>)] = []
      for await outcome in group {
        updating.remove(outcome.0.id)
        all.append(outcome)
      }
      return all
    }
    var result = UpdateAllResult(updated: 0, failures: [])
    for (pkg, outcome) in outcomes {
      switch outcome {
      case .success(.updated): result.updated += 1
      case .success(.current): break
      case .failure(let error): result.failures.append((pkg, error))
      }
    }
    return result
  }
}

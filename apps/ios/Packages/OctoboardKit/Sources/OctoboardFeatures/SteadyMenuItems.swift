import SwiftUI

/// The items of a `Menu`, which an open menu keeps while what they show stays the same.
///
/// SwiftUI replaces the whole native menu whenever the view that holds it is evaluated, with equal items too, since it
/// cannot tell that a new closure or `Binding` does what the last one did. An open menu that is replaced goes back to
/// its top and drops a tap under way. A view that reads the device's sessions is evaluated on every event of any of them.
///
/// Make this the menu's content directly. Inside an `if`/`else` there, the menu is replaced although the items are kept:
/// branch outside the `Menu`, or in `content`.
///
/// Two things above the menu replace it all the same, whatever its items: an environment value that changes, one the menu
/// never reads included, and, for a menu in a sheet, any `sheet` or `fullScreenCover` of the screen under it declared
/// again, up or not. So the environment takes a `HeldBinding`, and a sheet is a `toastSheet`, which is declared again
/// only while it is up, or is declared in a modifier that does not read what changes with the sessions.
///
/// The items are built again only when `shown` changes, so `shown` holds what decides them: which items there are,
/// their titles and subtitles, what is checked and what is disabled. An action outlives the evaluation its item was
/// built in, so it takes what it needs from `latest`, which gives the newest `actions` when the item is tapped:
///
///     Menu {
///       SteadyMenuItems(shown: tools, actions: pick) { latest in
///         ForEach(tools) { tool in Button(tool.name) { latest.value(tool) } }
///       }
///     } label: { … }
struct SteadyMenuItems<Shown: Equatable, Actions, Content: View>: View {
  private let shown: Shown
  private let actions: Actions
  private let content: (Latest<Actions>) -> Content
  @State private var held = Held()

  init(shown: Shown, actions: Actions, @ViewBuilder content: @escaping (Latest<Actions>) -> Content) {
    self.shown = shown
    self.actions = actions
    self.content = content
  }

  var body: some View {
    held.take(shown, actions, content)
    return Items(held: held, revision: held.revision)
  }

  /// Takes a reference and a number only, which SwiftUI compares as they are. An `Equatable` view with the closure in it
  /// would not do: SwiftUI does not use a view's `==` yet the first time it updates a view of that type.
  private struct Items: View {
    let held: Held
    let revision: Int

    var body: some View { held.content?(held.latest) }
  }

  @MainActor
  private final class Held {
    let latest = Latest<Actions>()
    private(set) var content: ((Latest<Actions>) -> Content)?
    private(set) var revision = 0
    private var shown: Shown?

    nonisolated init() {}

    func take(_ shown: Shown, _ actions: Actions, _ content: @escaping (Latest<Actions>) -> Content) {
      latest.take(actions)
      self.content = content
      guard self.shown != shown else { return }
      self.shown = shown
      revision += 1
    }
  }
}

/// What the last evaluation of a view was given, for an action to read when it runs. Reading it while a view is built
/// does not follow it.
@MainActor
final class Latest<Value> {
  private var held: Value?

  nonisolated init() {}

  /// The value last taken; one is taken before anything can read it.
  var value: Value { held! }

  func take(_ value: Value) { held = value }
}

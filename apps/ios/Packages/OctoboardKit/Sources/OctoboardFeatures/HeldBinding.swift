import SwiftUI

/// A binding for the environment. Any value in the environment that changes replaces every open menu below it, and a
/// `Binding` made with closures counts as changed each time it is made. Make this once, keep it, and put it there.
///
/// The binding itself is made at each reading: one that is kept and read through the environment goes on giving the value
/// it was made with while a view is updated.
@MainActor
final class HeldBinding<Value> {
  private let make: @MainActor () -> Binding<Value>

  init(_ make: @escaping @MainActor () -> Binding<Value>) { self.make = make }

  var binding: Binding<Value> { make() }
}
